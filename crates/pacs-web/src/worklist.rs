//! 桌面 Viewer 使用的病人工作列表 API。

use std::sync::Arc;

use axum::extract::{Extension, Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::NaiveDate;
use pacs_auth::{AuthService, Identity, Permission};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::routes::WebState;

const DEFAULT_PAGE_SIZE: u32 = 50;
const MAX_PAGE_SIZE: u32 = 100;
const MAX_QUERY_CHARS: usize = 128;
const MAX_BODY_PART_CHARS: usize = 100;

pub fn worklist_routes(state: WebState, auth: Arc<AuthService>) -> Router {
    Router::new()
        .route("/patients", get(patients))
        .route("/patients/filter-options", get(patient_filter_options))
        .route("/patients/{patient_id}/studies", get(patient_studies))
        .route("/studies/{study_uid}/series", get(study_series))
        .with_state(state)
        .layer(axum::middleware::from_fn(move |request, next| {
            let auth = Arc::clone(&auth);
            async move { pacs_auth::require(auth, Permission::ViewImages, request, next).await }
        }))
}

#[derive(Debug, Deserialize)]
struct PatientParams {
    #[serde(default)]
    query: String,
    limit: Option<u32>,
    // 旧客户端可能仍带 offset 查询参数：serde 忽略未知字段，keyset 分页下等价于第一页。
    from_date: Option<String>,
    to_date: Option<String>,
    device_id: Option<String>,
    modality: Option<String>,
    report_status: Option<String>,
    body_part: Option<String>,
    cursor: Option<String>,
}

/// `/patients` 响应：`patients` 字段与原数组元素完全一致，新增 `next_cursor`（无下一页时为 null）。
#[derive(Debug, Serialize)]
struct PatientListResponse {
    patients: Vec<pacs_db::PatientSummary>,
    next_cursor: Option<String>,
}

#[derive(Debug, Serialize)]
struct PatientFilterOptionsResponse {
    devices: Vec<pacs_db::FilterDevice>,
    modalities: Vec<String>,
    body_parts: Vec<String>,
}

async fn patients(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Query(params): Query<PatientParams>,
) -> Result<Json<PatientListResponse>, WorklistError> {
    if params.query.chars().count() > MAX_QUERY_CHARS {
        return Err(WorklistError::BadRequest(format!(
            "搜索内容不能超过 {MAX_QUERY_CHARS} 个字符"
        )));
    }
    let limit = params.limit.unwrap_or(DEFAULT_PAGE_SIZE);
    if limit == 0 || limit > MAX_PAGE_SIZE {
        return Err(WorklistError::BadRequest(format!(
            "limit 必须在 1..={MAX_PAGE_SIZE} 之间"
        )));
    }
    let from_date = optional_date(params.from_date.as_deref())?;
    let to_date = optional_date(params.to_date.as_deref())?;
    if matches!((from_date, to_date), (Some(from), Some(to)) if from > to) {
        return Err(WorklistError::BadRequest(
            "起始日期不能晚于结束日期".to_owned(),
        ));
    }
    let device_id = optional_device(params.device_id.as_deref())?;
    let modality = optional_modality(params.modality.as_deref())?;
    let report_status = optional_report_status(params.report_status.as_deref())?;
    let body_part = optional_body_part(params.body_part.as_deref())?;
    let (cursor_date, cursor_id) = match params.cursor.as_deref() {
        None | Some("") => (None, 0),
        Some(raw) => decode_cursor(raw)?,
    };
    let page = pacs_db::list_patients(
        &state.pool,
        identity.institution_id,
        identity.user_id,
        identity.role == pacs_auth::Role::Admin,
        params.query.trim(),
        from_date,
        to_date,
        device_id,
        modality.as_deref(),
        report_status.as_deref(),
        body_part.as_deref(),
        cursor_date,
        cursor_id,
        i64::from(limit),
    )
    .await
    .map_err(WorklistError::db)?;
    let next_cursor = page
        .has_more
        .then(|| page.patients.last())
        .flatten()
        .map(|last| encode_cursor(last.latest_study_date, last.id));

    // 病人列表搜索入审计（Phase 0 审计补链）：只加审计调用，不动查询逻辑。
    crate::routes::audit(
        &state,
        &identity,
        pacs_auth::audit::Action::QueryImages,
        serde_json::json!({
            "match": params.query.trim(),
            "result_count": page.patients.len(),
            "wildcard": query_is_unbounded(&params.query),
        }),
    )
    .await;
    Ok(Json(PatientListResponse {
        patients: page.patients,
        next_cursor,
    }))
}

/// 病人列表筛选条的候选值（设备下拉 + 模态下拉）。
async fn patient_filter_options(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
) -> Result<Json<PatientFilterOptionsResponse>, WorklistError> {
    let options = pacs_db::list_patient_filter_options(
        &state.pool,
        identity.institution_id,
        identity.user_id,
        identity.role == pacs_auth::Role::Admin,
    )
    .await
    .map_err(WorklistError::db)?;
    Ok(Json(PatientFilterOptionsResponse {
        devices: options.devices,
        modalities: options.modalities,
        body_parts: options.body_parts,
    }))
}

/// 解析可选日期，接受 `YYYYMMDD` 或 `YYYY-MM-DD`，其余格式返回 400。
fn optional_date(raw: Option<&str>) -> Result<Option<NaiveDate>, WorklistError> {
    match raw {
        None | Some("") => Ok(None),
        Some(value) => {
            let invalid = || {
                WorklistError::BadRequest(format!(
                    "日期格式无效: {value}（应为 YYYYMMDD 或 YYYY-MM-DD）"
                ))
            };
            let is_digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
            let well_formed = match value.len() {
                8 => is_digits(value),
                10 => {
                    value.as_bytes().get(4) == Some(&b'-')
                        && value.as_bytes().get(7) == Some(&b'-')
                        && is_digits(&value[0..4])
                        && is_digits(&value[5..7])
                        && is_digits(&value[8..10])
                }
                _ => false,
            };
            if !well_formed {
                return Err(invalid());
            }
            let parsed = if value.len() == 8 {
                NaiveDate::parse_from_str(value, "%Y%m%d")
            } else {
                NaiveDate::parse_from_str(value, "%Y-%m-%d")
            };
            parsed.map(Some).map_err(|_| invalid())
        }
    }
}

/// 解析可选设备 ID（dicom_devices.id，UUID）。
fn optional_device(raw: Option<&str>) -> Result<Option<Uuid>, WorklistError> {
    match raw {
        None | Some("") => Ok(None),
        Some(value) => Uuid::parse_str(value)
            .map(Some)
            .map_err(|_| WorklistError::BadRequest(format!("设备 ID 无效: {value}"))),
    }
}

/// 解析可选模态，DICOM 惯例为大写，统一规范化后匹配 `studies.modalities`。
fn optional_modality(raw: Option<&str>) -> Result<Option<String>, WorklistError> {
    match raw {
        None | Some("") => Ok(None),
        Some(value) => {
            let upper = value.to_ascii_uppercase();
            if upper.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                Ok(Some(upper))
            } else {
                Err(WorklistError::BadRequest(format!("模态无效: {value}")))
            }
        }
    }
}

fn optional_report_status(raw: Option<&str>) -> Result<Option<String>, WorklistError> {
    match raw {
        None | Some("") => Ok(None),
        Some(value) => match value {
            pacs_db::REPORT_STATUS_PENDING
            | pacs_db::REPORT_STATUS_SUBMITTED
            | pacs_db::REPORT_STATUS_SIGNED
            | pacs_db::REPORT_STATUS_POSITIVE => Ok(Some(value.to_owned())),
            _ => Err(WorklistError::BadRequest(format!(
                "报告状态无效: {value}（应为 pending/submitted/signed/positive）"
            ))),
        },
    }
}

/// 解析可选部位筛选值：trim 后非空即视为合法（后端做 ILIKE %值% 包含匹配），
/// 仅做长度上限防滥用。
fn optional_body_part(raw: Option<&str>) -> Result<Option<String>, WorklistError> {
    match raw {
        None | Some("") => Ok(None),
        Some(value) => {
            let trimmed = value.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if trimmed.chars().count() > MAX_BODY_PART_CHARS {
                return Err(WorklistError::BadRequest(format!(
                    "部位筛选不能超过 {MAX_BODY_PART_CHARS} 个字符"
                )));
            }
            Ok(Some(trimmed.to_owned()))
        }
    }
}

/// keyset 游标：`URL_SAFE_NO_PAD(base64("<YYYY-MM-DD>|<patient_id>"))`，日期为空表示 NULL。
fn encode_cursor(latest_study_date: Option<NaiveDate>, patient_id: i64) -> String {
    let date = latest_study_date
        .map(|d| d.format("%Y-%m-%d").to_string())
        .unwrap_or_default();
    URL_SAFE_NO_PAD.encode(format!("{date}|{patient_id}"))
}

/// 解码 keyset 游标；非法输入返回 400。`cursor_id == 0` 表示第一页。
fn decode_cursor(raw: &str) -> Result<(Option<NaiveDate>, i64), WorklistError> {
    let decoded = URL_SAFE_NO_PAD
        .decode(raw)
        .map_err(|_| WorklistError::BadRequest("游标无效".to_owned()))?;
    let text =
        String::from_utf8(decoded).map_err(|_| WorklistError::BadRequest("游标无效".to_owned()))?;
    let (date, id) = text
        .split_once('|')
        .ok_or_else(|| WorklistError::BadRequest("游标无效".to_owned()))?;
    let cursor_date = if date.is_empty() {
        None
    } else {
        Some(
            NaiveDate::parse_from_str(date, "%Y-%m-%d")
                .map_err(|_| WorklistError::BadRequest("游标无效".to_owned()))?,
        )
    };
    let cursor_id: i64 = id
        .parse()
        .map_err(|_| WorklistError::BadRequest("游标无效".to_owned()))?;
    if cursor_id <= 0 {
        return Err(WorklistError::BadRequest("游标无效".to_owned()));
    }
    Ok((cursor_date, cursor_id))
}

/// 病人搜索的通配标记:含 `%`/`*`/`_` 是通配;空串是列出全部(万能匹配)。
fn query_is_unbounded(query: &str) -> bool {
    let trimmed = query.trim();
    trimmed.is_empty() || trimmed.contains('%') || trimmed.contains('*') || trimmed.contains('_')
}

async fn patient_studies(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(patient_id): Path<i64>,
) -> Result<Json<Vec<pacs_db::StudySummary>>, WorklistError> {
    if patient_id <= 0 {
        return Err(WorklistError::BadRequest("病人 ID 无效".to_owned()));
    }
    let rows = pacs_db::list_patient_studies(
        &state.pool,
        identity.institution_id,
        identity.user_id,
        identity.role == pacs_auth::Role::Admin,
        patient_id,
    )
    .await
    .map_err(WorklistError::db)?;
    Ok(Json(rows))
}

async fn study_series(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(study_uid): Path<String>,
) -> Result<Json<Vec<pacs_db::SeriesSummary>>, WorklistError> {
    pacs_core::Uid::parse(&study_uid)
        .map_err(|_| WorklistError::BadRequest("StudyInstanceUID 无效".to_owned()))?;
    let rows = pacs_db::list_study_series(
        &state.pool,
        identity.institution_id,
        identity.user_id,
        identity.role == pacs_auth::Role::Admin,
        &study_uid,
    )
    .await
    .map_err(WorklistError::db)?;
    Ok(Json(rows))
}

#[derive(Debug, thiserror::Error)]
enum WorklistError {
    #[error("{0}")]
    BadRequest(String),
    #[error("内部错误")]
    Internal,
}

impl WorklistError {
    fn db(error: pacs_db::DbError) -> Self {
        tracing::error!(%error, "工作列表查询失败");
        Self::Internal
    }
}

impl IntoResponse for WorklistError {
    fn into_response(self) -> Response {
        let status = match self {
            Self::BadRequest(_) => StatusCode::BAD_REQUEST,
            Self::Internal => StatusCode::INTERNAL_SERVER_ERROR,
        };
        let message = self.to_string();
        (status, Json(serde_json::json!({ "error": message }))).into_response()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn date_parsing_accepts_both_dicom_and_iso_formats() {
        assert_eq!(
            optional_date(Some("20240817")).unwrap(),
            Some(NaiveDate::from_ymd_opt(2024, 8, 17).unwrap())
        );
        assert_eq!(
            optional_date(Some("2024-08-17")).unwrap(),
            Some(NaiveDate::from_ymd_opt(2024, 8, 17).unwrap())
        );
        assert_eq!(optional_date(None).unwrap(), None);
        assert_eq!(optional_date(Some("")).unwrap(), None);
        assert!(optional_date(Some("17-08-2024")).is_err());
        assert!(optional_date(Some("2024081")).is_err());
    }

    #[test]
    fn date_range_parses_both_orders_without_error() {
        let params = PatientParams {
            query: String::new(),
            limit: None,
            from_date: Some("2024-09-01".to_owned()),
            to_date: Some("2024-08-01".to_owned()),
            device_id: None,
            modality: None,
            report_status: None,
            body_part: None,
            cursor: None,
        };
        assert!(optional_date(params.from_date.as_deref()).is_ok());
        assert!(optional_date(params.to_date.as_deref()).is_ok());
    }

    #[test]
    fn device_modality_and_status_validation() {
        let device = Uuid::new_v4();
        assert_eq!(
            optional_device(Some(&device.to_string())).unwrap(),
            Some(device)
        );
        assert_eq!(optional_device(None).unwrap(), None);
        assert!(optional_device(Some("not-a-uuid")).is_err());

        assert_eq!(
            optional_modality(Some("ct")).unwrap(),
            Some("CT".to_owned())
        );
        assert_eq!(
            optional_modality(Some("MR")).unwrap(),
            Some("MR".to_owned())
        );
        assert_eq!(optional_modality(None).unwrap(), None);
        assert!(optional_modality(Some("c t")).is_err());

        assert_eq!(
            optional_report_status(Some("pending")).unwrap(),
            Some("pending".to_owned())
        );
        assert_eq!(
            optional_report_status(Some("positive")).unwrap(),
            Some("positive".to_owned())
        );
        assert_eq!(optional_report_status(None).unwrap(), None);
        assert!(optional_report_status(Some("bogus")).is_err());
    }

    #[test]
    fn body_part_validation_rejects_oversized_values() {
        assert_eq!(optional_body_part(None).unwrap(), None);
        assert_eq!(optional_body_part(Some("")).unwrap(), None);
        assert_eq!(optional_body_part(Some("   ")).unwrap(), None);
        assert_eq!(
            optional_body_part(Some("胸部")).unwrap(),
            Some("胸部".to_owned())
        );
        assert_eq!(
            optional_body_part(Some(" 胸部 ")).unwrap(),
            Some("胸部".to_owned())
        );
        // 超长 400：长度上限（100 字符）校验生效。
        let oversized = "x".repeat(400);
        assert!(optional_body_part(Some(&oversized)).is_err());
        // 恰好上限长度合法。
        let at_limit = "x".repeat(MAX_BODY_PART_CHARS);
        assert!(optional_body_part(Some(&at_limit)).is_ok());
    }

    #[test]
    fn cursor_round_trips_and_rejects_garbage() {
        let date = Some(NaiveDate::from_ymd_opt(2024, 8, 17).unwrap());
        let raw = encode_cursor(date, 42);
        assert_eq!(decode_cursor(&raw).unwrap(), (date, 42));

        let raw_null = encode_cursor(None, 7);
        assert_eq!(decode_cursor(&raw_null).unwrap(), (None, 7));

        assert!(decode_cursor("!!not-base64!!").is_err());
        assert!(decode_cursor(&URL_SAFE_NO_PAD.encode("nonsense")).is_err());
        assert!(decode_cursor(&URL_SAFE_NO_PAD.encode("2024-08-17|0")).is_err());
        assert!(decode_cursor(&URL_SAFE_NO_PAD.encode("2024-08-17|abc")).is_err());
        assert!(decode_cursor(&URL_SAFE_NO_PAD.encode("2024-08-17")).is_err());
    }
}
