//! Viewer 工作列表查询。
//!
//! 这些查询返回应用 JSON，而不是 DICOM 标识符。每个入口都要求机构 ID，
//! 防止调用方忘记租户边界。

use chrono::{NaiveDate, NaiveTime};
use serde::Serialize;
use sqlx::PgPool;
use uuid::Uuid;

use crate::DbError;

type PatientRow = (
    i64,
    String,
    Option<String>,
    Option<String>,
    Option<NaiveDate>,
    Option<String>,
    i64,
    i64,
    i64,
    Option<NaiveDate>,
    i64,
    i64,
    i64,
    i64,
    i64,
    i64,
);
type StudyRow = (
    String,
    Option<NaiveDate>,
    Option<NaiveTime>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Vec<String>,
    i32,
    i32,
    String,
);
type SeriesRow = (
    String,
    Option<i32>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    i32,
);

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct PatientSummary {
    pub id: i64,
    pub patient_id: String,
    pub issuer_of_patient_id: Option<String>,
    pub name: Option<String>,
    pub birth_date: Option<NaiveDate>,
    pub sex: Option<String>,
    pub study_count: i64,
    pub series_count: i64,
    pub instance_count: i64,
    pub latest_study_date: Option<NaiveDate>,
    /// 报告状态计数（按检查）：待书写 / 我书写中 / 他人锁定 / 待审核 / 审核中 / 已签发。
    pub pending_studies: i64,
    pub writing_studies: i64,
    pub locked_studies: i64,
    pub submitted_studies: i64,
    pub under_review_studies: i64,
    pub signed_studies: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct StudySummary {
    pub study_uid: String,
    pub study_date: Option<NaiveDate>,
    pub study_time: Option<NaiveTime>,
    pub accession_number: Option<String>,
    pub study_id: Option<String>,
    pub description: Option<String>,
    pub referring_physician: Option<String>,
    pub modalities: Vec<String>,
    pub series_count: i32,
    pub instance_count: i32,
    /// 报告状态：pending（待书写）| writing（书写中）| submitted（待审核）|
    /// under_review（审核中）| signed（已签发）。
    pub report_status: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SeriesSummary {
    pub series_uid: String,
    pub series_number: Option<i32>,
    pub modality: Option<String>,
    pub description: Option<String>,
    pub body_part_examined: Option<String>,
    pub protocol_name: Option<String>,
    pub instance_count: i32,
}

/// [`list_patients`] 的分页结果：`patients` 已按 `limit` 截断，`has_more` 指示是否还有下一页。
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct PatientPage {
    pub patients: Vec<PatientSummary>,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct FilterDevice {
    pub id: Uuid,
    pub name: String,
}

/// 病人列表筛选条的候选值（设备下拉 + 模态下拉 + 部位候选）。
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct PatientFilterOptions {
    pub devices: Vec<FilterDevice>,
    pub modalities: Vec<String>,
    /// 机构内 DISTINCT body_part_examined（非空、去重、按设备授权可见性过滤），按名称排序。
    pub body_parts: Vec<String>,
}

/// 报告状态筛选：`pending`（无报告或 draft）/ `submitted`（待审）/ `signed`（已签发）/
/// `positive`（阳性报告）。空字符串表示不筛选。
pub const REPORT_STATUS_PENDING: &str = "pending";
pub const REPORT_STATUS_SUBMITTED: &str = "submitted";
pub const REPORT_STATUS_SIGNED: &str = "signed";
pub const REPORT_STATUS_POSITIVE: &str = "positive";

/// 搜索一个机构下的病人。搜索文本按字面量包含匹配，不把 `%`/`_` 当通配符。
///
/// 组合筛选（全部可选）：`from_date`/`to_date` 限定 study_date 范围；`device_id` 经
/// `series.source_device_fk` EXISTS 过滤；`modality` 匹配 `studies.modalities`；
/// `body_part` 经 `series.body_part_examined` ILIKE %值% EXISTS 过滤（包含匹配，
/// 大小写不敏感）；`report_status` 按 [`REPORT_STATUS_*`] 常量过滤。分页为 keyset
/// 游标 `(MAX(study_date), patient.id)`：`cursor_id == 0` 表示第一页；否则从
/// `(cursor_date, cursor_id)` 之后继续（日期 NULL 排在最后，按 id 递增）。
/// 内部取 `limit + 1` 行以判定 `has_more`。
///
/// keyset 现实（审查 I-2）：游标键是聚合 `MAX(study_date)`，翻页条件只能放在 HAVING，
/// 无法下推为索引条件——每页仍需对该机构做全量 GROUP BY + Sort，`避免深翻页 O(n)`
/// 并未完全达成（受益的是筛选本身下推到 `study_filter` CTE，以及 0028 的
/// `studies_institution_date_idx` 加速日期范围扫描）。P2 优化方向：物化
/// `patients.latest_study_date`（入库时维护），使游标条件落到普通 WHERE、走索引。
#[allow(clippy::too_many_arguments)]
pub async fn list_patients(
    pool: &PgPool,
    institution_id: i64,
    user_id: i64,
    is_admin: bool,
    query: &str,
    from_date: Option<NaiveDate>,
    to_date: Option<NaiveDate>,
    device_id: Option<Uuid>,
    modality: Option<&str>,
    report_status: Option<&str>,
    body_part: Option<&str>,
    cursor_date: Option<NaiveDate>,
    cursor_id: i64,
    limit: i64,
) -> Result<PatientPage, DbError> {
    let normalized = pacs_core::normalize_person_name(query);
    let id_pattern = contains_pattern(query);
    let name_pattern = contains_pattern(&normalized);
    // body_part 空值由 $12 的 `IS NULL OR = ''` 短路，pattern 仅在非空时被求值。
    let body_part_pattern = body_part.map(contains_pattern);
    let rows: Vec<PatientRow> = sqlx::query_as(
        "WITH study_filter AS (
             SELECT st.id, st.patient_fk, st.study_date
             FROM studies st
             LEFT JOIN diagnostic_reports r ON r.study_fk = st.id
             WHERE st.institution_id = $1
               AND st.storage_tier <> 'quarantine'
               AND ($7::date IS NULL OR st.study_date >= $7)
               AND ($8::date IS NULL OR st.study_date <= $8)
               AND ($9::uuid IS NULL OR EXISTS (
                    SELECT 1 FROM series s
                    WHERE s.study_fk = st.id AND s.source_device_fk = $9))
               AND ($10::text IS NULL OR st.modalities @> ARRAY[$10])
               AND ($11::text IS NULL OR $11::text = '' OR
                    ($11 = 'pending' AND (r.id IS NULL OR r.status = 'draft'))
                    OR ($11 = 'submitted' AND r.status = 'submitted')
                    OR ($11 = 'signed' AND r.status = 'signed')
                    OR ($11 = 'positive' AND r.is_positive))
               AND ($12::text IS NULL OR $12::text = '' OR EXISTS (
                    SELECT 1 FROM series s_bp
                    WHERE s_bp.study_fk = st.id AND s_bp.body_part_examined ILIKE $13))
         )
         SELECT p.id, p.patient_id, p.issuer_of_patient_id, p.name, p.birth_date, p.sex,
                COUNT(DISTINCT st.id)::BIGINT,
                COUNT(DISTINCT se.id)::BIGINT,
                COALESCE(SUM(se.number_of_instances), 0)::BIGINT,
                MAX(st.study_date),
                COUNT(DISTINCT st.id) FILTER (WHERE r.id IS NULL)::BIGINT,
                COUNT(DISTINCT st.id) FILTER (WHERE r.status IN ('draft','amending') AND r.author_fk = $2)::BIGINT,
                COUNT(DISTINCT st.id) FILTER (WHERE r.status IN ('draft','amending') AND r.author_fk <> $2)::BIGINT,
                COUNT(DISTINCT st.id) FILTER (WHERE r.status = 'submitted')::BIGINT,
                COUNT(DISTINCT st.id) FILTER (WHERE r.status = 'under_review')::BIGINT,
                COUNT(DISTINCT st.id) FILTER (WHERE r.status = 'signed')::BIGINT
         FROM patients p
         JOIN study_filter st ON st.patient_fk = p.id
         JOIN series se ON se.study_fk=st.id
         LEFT JOIN dicom_devices d ON d.id=se.source_device_fk
         LEFT JOIN diagnostic_reports r ON r.study_fk=st.id
         WHERE p.institution_id = $1
           AND ($3 OR (d.status='active' AND se.source_status='trusted'
                AND EXISTS(SELECT 1 FROM user_device_grants g
                           WHERE g.user_fk=$2 AND g.device_fk=d.id)))
           AND ($4 = '' OR p.patient_id ILIKE $5 ESCAPE '\\'
                OR p.name_normalized LIKE $6 ESCAPE '\\')
         GROUP BY p.id
         HAVING $15 = 0
             OR ($14 IS NULL AND MAX(st.study_date) IS NULL AND p.id > $15)
             OR ($14 IS NOT NULL AND (MAX(st.study_date) IS NULL
                  OR MAX(st.study_date) < $14
                  OR (MAX(st.study_date) = $14 AND p.id > $15)))
         ORDER BY MAX(st.study_date) DESC NULLS LAST, p.id
         LIMIT $16",
    )
    .bind(institution_id)
    .bind(user_id)
    .bind(is_admin)
    .bind(query)
    .bind(id_pattern)
    .bind(name_pattern)
    .bind(from_date)
    .bind(to_date)
    .bind(device_id)
    .bind(modality)
    .bind(report_status)
    .bind(body_part)
    .bind(body_part_pattern)
    .bind(cursor_date)
    .bind(cursor_id)
    .bind(limit + 1)
    .fetch_all(pool)
    .await?;

    let has_more = rows.len() as i64 > limit;
    let rows = rows.into_iter().take(limit as usize);
    let patients = rows
        .map(
            |(
                id,
                patient_id,
                issuer_of_patient_id,
                name,
                birth_date,
                sex,
                study_count,
                series_count,
                instance_count,
                latest_study_date,
                pending_studies,
                writing_studies,
                locked_studies,
                submitted_studies,
                under_review_studies,
                signed_studies,
            )| PatientSummary {
                id,
                patient_id,
                issuer_of_patient_id,
                name,
                birth_date,
                sex,
                study_count,
                series_count,
                instance_count,
                latest_study_date,
                pending_studies,
                writing_studies,
                locked_studies,
                submitted_studies,
                under_review_studies,
                signed_studies,
            },
        )
        .collect();

    Ok(PatientPage { patients, has_more })
}

/// 病人列表筛选条的候选值：机构内有可见序列的设备 + 出现的模态（升序、去重）。
pub async fn list_patient_filter_options(
    pool: &PgPool,
    institution_id: i64,
    user_id: i64,
    is_admin: bool,
) -> Result<PatientFilterOptions, DbError> {
    let devices: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT DISTINCT d.id, d.name
         FROM dicom_devices d
         JOIN series se ON se.source_device_fk = d.id
         JOIN studies st ON st.id = se.study_fk
         WHERE st.institution_id = $1
           AND st.storage_tier <> 'quarantine'
           AND ($2 OR (d.status='active' AND se.source_status='trusted'
                AND EXISTS(SELECT 1 FROM user_device_grants g
                           WHERE g.user_fk=$3 AND g.device_fk=d.id)))
         ORDER BY d.name",
    )
    .bind(institution_id)
    .bind(is_admin)
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    let modalities: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT unnest(st.modalities) AS modality
         FROM studies st
         WHERE st.institution_id = $1
           AND st.storage_tier <> 'quarantine'
           AND cardinality(st.modalities) > 0
           AND ($2 OR EXISTS (
                SELECT 1 FROM series se
                JOIN dicom_devices d ON d.id = se.source_device_fk AND d.status = 'active'
                JOIN user_device_grants g ON g.device_fk = d.id AND g.user_fk = $3
                WHERE se.study_fk = st.id AND se.source_status = 'trusted'))
         ORDER BY modality",
    )
    .bind(institution_id)
    .bind(is_admin)
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    // 部位候选：机构内 DISTINCT body_part_examined（非空、去重），可见性口径与
    // modalities 一致（非管理员仅可见 trusted 序列 + active 已授权设备的部位）。
    let body_parts: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT se.body_part_examined AS body_part
         FROM series se
         JOIN studies st ON se.study_fk = st.id
         WHERE st.institution_id = $1
           AND st.storage_tier <> 'quarantine'
           AND se.body_part_examined IS NOT NULL
           AND btrim(se.body_part_examined) <> ''
           AND ($2 OR (se.source_status='trusted' AND EXISTS(
                SELECT 1 FROM dicom_devices d
                JOIN user_device_grants g ON g.device_fk = d.id AND g.user_fk = $3
                WHERE d.id = se.source_device_fk AND d.status = 'active')))
         ORDER BY body_part",
    )
    .bind(institution_id)
    .bind(is_admin)
    .bind(user_id)
    .fetch_all(pool)
    .await?;

    Ok(PatientFilterOptions {
        devices: devices
            .into_iter()
            .map(|(id, name)| FilterDevice { id, name })
            .collect(),
        modalities,
        body_parts,
    })
}

pub async fn list_patient_studies(
    pool: &PgPool,
    institution_id: i64,
    user_id: i64,
    is_admin: bool,
    patient_id: i64,
) -> Result<Vec<StudySummary>, DbError> {
    let rows: Vec<StudyRow> = sqlx::query_as(
        "SELECT st.study_instance_uid, st.study_date, st.study_time,
                st.accession_number, st.study_id, st.description,
                st.referring_physician, st.modalities,
                st.number_of_series, st.number_of_instances,
                CASE WHEN r.id IS NULL THEN 'pending'
                     WHEN r.status = 'signed' THEN 'signed'
                     WHEN r.status = 'submitted' THEN 'submitted'
                     WHEN r.status = 'under_review' THEN 'under_review'
                     ELSE 'writing' END
         FROM studies st
         JOIN patients p ON st.patient_fk = p.id
         LEFT JOIN diagnostic_reports r ON r.study_fk = st.id
         WHERE p.id = $1
           AND p.institution_id = $2
           AND st.institution_id = $2
           AND st.storage_tier <> 'quarantine'
           AND ($4 OR EXISTS(
                SELECT 1 FROM series visible
                JOIN dicom_devices d ON d.id=visible.source_device_fk AND d.status='active'
                JOIN user_device_grants g ON g.device_fk=d.id AND g.user_fk=$3
                WHERE visible.study_fk=st.id AND visible.source_status='trusted'))
         ORDER BY st.study_date DESC NULLS LAST,
                  st.study_time DESC NULLS LAST,
                  st.study_instance_uid",
    )
    .bind(patient_id)
    .bind(institution_id)
    .bind(user_id)
    .bind(is_admin)
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(
            |(
                study_uid,
                study_date,
                study_time,
                accession_number,
                study_id,
                description,
                referring_physician,
                modalities,
                series_count,
                instance_count,
                report_status,
            )| StudySummary {
                study_uid,
                study_date,
                study_time,
                accession_number,
                study_id,
                description,
                referring_physician,
                modalities,
                series_count,
                instance_count,
                report_status,
            },
        )
        .collect())
}

pub async fn list_study_series(
    pool: &PgPool,
    institution_id: i64,
    user_id: i64,
    is_admin: bool,
    study_uid: &str,
) -> Result<Vec<SeriesSummary>, DbError> {
    let rows: Vec<SeriesRow> = sqlx::query_as(
        "SELECT se.series_instance_uid, se.series_number, se.modality,
                se.description, se.body_part_examined, se.protocol_name,
                se.number_of_instances
         FROM series se
         JOIN studies st ON se.study_fk = st.id
         JOIN patients p ON st.patient_fk = p.id
         WHERE st.study_instance_uid = $1
           AND st.institution_id = $2
           AND st.storage_tier <> 'quarantine'
           AND p.institution_id = $2
           AND ($4 OR (se.source_status='trusted' AND EXISTS(
                SELECT 1 FROM dicom_devices d WHERE d.id=se.source_device_fk
                  AND d.status='active' AND EXISTS(
                    SELECT 1 FROM user_device_grants g WHERE g.user_fk=$3 AND g.device_fk=d.id))))
         ORDER BY se.series_number NULLS LAST, se.series_instance_uid",
    )
    .bind(study_uid)
    .bind(institution_id)
    .bind(user_id)
    .bind(is_admin)
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(
            |(
                series_uid,
                series_number,
                modality,
                description,
                body_part_examined,
                protocol_name,
                instance_count,
            )| SeriesSummary {
                series_uid,
                series_number,
                modality,
                description,
                body_part_examined,
                protocol_name,
                instance_count,
            },
        )
        .collect())
}

fn contains_pattern(value: &str) -> String {
    let escaped = value
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{escaped}%")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_text_is_treated_literally() {
        assert_eq!(contains_pattern(r"A%_\B"), r"%A\%\_\\B%");
    }
}
