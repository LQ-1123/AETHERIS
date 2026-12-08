//! Public v1 administration and radiology workflow API.

use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::{Extension, Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post, put};
use axum::{Json, Router};
use chrono::{DateTime, NaiveDate, Utc};
use fs2::available_space;
use pacs_auth::{AuthService, Identity, Permission, Role};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::WebState;

pub fn routes(state: WebState, auth: Arc<AuthService>) -> Router {
    let admin_auth = Arc::clone(&auth);
    let admin = Router::new()
        .route("/roles", get(roles))
        .route("/admin/overview", get(admin_overview))
        .route("/audit-logs", get(audit_logs))
        .route("/users", get(users).post(create_user))
        .route("/users/permissions", get(all_user_permissions))
        .route("/users/device-grants", get(all_user_grants))
        .route("/users/{user_id}", patch(update_user))
        .route(
            "/users/{user_id}/permissions",
            get(user_permissions).put(replace_user_permissions),
        )
        .route(
            "/users/{user_id}/device-grants",
            get(user_grants).put(replace_user_grants),
        )
        .route("/password-reset-requests", get(password_reset_requests))
        .route(
            "/password-reset-requests/{request_id}/approve",
            post(approve_password_reset),
        )
        .route(
            "/password-reset-requests/{request_id}/reject",
            post(reject_password_reset),
        )
        .route("/users/{user_id}/revoke-sessions", post(revoke_sessions))
        .route("/devices", get(devices).post(register_device))
        .route("/devices/{device_id}/approve", post(approve_device))
        .route(
            "/devices/{device_id}",
            patch(update_device_status)
                .put(update_device)
                .delete(delete_device),
        )
        .route("/series/{series_uid}/resolve-source", post(resolve_source))
        .route("/series-sources", get(series_sources))
        .route("/worklist/{work_id}/assign", post(assign))
        .route("/workload", get(workload))
        .route(
            "/institution/settings",
            get(institution_settings).patch(update_institution_settings),
        )
        .route("/institution/settings/test-llm", post(test_institution_llm))
        .route(
            "/report-templates/manage",
            get(admin_report_templates).post(create_admin_report_template),
        )
        .route(
            "/report-templates/manage/{template_id}",
            put(save_admin_report_template),
        )
        .route(
            "/report-templates/manage/{template_id}/publish",
            post(publish_admin_report_template),
        )
        .route(
            "/report-templates/manage/{template_id}/archive",
            post(archive_admin_report_template),
        )
        .route(
            "/report-templates/manage/{template_id}/versions",
            get(admin_report_template_versions),
        )
        .with_state(state.clone())
        .layer(axum::middleware::from_fn(move |request, next| {
            let auth = Arc::clone(&admin_auth);
            async move { pacs_auth::require(auth, Permission::ManageUsers, request, next).await }
        }));

    let clinical_auth = Arc::clone(&auth);
    let clinical = Router::new()
        .route(
            "/exam-requests",
            get(exam_requests).post(create_exam_request),
        )
        .route(
            "/exam-requests/study-candidates",
            get(exam_request_study_candidates),
        )
        .route(
            "/exam-requests/study/{study_uid}",
            get(exam_request_for_study).post(create_exam_request_for_study),
        )
        .route("/exam-requests/{request_id}", put(update_exam_request))
        .route("/exam-requests/{request_id}/bind", post(bind_exam_request))
        .route("/worklist", get(worklist))
        .route("/worklist/{work_id}/claim", post(claim))
        .route("/worklist/{work_id}/release", post(release))
        .route("/worklist/series/{series_uid}", get(work_item_by_series))
        .route("/worklist/study/{study_uid}", get(study_work_items))
        .route("/worklist/study/{study_uid}/claim", post(claim_study))
        .route("/worklist/study/{study_uid}/release", post(release_study))
        .route(
            "/studies/{study_uid}/clinical-context",
            get(clinical_context),
        )
        .route("/study-qc", get(study_qc_queue))
        .route(
            "/studies/{study_uid}/qc",
            get(study_qc).put(update_study_qc),
        )
        .route("/studies/{study_uid}/qc/events", get(study_qc_events))
        .route("/reports", get(list_reports).post(create_report))
        .route("/reports/{report_id}/draft", put(update_draft))
        .route("/reports/{report_id}/ai-draft", post(generate_ai_draft))
        .route(
            "/reports/{report_id}/ai-runs/{run_id}/apply",
            post(apply_ai_draft),
        )
        .route("/reports/{report_id}/sign", post(sign_report))
        .route("/reports/{report_id}/submit", post(submit_report))
        .route("/reports/{report_id}/review/start", post(review_start))
        .route("/reports/{report_id}/review/approve", post(approve_report))
        .route("/reports/{report_id}/review/return", post(return_report))
        .route(
            "/reports/{report_id}/review-events",
            get(report_review_events),
        )
        .route("/reports/{report_id}/amendments", post(begin_amendment))
        .route("/reports/{report_id}/versions", get(report_versions))
        .route("/report-templates", get(report_templates))
        .with_state(state)
        .layer(axum::middleware::from_fn(move |request, next| {
            let auth = Arc::clone(&clinical_auth);
            async move { pacs_auth::require(auth, Permission::ViewImages, request, next).await }
        }));
    admin.merge(clinical)
}

#[derive(Serialize)]
struct RoleInfo {
    name: &'static str,
    permissions: Vec<&'static str>,
}

async fn roles() -> Json<Vec<RoleInfo>> {
    let permissions = [
        (Permission::ViewImages, "view_images"),
        (Permission::UploadImages, "upload_images"),
        (Permission::WriteReport, "write_report"),
        (Permission::ManageUsers, "manage_users"),
        (Permission::ViewAuditLog, "view_audit_log"),
        (Permission::DeleteImages, "delete_images"),
        (Permission::EditDicomTags, "edit_dicom_tags"),
        (Permission::ViewDicomRevisions, "view_dicom_revisions"),
        (Permission::ReviewReport, "review_report"),
        (Permission::ViewAbnormalStudies, "view_abnormal_studies"),
    ];
    Json(
        Role::ALL
            .iter()
            .map(|role| RoleInfo {
                name: role.as_str(),
                permissions: permissions
                    .iter()
                    .filter_map(|(p, n)| role.can(*p).then_some(*n))
                    .collect(),
            })
            .collect(),
    )
}

async fn users(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
) -> Result<Json<Vec<pacs_auth::User>>, ApiError> {
    Ok(Json(
        pacs_auth::repository::list_users_for_institution(&state.pool, identity.institution_id)
            .await
            .map_err(ApiError::auth_repo)?,
    ))
}

async fn all_user_permissions(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
) -> Result<Json<HashMap<i64, Vec<String>>>, ApiError> {
    Ok(Json(
        pacs_db::list_all_user_permissions(&state.pool, identity.institution_id)
            .await
            .map_err(ApiError::db)?,
    ))
}

async fn user_permissions(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(user_id): Path<i64>,
) -> Result<Json<Vec<String>>, ApiError> {
    let user = pacs_auth::repository::find_by_id(&state.pool, user_id)
        .await
        .map_err(ApiError::auth_repo)?
        .filter(|user| user.institution_id == identity.institution_id)
        .ok_or_else(ApiError::not_found)?;
    let permissions =
        pacs_auth::repository::list_permission_grants(&state.pool, user.institution_id, user.id)
            .await
            .map_err(ApiError::auth_repo)?;
    Ok(Json(permissions))
}

#[derive(Deserialize)]
struct PermissionGrantsRequest {
    permissions: Vec<String>,
}

async fn replace_user_permissions(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(user_id): Path<i64>,
    Json(req): Json<PermissionGrantsRequest>,
) -> Result<Json<Vec<String>>, ApiError> {
    if req.permissions.iter().any(|permission| {
        !matches!(
            permission.as_str(),
            "review_report" | "view_abnormal_studies"
        )
    }) {
        return Err(ApiError::bad("unknown_permission", "包含不支持的权限位"));
    }
    let user = pacs_auth::repository::find_by_id(&state.pool, user_id)
        .await
        .map_err(ApiError::auth_repo)?
        .filter(|user| user.institution_id == identity.institution_id)
        .ok_or_else(ApiError::not_found)?;
    if req
        .permissions
        .iter()
        .any(|permission| permission == "review_report")
        && user.role != Role::Radiologist
    {
        return Err(ApiError::bad(
            "role_cannot_review",
            "仅放射科医师可获得报告审核权限",
        ));
    }
    if req
        .permissions
        .iter()
        .any(|permission| permission == "view_abnormal_studies")
        && !matches!(
            user.role,
            Role::Admin | Role::Radiologist | Role::Technician
        )
    {
        return Err(ApiError::bad(
            "role_cannot_view_abnormal_studies",
            "仅管理员、放射科医师或技师可获得异常 Study 查看权限",
        ));
    }
    Ok(Json(
        pacs_auth::repository::replace_permission_grants(
            &state.pool,
            identity.institution_id,
            user_id,
            &req.permissions,
            identity.user_id,
        )
        .await
        .map_err(ApiError::auth_repo)?,
    ))
}

#[derive(Deserialize)]
struct CreateUserRequest {
    username: String,
    display_name: Option<String>,
    role: Role,
    temporary_password: String,
    #[serde(default)]
    device_ids: Vec<Uuid>,
}

async fn create_user(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Json(req): Json<CreateUserRequest>,
) -> Result<(StatusCode, Json<pacs_auth::User>), ApiError> {
    let username = pacs_auth::normalize_username(&req.username)
        .map_err(|e| ApiError::bad("invalid_username", e.to_string()))?;
    pacs_auth::password::check_strength(&req.temporary_password, &username)
        .map_err(|e| ApiError::bad("weak_password", e.to_string()))?;
    let hash =
        pacs_auth::password::hash(&req.temporary_password).map_err(|_| ApiError::internal())?;
    let user = pacs_auth::repository::create_user_for_institution(
        &state.pool,
        identity.institution_id,
        pacs_auth::repository::NewUser {
            username: &username,
            display_name: req.display_name.as_deref(),
            password_hash: &hash,
            role: req.role,
            must_change_password: true,
        },
    )
    .await
    .map_err(ApiError::auth_repo)?;
    pacs_db::replace_user_device_grants(
        &state.pool,
        identity.institution_id,
        user.id,
        &req.device_ids,
        identity.user_id,
    )
    .await
    .map_err(ApiError::db)?;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::UserCreated,
        serde_json::json!({"user_id":user.id,"role":user.role.as_str()}),
    )
    .await;
    Ok((StatusCode::CREATED, Json(user)))
}

#[derive(Deserialize)]
struct UpdateUserRequest {
    display_name: Option<String>,
    role: Option<Role>,
    is_active: Option<bool>,
}

async fn update_user(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(user_id): Path<i64>,
    Json(req): Json<UpdateUserRequest>,
) -> Result<Json<pacs_auth::User>, ApiError> {
    let current = pacs_auth::repository::find_by_id(&state.pool, user_id)
        .await
        .map_err(ApiError::auth_repo)?
        .filter(|user| user.institution_id == identity.institution_id)
        .ok_or_else(ApiError::not_found)?;
    let removes_admin = current.role == Role::Admin
        && (req.role.is_some_and(|role| role != Role::Admin) || req.is_active == Some(false));
    let mut tx = state.pool.begin().await.map_err(|error| {
        tracing::error!(%error, "开始账号更新事务失败");
        ApiError::internal()
    })?;
    sqlx::query("SELECT id FROM institutions WHERE id=$1 FOR UPDATE")
        .bind(identity.institution_id)
        .execute(&mut *tx)
        .await
        .map_err(|error| {
            tracing::error!(%error, "锁定机构账号配置失败");
            ApiError::internal()
        })?;
    if removes_admin {
        let active_admins: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM users WHERE institution_id=$1 AND role='admin' AND is_active",
        )
        .bind(identity.institution_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|error| {
            tracing::error!(%error, "统计管理员账号失败");
            ApiError::internal()
        })?;
        if active_admins <= 1 {
            return Err(ApiError {
                status: StatusCode::CONFLICT,
                code: "last_admin",
                message: "不能停用或降级机构内最后一个管理员".to_owned(),
            });
        }
    }
    sqlx::query(
        r#"UPDATE users SET display_name=COALESCE($3,display_name),
                  role=COALESCE($4,role),is_active=COALESCE($5,is_active)
           WHERE id=$1 AND institution_id=$2"#,
    )
    .bind(user_id)
    .bind(identity.institution_id)
    .bind(req.display_name.as_deref())
    .bind(req.role.map(Role::as_str))
    .bind(req.is_active)
    .execute(&mut *tx)
    .await
    .map_err(|error| {
        tracing::error!(%error, "更新账号失败");
        ApiError::internal()
    })?;
    if let Some(role) = req.role {
        match role {
            Role::Viewer => {
                sqlx::query("DELETE FROM user_permission_grants WHERE user_fk=$1")
                    .bind(user_id)
                    .execute(&mut *tx)
                    .await
                    .map_err(|_| ApiError::internal())?;
            }
            Role::Admin | Role::Technician => {
                sqlx::query(
                    "DELETE FROM user_permission_grants WHERE user_fk=$1 AND permission='review_report'",
                )
                .bind(user_id)
                .execute(&mut *tx)
                .await
                .map_err(|_| ApiError::internal())?;
            }
            Role::Radiologist => {}
        }
    }
    if req.is_active == Some(false) || req.role.is_some_and(|role| role != current.role) {
        sqlx::query(
            "UPDATE refresh_tokens SET revoked_at=now() WHERE user_fk=$1 AND revoked_at IS NULL",
        )
        .bind(user_id)
        .execute(&mut *tx)
        .await
        .map_err(|error| {
            tracing::error!(%error, "吊销账号会话失败");
            ApiError::internal()
        })?;
    }
    tx.commit().await.map_err(|error| {
        tracing::error!(%error, "提交账号更新事务失败");
        ApiError::internal()
    })?;
    let updated = pacs_auth::repository::find_by_id(&state.pool, user_id)
        .await
        .map_err(ApiError::auth_repo)?
        .ok_or_else(ApiError::not_found)?;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::UserModified,
        serde_json::json!({"user_id":user_id,"role":updated.role.as_str(),"is_active":updated.is_active}),
    )
    .await;
    Ok(Json(updated))
}

async fn all_user_grants(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
) -> Result<Json<HashMap<i64, Vec<Uuid>>>, ApiError> {
    Ok(Json(
        pacs_db::list_all_user_device_grants(&state.pool, identity.institution_id)
            .await
            .map_err(ApiError::db)?,
    ))
}

async fn user_grants(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(user_id): Path<i64>,
) -> Result<Json<Vec<Uuid>>, ApiError> {
    Ok(Json(
        pacs_db::user_device_grants(&state.pool, identity.institution_id, user_id)
            .await
            .map_err(ApiError::db)?,
    ))
}

#[derive(Deserialize)]
struct GrantsRequest {
    device_ids: Vec<Uuid>,
}
async fn replace_user_grants(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(user_id): Path<i64>,
    Json(req): Json<GrantsRequest>,
) -> Result<Json<Vec<Uuid>>, ApiError> {
    let grants = pacs_db::replace_user_device_grants(
        &state.pool,
        identity.institution_id,
        user_id,
        &req.device_ids,
        identity.user_id,
    )
    .await
    .map_err(ApiError::db)?;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::DeviceGrantChanged,
        serde_json::json!({"user_id":user_id,"device_ids":grants}),
    )
    .await;
    Ok(Json(grants))
}

async fn password_reset_requests(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
) -> Result<Json<Vec<pacs_auth::PasswordResetRequest>>, ApiError> {
    Ok(Json(
        pacs_auth::repository::list_pending_password_reset_requests(
            &state.pool,
            identity.institution_id,
        )
        .await
        .map_err(ApiError::auth_repo)?,
    ))
}

async fn approve_password_reset(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(request_id): Path<i64>,
) -> Result<Json<pacs_auth::PasswordResetRequest>, ApiError> {
    review_password_reset(&state, &identity, request_id, true).await
}

async fn reject_password_reset(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(request_id): Path<i64>,
) -> Result<Json<pacs_auth::PasswordResetRequest>, ApiError> {
    review_password_reset(&state, &identity, request_id, false).await
}

async fn review_password_reset(
    state: &WebState,
    identity: &Identity,
    request_id: i64,
    approve: bool,
) -> Result<Json<pacs_auth::PasswordResetRequest>, ApiError> {
    let reviewed = pacs_auth::repository::review_password_reset_request(
        &state.pool,
        identity.institution_id,
        request_id,
        identity.user_id,
        approve,
    )
    .await
    .map_err(ApiError::auth_repo)?
    .ok_or_else(ApiError::not_found)?;
    audit(
        state,
        identity,
        if approve {
            pacs_auth::audit::Action::PasswordResetApproved
        } else {
            pacs_auth::audit::Action::PasswordResetRejected
        },
        serde_json::json!({"request_id":request_id,"user_id":reviewed.user_id}),
    )
    .await;
    Ok(Json(reviewed))
}

async fn revoke_sessions(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(user_id): Path<i64>,
) -> Result<StatusCode, ApiError> {
    let user = pacs_auth::repository::find_by_id(&state.pool, user_id)
        .await
        .map_err(ApiError::auth_repo)?
        .filter(|u| u.institution_id == identity.institution_id)
        .ok_or_else(ApiError::not_found)?;
    pacs_auth::repository::revoke_all_for_user(&state.pool, user.id)
        .await
        .map_err(ApiError::auth_repo)?;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::SessionsRevoked,
        serde_json::json!({"user_id": user.id, "username": user.username}),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct DeviceQuery {
    status: Option<String>,
}
async fn devices(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Query(q): Query<DeviceQuery>,
) -> Result<Json<Vec<pacs_db::DicomDevice>>, ApiError> {
    Ok(Json(
        pacs_db::list_devices(&state.pool, identity.institution_id, q.status.as_deref())
            .await
            .map_err(ApiError::db)?,
    ))
}

#[derive(Deserialize)]
struct ApproveDeviceRequest {
    name: String,
    modality_hint: Option<String>,
}

#[derive(Deserialize)]
struct RegisterDeviceRequest {
    name: String,
    calling_ae_title: String,
    source_ip: String,
    modality_hint: Option<String>,
}
async fn register_device(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Json(req): Json<RegisterDeviceRequest>,
) -> Result<(StatusCode, Json<pacs_db::DicomDevice>), ApiError> {
    if req.name.trim().is_empty()
        || req.calling_ae_title.trim().is_empty()
        || req.source_ip.trim().is_empty()
    {
        return Err(ApiError::bad(
            "invalid_device_fields",
            "设备名称、AE Title 与来源 IP 不能为空",
        ));
    }
    let device = pacs_db::register_device(
        &state.pool,
        identity.institution_id,
        &req.name,
        &req.calling_ae_title,
        &req.source_ip,
        req.modality_hint.as_deref(),
    )
    .await
    .map_err(ApiError::db)?;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::DeviceRegistered,
        serde_json::json!({
            "device_id":device.id,
            "calling_ae_title":device.calling_ae_title,
            "source_ip":device.source_ip,
        }),
    )
    .await;
    Ok((StatusCode::CREATED, Json(device)))
}

#[derive(Deserialize)]
struct SeriesSourcesQuery {
    unattributed: Option<bool>,
    limit: Option<i64>,
    offset: Option<i64>,
}
async fn series_sources(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Query(q): Query<SeriesSourcesQuery>,
) -> Result<Json<Vec<pacs_db::SeriesSourceEntry>>, ApiError> {
    Ok(Json(
        pacs_db::list_series_sources(
            &state.pool,
            identity.institution_id,
            q.unattributed.unwrap_or(true),
            q.limit.unwrap_or(100),
            q.offset.unwrap_or(0),
        )
        .await
        .map_err(ApiError::db)?,
    ))
}

async fn approve_device(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(device_id): Path<Uuid>,
    Json(req): Json<ApproveDeviceRequest>,
) -> Result<Json<pacs_db::DicomDevice>, ApiError> {
    if req.name.trim().is_empty() {
        return Err(ApiError::bad("invalid_device_name", "设备名称不能为空"));
    }
    let device = pacs_db::approve_device(
        &state.pool,
        identity.institution_id,
        device_id,
        pacs_db::ApproveDevice {
            name: &req.name,
            modality_hint: req.modality_hint.as_deref(),
        },
        identity.user_id,
    )
    .await
    .map_err(ApiError::db)?;
    audit(&state, &identity, pacs_auth::audit::Action::DeviceApproved,
        serde_json::json!({"device_id":device.id,"calling_ae_title":device.calling_ae_title,"source_ip":device.source_ip})).await;
    Ok(Json(device))
}

#[derive(Deserialize)]
struct DeviceStatusRequest {
    status: String,
}
async fn update_device_status(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(device_id): Path<Uuid>,
    Json(req): Json<DeviceStatusRequest>,
) -> Result<StatusCode, ApiError> {
    if !matches!(req.status.as_str(), "active" | "disabled") {
        return Err(ApiError::bad(
            "invalid_device_status",
            "状态必须是 active 或 disabled",
        ));
    }
    pacs_db::set_device_status(&state.pool, identity.institution_id, device_id, &req.status)
        .await
        .map_err(ApiError::db)?;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::DeviceUpdated,
        serde_json::json!({"device_id": device_id, "status": req.status}),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct UpdateDeviceRequest {
    name: String,
    calling_ae_title: Option<String>,
    source_ip: String,
    modality_hint: Option<String>,
}

async fn update_device(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(device_id): Path<Uuid>,
    Json(req): Json<UpdateDeviceRequest>,
) -> Result<Json<pacs_db::DicomDevice>, ApiError> {
    let device = pacs_db::update_device(
        &state.pool,
        identity.institution_id,
        device_id,
        pacs_db::UpdateDevice {
            name: &req.name,
            calling_ae_title: req.calling_ae_title.as_deref(),
            source_ip: &req.source_ip,
            modality_hint: req.modality_hint.as_deref(),
        },
    )
    .await
    .map_err(ApiError::db)?;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::DeviceUpdated,
        serde_json::json!({
            "device_id": device.id,
            "name": device.name,
            "calling_ae_title": device.calling_ae_title,
            "source_ip": device.source_ip,
            "modality_hint": device.modality_hint,
        }),
    )
    .await;
    Ok(Json(device))
}

async fn delete_device(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(device_id): Path<Uuid>,
) -> Result<StatusCode, ApiError> {
    let deleted = pacs_db::delete_device(&state.pool, identity.institution_id, device_id)
        .await
        .map_err(ApiError::db)?;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::DeviceDeleted,
        serde_json::json!({
            "device_id": deleted.id,
            "name": deleted.name,
            "calling_ae_title": deleted.calling_ae_title,
            "source_ip": deleted.source_ip,
        }),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize)]
struct AdminOverviewNode {
    ae_title: String,
    listen_host: String,
    listen_port: u16,
}

#[derive(Serialize)]
struct AdminOverviewResponse {
    counts: pacs_db::AdminOverviewCounts,
    storage_used_percent: Option<f64>,
    storage_total_bytes: Option<u64>,
    storage_available_bytes: Option<u64>,
    local_node: Option<AdminOverviewNode>,
}

async fn admin_overview(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
) -> Result<Json<AdminOverviewResponse>, ApiError> {
    let counts = pacs_db::admin_overview_counts(&state.pool, identity.institution_id)
        .await
        .map_err(ApiError::db)?;
    let (storage_used_percent, storage_total_bytes, storage_available_bytes) = if let Some(store) =
        &state.store
        && let (Ok(total), Ok(available)) = (
            fs2::total_space(store.root()),
            available_space(store.root()),
        )
        && total > 0
    {
        let used_pct = ((total.saturating_sub(available)) as f64 / total as f64) * 100.0;
        (Some(used_pct), Some(total), Some(available))
    } else {
        (None, None, None)
    };
    let local_node = state.dicom_node.as_ref().map(|node| AdminOverviewNode {
        ae_title: node.ae_title.clone(),
        listen_host: node.bind.ip().to_string(),
        listen_port: node.bind.port(),
    });
    Ok(Json(AdminOverviewResponse {
        counts,
        storage_used_percent,
        storage_total_bytes,
        storage_available_bytes,
        local_node,
    }))
}

#[derive(Deserialize)]
struct AuditLogsQuery {
    username: Option<String>,
    action: Option<String>,
    outcome: Option<String>,
    patient_id: Option<String>,
    date_from: Option<NaiveDate>,
    date_to: Option<NaiveDate>,
    limit: Option<i64>,
    offset: Option<i64>,
}

#[derive(Serialize)]
struct AuditLogsResponse {
    items: Vec<pacs_db::AuditLogRow>,
    total: i64,
}

async fn audit_logs(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Query(q): Query<AuditLogsQuery>,
) -> Result<Json<AuditLogsResponse>, ApiError> {
    if !identity.role.can(Permission::ViewAuditLog) {
        return Err(ApiError::forbidden("missing_view_audit_log"));
    }
    let filter = pacs_db::AuditLogFilter {
        username: q.username,
        action: q.action,
        outcome: q.outcome,
        patient_id: q.patient_id,
        date_from: q.date_from,
        date_to: q.date_to,
        limit: q.limit.unwrap_or(50),
        offset: q.offset.unwrap_or(0),
    };
    let (items, total) = pacs_db::query_audit_logs(&state.pool, identity.institution_id, &filter)
        .await
        .map_err(ApiError::db)?;
    Ok(Json(AuditLogsResponse { items, total }))
}

#[derive(Deserialize)]
struct ResolveSourceRequest {
    device_id: Uuid,
}
async fn resolve_source(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(series_uid): Path<String>,
    Json(req): Json<ResolveSourceRequest>,
) -> Result<StatusCode, ApiError> {
    pacs_core::Uid::parse(&series_uid)
        .map_err(|_| ApiError::bad("invalid_uid", "Series UID 无效"))?;
    pacs_db::resolve_series_source(
        &state.pool,
        identity.institution_id,
        &series_uid,
        req.device_id,
    )
    .await
    .map_err(ApiError::db)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct WorklistQuery {
    date: Option<NaiveDate>,
    status: Option<String>,
}
async fn worklist(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Query(q): Query<WorklistQuery>,
) -> Result<Json<Vec<pacs_db::ClinicalWorkItem>>, ApiError> {
    let date = match q.date {
        Some(date) => date,
        None => pacs_db::institution_today(&state.pool, identity.institution_id)
            .await
            .map_err(ApiError::db)?,
    };
    Ok(Json(
        pacs_db::list_clinical_work(
            &state.pool,
            identity.institution_id,
            identity.user_id,
            identity.role == Role::Admin,
            date,
            q.status.as_deref(),
        )
        .await
        .map_err(ApiError::db)?,
    ))
}

/// 按序列查工作项（报告面板用）：不受工作列表「仅当天」的日期过滤限制，
/// 历史入库的序列也能领取并撰写报告。
async fn work_item_by_series(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(series_uid): Path<String>,
) -> Result<Json<pacs_db::ClinicalWorkItem>, ApiError> {
    pacs_core::Uid::parse(&series_uid)
        .map_err(|_| ApiError::bad("invalid_uid", "Series UID 无效"))?;
    let item = pacs_db::work_item_for_series(
        &state.pool,
        identity.institution_id,
        identity.user_id,
        identity.role == Role::Admin,
        &series_uid,
    )
    .await
    .map_err(ApiError::db)?
    .ok_or(ApiError::not_found())?;
    Ok(Json(item))
}

/// 报告按检查一份：列出检查下所有序列的工作项。
async fn study_work_items(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(study_uid): Path<String>,
) -> Result<Json<Vec<pacs_db::ClinicalWorkItem>>, ApiError> {
    pacs_core::Uid::parse(&study_uid)
        .map_err(|_| ApiError::bad("invalid_uid", "Study UID 无效"))?;
    Ok(Json(
        pacs_db::study_work_items(
            &state.pool,
            identity.institution_id,
            identity.user_id,
            identity.role == Role::Admin,
            &study_uid,
        )
        .await
        .map_err(ApiError::db)?,
    ))
}

/// 领取检查下所有 pending 工作项（报告按检查，领取一次性覆盖全部序列）。
async fn claim_study(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(study_uid): Path<String>,
) -> Result<Json<usize>, ApiError> {
    if !matches!(identity.role, Role::Radiologist | Role::Admin) {
        return Err(ApiError::forbidden("radiologist_required"));
    }
    pacs_core::Uid::parse(&study_uid)
        .map_err(|_| ApiError::bad("invalid_uid", "Study UID 无效"))?;
    let count = pacs_db::claim_study(
        &state.pool,
        identity.institution_id,
        &study_uid,
        identity.user_id,
    )
    .await
    .map_err(ApiError::db)?;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::WorkItemClaimed,
        serde_json::json!({"study_uid":study_uid,"count":count}),
    )
    .await;
    Ok(Json(count))
}

/// 释放检查下所有由当前用户领取的工作项。
async fn release_study(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(study_uid): Path<String>,
) -> Result<StatusCode, ApiError> {
    if !matches!(identity.role, Role::Radiologist | Role::Admin) {
        return Err(ApiError::forbidden("radiologist_required"));
    }
    pacs_core::Uid::parse(&study_uid)
        .map_err(|_| ApiError::bad("invalid_uid", "Study UID 无效"))?;
    pacs_db::release_study(
        &state.pool,
        identity.institution_id,
        &study_uid,
        identity.user_id,
    )
    .await
    .map_err(ApiError::db)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, sqlx::FromRow)]
struct ClinicalStudyHeader {
    patient_id: String,
    patient_name: Option<String>,
    study_uid: String,
    study_date: Option<NaiveDate>,
    description: Option<String>,
    hidden_series_count: i64,
}

#[derive(Serialize)]
struct ClinicalContext {
    #[serde(flatten)]
    header: ClinicalStudyHeader,
    access_incomplete: bool,
    series: Vec<pacs_db::SeriesSummary>,
    reports: Vec<pacs_db::DiagnosticReport>,
}

async fn clinical_context(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(study_uid): Path<String>,
) -> Result<Json<ClinicalContext>, ApiError> {
    pacs_core::Uid::parse(&study_uid)
        .map_err(|_| ApiError::bad("invalid_uid", "Study UID 无效"))?;
    let is_admin = identity.role == Role::Admin;
    if !pacs_db::can_access_study(
        &state.pool,
        identity.institution_id,
        identity.user_id,
        is_admin,
        &study_uid,
    )
    .await
    .map_err(ApiError::db)?
    {
        return Err(ApiError::not_found());
    }
    let series = pacs_db::list_study_series(
        &state.pool,
        identity.institution_id,
        identity.user_id,
        is_admin,
        &study_uid,
    )
    .await
    .map_err(ApiError::db)?;
    let visible = series.len() as i64;
    let header: ClinicalStudyHeader = sqlx::query_as(
        r#"SELECT p.patient_id,p.name patient_name,st.study_instance_uid study_uid,
                  st.study_date,st.description,
                  GREATEST(count(se.id)-$3,0)::BIGINT hidden_series_count
           FROM studies st JOIN patients p ON p.id=st.patient_fk
           LEFT JOIN series se ON se.study_fk=st.id
           WHERE st.institution_id=$1 AND st.study_instance_uid=$2
           GROUP BY p.id,st.id"#,
    )
    .bind(identity.institution_id)
    .bind(&study_uid)
    .bind(visible)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| {
        tracing::error!(%e);
        ApiError::internal()
    })?
    .ok_or_else(ApiError::not_found)?;
    let reports = pacs_db::list_reports(
        &state.pool,
        identity.institution_id,
        identity.user_id,
        is_admin,
        &study_uid,
    )
    .await
    .map_err(ApiError::db)?;
    Ok(Json(ClinicalContext {
        access_incomplete: header.hidden_series_count > 0,
        header,
        series,
        reports,
    }))
}

#[derive(Deserialize)]
struct RevisionRequest {
    revision: i32,
}
async fn claim(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(work_id): Path<Uuid>,
    Json(req): Json<RevisionRequest>,
) -> Result<StatusCode, ApiError> {
    if !matches!(identity.role, Role::Radiologist | Role::Admin) {
        return Err(ApiError::forbidden("radiologist_required"));
    }
    pacs_db::claim_work_item(
        &state.pool,
        identity.institution_id,
        work_id,
        identity.user_id,
        req.revision,
    )
    .await
    .map_err(ApiError::db)?;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::WorkItemClaimed,
        serde_json::json!({"work_item_id":work_id}),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

async fn release(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(work_id): Path<Uuid>,
    Json(req): Json<RevisionRequest>,
) -> Result<StatusCode, ApiError> {
    pacs_db::release_work_item(
        &state.pool,
        identity.institution_id,
        work_id,
        identity.user_id,
        identity.role == Role::Admin,
        req.revision,
    )
    .await
    .map_err(ApiError::db)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct AssignRequest {
    doctor_id: i64,
    revision: i32,
}
async fn assign(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(work_id): Path<Uuid>,
    Json(req): Json<AssignRequest>,
) -> Result<StatusCode, ApiError> {
    pacs_db::assign_work_item(
        &state.pool,
        identity.institution_id,
        work_id,
        req.doctor_id,
        req.revision,
    )
    .await
    .map_err(ApiError::db)?;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::WorkItemAssigned,
        serde_json::json!({"work_item_id":work_id,"doctor_id":req.doctor_id}),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

fn require_exam_request_editor(identity: &Identity) -> Result<(), ApiError> {
    if matches!(identity.role, Role::Technician | Role::Admin) {
        Ok(())
    } else {
        Err(ApiError::forbidden("exam_request_editor_required"))
    }
}

fn require_exam_request_reader(identity: &Identity) -> Result<(), ApiError> {
    if matches!(
        identity.role,
        Role::Technician | Role::Radiologist | Role::Admin
    ) {
        Ok(())
    } else {
        Err(ApiError::forbidden("exam_request_reader_required"))
    }
}

#[derive(Deserialize)]
struct ExamRequestsQuery {
    status: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

async fn exam_requests(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Query(q): Query<ExamRequestsQuery>,
) -> Result<Json<Vec<pacs_db::ExamRequest>>, ApiError> {
    require_exam_request_reader(&identity)?;
    Ok(Json(
        pacs_db::list_exam_requests(
            &state.pool,
            identity.institution_id,
            q.status.as_deref(),
            q.limit.unwrap_or(100),
            q.offset.unwrap_or(0),
        )
        .await
        .map_err(ApiError::db)?,
    ))
}

#[derive(Deserialize)]
struct ExamRequestPayload {
    patient_id: String,
    patient_name: String,
    patient_birth_date: Option<NaiveDate>,
    patient_sex: Option<String>,
    modality: String,
    body_part: String,
    request_type: String,
    clinical_indication: String,
    scheduled_at: Option<DateTime<Utc>>,
}

impl ExamRequestPayload {
    fn as_input(&self) -> pacs_db::ExamRequestInput<'_> {
        pacs_db::ExamRequestInput {
            patient_id: &self.patient_id,
            patient_name: &self.patient_name,
            patient_birth_date: self.patient_birth_date,
            patient_sex: self.patient_sex.as_deref(),
            modality: &self.modality,
            body_part: &self.body_part,
            request_type: &self.request_type,
            clinical_indication: &self.clinical_indication,
            scheduled_at: self.scheduled_at,
        }
    }
}

async fn create_exam_request(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Json(req): Json<ExamRequestPayload>,
) -> Result<(StatusCode, Json<pacs_db::ExamRequest>), ApiError> {
    require_exam_request_editor(&identity)?;
    let created = pacs_db::create_exam_request(
        &state.pool,
        identity.institution_id,
        identity.user_id,
        req.as_input(),
    )
    .await
    .map_err(ApiError::db)?;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::ExamRequestCreated,
        serde_json::json!({"request_id":created.id,"patient_id":created.patient_id}),
    )
    .await;
    Ok((StatusCode::CREATED, Json(created)))
}

#[derive(Deserialize)]
struct ExistingStudyExamRequestPayload {
    modality: String,
    body_part: String,
    request_type: String,
    clinical_indication: String,
    scheduled_at: Option<DateTime<Utc>>,
    #[serde(default)]
    patient_id: Option<String>,
    #[serde(default)]
    patient_name: Option<String>,
    #[serde(default)]
    patient_sex: Option<String>,
    #[serde(default)]
    patient_birth_date: Option<NaiveDate>,
}

async fn create_exam_request_for_study(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(study_uid): Path<String>,
    Json(req): Json<ExistingStudyExamRequestPayload>,
) -> Result<(StatusCode, Json<pacs_db::ExamRequest>), ApiError> {
    require_exam_request_editor(&identity)?;
    pacs_core::Uid::parse(&study_uid)
        .map_err(|_| ApiError::bad("invalid_uid", "Study UID 无效"))?;
    let created = pacs_db::create_exam_request_for_study(
        &state.pool,
        identity.institution_id,
        identity.user_id,
        &study_uid,
        pacs_db::ExistingStudyExamRequestInput {
            modality: &req.modality,
            body_part: &req.body_part,
            request_type: &req.request_type,
            clinical_indication: &req.clinical_indication,
            scheduled_at: req.scheduled_at,
            patient_id: req.patient_id.as_deref(),
            patient_name: req.patient_name.as_deref(),
            patient_sex: req.patient_sex.as_deref(),
            patient_birth_date: req.patient_birth_date,
        },
    )
    .await
    .map_err(ApiError::db)?;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::ExamRequestCreated,
        serde_json::json!({"request_id":created.id,"patient_id":created.patient_id,"study_uid":study_uid,"source":"existing_study"}),
    )
    .await;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::ExamRequestBound,
        serde_json::json!({"request_id":created.id,"study_uid":study_uid,"source":"created_for_existing_study"}),
    )
    .await;
    Ok((StatusCode::CREATED, Json(created)))
}

#[derive(Deserialize)]
struct UpdateExamRequestPayload {
    revision: i32,
    #[serde(flatten)]
    request: ExamRequestPayload,
}

async fn update_exam_request(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(request_id): Path<Uuid>,
    Json(req): Json<UpdateExamRequestPayload>,
) -> Result<Json<pacs_db::ExamRequest>, ApiError> {
    require_exam_request_editor(&identity)?;
    let updated = pacs_db::update_exam_request(
        &state.pool,
        identity.institution_id,
        request_id,
        req.revision,
        req.request.as_input(),
    )
    .await
    .map_err(ApiError::db)?;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::ExamRequestUpdated,
        serde_json::json!({"request_id":request_id}),
    )
    .await;
    Ok(Json(updated))
}

#[derive(Deserialize)]
struct BindExamRequestPayload {
    study_uid: String,
    revision: i32,
}

async fn bind_exam_request(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(request_id): Path<Uuid>,
    Json(req): Json<BindExamRequestPayload>,
) -> Result<Json<pacs_db::ExamRequest>, ApiError> {
    require_exam_request_editor(&identity)?;
    pacs_core::Uid::parse(&req.study_uid)
        .map_err(|_| ApiError::bad("invalid_uid", "Study UID 无效"))?;
    let bound = pacs_db::bind_exam_request(
        &state.pool,
        identity.institution_id,
        request_id,
        &req.study_uid,
        req.revision,
    )
    .await
    .map_err(ApiError::db)?;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::ExamRequestBound,
        serde_json::json!({"request_id":request_id,"study_uid":req.study_uid}),
    )
    .await;
    Ok(Json(bound))
}

async fn exam_request_for_study(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(study_uid): Path<String>,
) -> Result<Json<Option<pacs_db::ExamRequest>>, ApiError> {
    require_exam_request_reader(&identity)?;
    pacs_core::Uid::parse(&study_uid)
        .map_err(|_| ApiError::bad("invalid_uid", "Study UID 无效"))?;
    if identity.role == Role::Radiologist
        && !pacs_db::can_access_study(
            &state.pool,
            identity.institution_id,
            identity.user_id,
            false,
            &study_uid,
        )
        .await
        .map_err(ApiError::db)?
    {
        return Err(ApiError::not_found());
    }
    Ok(Json(
        pacs_db::exam_request_for_study(&state.pool, identity.institution_id, &study_uid)
            .await
            .map_err(ApiError::db)?,
    ))
}

#[derive(Deserialize)]
struct StudyCandidatesQuery {
    query: Option<String>,
    limit: Option<i64>,
}

async fn exam_request_study_candidates(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Query(q): Query<StudyCandidatesQuery>,
) -> Result<Json<Vec<pacs_db::ExamRequestStudyCandidate>>, ApiError> {
    require_exam_request_editor(&identity)?;
    Ok(Json(
        pacs_db::list_exam_request_study_candidates(
            &state.pool,
            identity.institution_id,
            q.query.as_deref().unwrap_or(""),
            q.limit.unwrap_or(50),
        )
        .await
        .map_err(ApiError::db)?,
    ))
}

#[derive(Deserialize)]
struct WorkloadQuery {
    date_from: NaiveDate,
    date_to: NaiveDate,
}

#[derive(Serialize)]
struct InstitutionSettings {
    review_required: bool,
    llm: InstitutionLlmSettings,
}

#[derive(Deserialize)]
struct UpdateInstitutionSettingsRequest {
    review_required: bool,
    #[serde(default)]
    llm: Option<UpdateInstitutionLlmSettings>,
}

#[derive(Serialize)]
struct InstitutionLlmSettings {
    enabled: bool,
    provider: String,
    base_url: Option<String>,
    model: Option<String>,
    api_key_configured: bool,
    api_key_hint: Option<String>,
}

#[derive(Deserialize)]
struct UpdateInstitutionLlmSettings {
    enabled: bool,
    provider: String,
    base_url: Option<String>,
    model: Option<String>,
    api_key: Option<String>,
    #[serde(default)]
    clear_api_key: bool,
}

#[derive(Debug, sqlx::FromRow)]
struct InstitutionSettingsRow {
    review_required: bool,
    llm_enabled: bool,
    llm_provider: String,
    llm_base_url: Option<String>,
    llm_model: Option<String>,
    llm_api_key_ciphertext: Option<String>,
    llm_api_key_hint: Option<String>,
}

fn llm_public_settings(row: &InstitutionSettingsRow) -> InstitutionLlmSettings {
    InstitutionLlmSettings {
        enabled: row.llm_enabled,
        provider: row.llm_provider.clone(),
        base_url: row.llm_base_url.clone(),
        model: row.llm_model.clone(),
        api_key_configured: row.llm_api_key_ciphertext.is_some(),
        api_key_hint: row.llm_api_key_hint.clone(),
    }
}

async fn institution_settings_row(
    pool: &sqlx::PgPool,
    institution_id: i64,
) -> Result<InstitutionSettingsRow, ApiError> {
    sqlx::query_as(
        "SELECT review_required,llm_enabled,llm_provider,llm_base_url,llm_model,
                llm_api_key_ciphertext,llm_api_key_hint
         FROM institutions WHERE id=$1",
    )
    .bind(institution_id)
    .fetch_optional(pool)
    .await
    .map_err(|error| {
        tracing::error!(%error, "读取机构设置失败");
        ApiError::internal()
    })?
    .ok_or_else(ApiError::not_found)
}

async fn institution_llm_config(
    pool: &sqlx::PgPool,
    institution_id: i64,
) -> Result<crate::llm::LlmConfig, ApiError> {
    let row = institution_settings_row(pool, institution_id).await?;
    let api_key = row
        .llm_api_key_ciphertext
        .as_deref()
        .map(crate::llm::open_api_key)
        .transpose()
        .map_err(|_| {
            tracing::error!(institution_id, "机构 LLM API key 解密失败");
            ApiError::service_unavailable("llm_configuration_error", "LLM 密钥无法解密，请重新配置")
        })?;
    crate::llm::LlmConfig::from_stored(
        row.llm_enabled,
        &row.llm_provider,
        row.llm_base_url.as_deref(),
        row.llm_model.as_deref(),
        api_key,
    )
    .map_err(|_| {
        ApiError::service_unavailable("llm_configuration_error", "LLM 配置无效，请联系管理员")
    })
}

async fn institution_settings(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
) -> Result<Json<InstitutionSettings>, ApiError> {
    let row = institution_settings_row(&state.pool, identity.institution_id).await?;
    Ok(Json(InstitutionSettings {
        review_required: row.review_required,
        llm: llm_public_settings(&row),
    }))
}

async fn test_institution_llm(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Json(req): Json<UpdateInstitutionLlmSettings>,
) -> Result<Json<crate::llm::LlmConnectionProbe>, ApiError> {
    if req.provider != "openai_compatible" {
        return Err(ApiError::bad(
            "llm_provider_invalid",
            "当前仅支持 OpenAI-compatible provider",
        ));
    }
    let base_url = req
        .base_url
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    let Some(base_url_str) = base_url.as_deref() else {
        return Err(ApiError::bad("llm_base_url_invalid", "请填写 LLM Base URL"));
    };
    if crate::llm::normalize_base_url_for_validation(base_url_str).is_none() {
        return Err(ApiError::bad(
            "llm_base_url_invalid",
            "LLM Base URL 必须是 HTTP(S) 地址（非本机需 HTTPS）",
        ));
    }
    let model = req
        .model
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    if model.is_none() {
        return Err(ApiError::bad("llm_model_invalid", "请填写 LLM 模型名"));
    }
    let row = institution_settings_row(&state.pool, identity.institution_id).await?;
    let api_key = if req.clear_api_key {
        None
    } else if let Some(new_key) = req
        .api_key
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
    {
        Some(new_key)
    } else {
        row.llm_api_key_ciphertext
            .as_deref()
            .map(crate::llm::open_api_key)
            .transpose()
            .map_err(|_| {
                ApiError::service_unavailable(
                    "llm_configuration_error",
                    "已保存的 LLM 密钥无法解密",
                )
            })?
    };
    let config = crate::llm::LlmConfig::from_stored(
        true,
        &req.provider,
        Some(base_url_str),
        model.as_deref(),
        api_key,
    )
    .map_err(|_| ApiError::bad("llm_configuration_invalid", "LLM 配置无效"))?;
    let probe = config
        .test_connection()
        .await
        .map_err(|error| match error {
            crate::llm::LlmError::UpstreamStatus(status) => ApiError::bad(
                "llm_probe_failed",
                format!("LLM 上游返回状态码 HTTP {status}"),
            ),
            crate::llm::LlmError::Upstream => ApiError::bad(
                "llm_probe_failed",
                "无法连接到 LLM 服务地址，请检查网络或 URL",
            ),
            _ => ApiError::bad("llm_probe_failed", "LLM 连通性测试失败"),
        })?;
    Ok(Json(probe))
}

async fn update_institution_settings(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Json(req): Json<UpdateInstitutionSettingsRequest>,
) -> Result<Json<InstitutionSettings>, ApiError> {
    let mut tx = state.pool.begin().await.map_err(|_| ApiError::internal())?;
    let current: InstitutionSettingsRow = sqlx::query_as(
        "SELECT review_required,llm_enabled,llm_provider,llm_base_url,llm_model,
                llm_api_key_ciphertext,llm_api_key_hint
         FROM institutions WHERE id=$1 FOR UPDATE",
    )
    .bind(identity.institution_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|error| {
        tracing::error!(%error, "锁定机构设置失败");
        ApiError::internal()
    })?
    .ok_or_else(ApiError::not_found)?;

    let mut llm_enabled = current.llm_enabled;
    let mut llm_provider = current.llm_provider.clone();
    let mut llm_base_url = current.llm_base_url.clone();
    let mut llm_model = current.llm_model.clone();
    let mut llm_api_key_ciphertext = current.llm_api_key_ciphertext.clone();
    let mut llm_api_key_hint = current.llm_api_key_hint.clone();
    let has_llm_update = req.llm.is_some();
    if let Some(llm) = req.llm {
        if llm.provider != "openai_compatible" {
            return Err(ApiError::bad(
                "llm_provider_invalid",
                "当前仅支持 OpenAI-compatible provider",
            ));
        }
        llm_provider = llm.provider;
        llm_base_url = llm
            .base_url
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty());
        if let Some(base_url) = llm_base_url.as_deref()
            && crate::llm::normalize_base_url_for_validation(base_url).is_none()
        {
            return Err(ApiError::bad(
                "llm_base_url_invalid",
                "LLM Base URL 必须是 HTTP(S) 地址",
            ));
        }
        llm_model = llm
            .model
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty());
        if llm_model
            .as_deref()
            .is_some_and(|value| value.chars().count() > 128)
        {
            return Err(ApiError::bad(
                "llm_model_invalid",
                "LLM 模型名不能超过 128 个字符",
            ));
        }
        llm_enabled = llm.enabled;
        if llm_enabled && (llm_base_url.is_none() || llm_model.is_none()) {
            return Err(ApiError::bad(
                "llm_configuration_incomplete",
                "启用 LLM 前必须填写 Base URL 和模型",
            ));
        }
        if llm.clear_api_key {
            llm_api_key_ciphertext = None;
            llm_api_key_hint = None;
        }
        if let Some(api_key) = llm.api_key.filter(|value| !value.trim().is_empty()) {
            let (ciphertext, hint) =
                crate::llm::seal_api_key(&api_key).map_err(|_| ApiError::internal())?;
            llm_api_key_ciphertext = Some(ciphertext);
            llm_api_key_hint = Some(hint);
        }
    }
    sqlx::query(
        "UPDATE institutions SET review_required=$2,llm_enabled=$3,llm_provider=$4,
         llm_base_url=$5,llm_model=$6,llm_api_key_ciphertext=$7,llm_api_key_hint=$8,
         llm_updated_at=CASE WHEN $9 THEN now() ELSE llm_updated_at END WHERE id=$1",
    )
    .bind(identity.institution_id)
    .bind(req.review_required)
    .bind(llm_enabled)
    .bind(&llm_provider)
    .bind(&llm_base_url)
    .bind(&llm_model)
    .bind(&llm_api_key_ciphertext)
    .bind(&llm_api_key_hint)
    .bind(has_llm_update)
    .execute(&mut *tx)
    .await
    .map_err(|error| {
        tracing::error!(%error, "更新机构设置失败");
        ApiError::internal()
    })?;
    tx.commit().await.map_err(|_| ApiError::internal())?;
    let row = institution_settings_row(&state.pool, identity.institution_id).await?;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::InstitutionSettingsChanged,
        serde_json::json!({
            "review_required": req.review_required,
            "llm_enabled": row.llm_enabled,
            "llm_provider": row.llm_provider,
            "llm_model": row.llm_model,
            "llm_api_key_configured": row.llm_api_key_ciphertext.is_some(),
        }),
    )
    .await;
    Ok(Json(InstitutionSettings {
        review_required: row.review_required,
        llm: llm_public_settings(&row),
    }))
}

async fn workload(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Query(q): Query<WorkloadQuery>,
) -> Result<Json<Vec<pacs_db::WorkloadRow>>, ApiError> {
    Ok(Json(
        pacs_db::workload_report(&state.pool, identity.institution_id, q.date_from, q.date_to)
            .await
            .map_err(ApiError::db)?,
    ))
}

#[derive(Deserialize)]
struct CreateReportRequest {
    study_uid: String,
    covered_series_uids: Vec<String>,
    template_payload: Option<serde_json::Value>,
    is_positive: Option<bool>,
}
#[derive(Deserialize)]
struct ReportsQuery {
    study_uid: String,
}
#[derive(Deserialize)]
struct TemplatesQuery {
    modality: Option<String>,
}

#[derive(Deserialize)]
struct AdminTemplateUpdateRequest {
    name: String,
    body_part: Option<String>,
    structure: serde_json::Value,
    source: Option<serde_json::Value>,
}

fn validate_template_structure(structure: &serde_json::Value) -> Result<(), ApiError> {
    let object = structure
        .as_object()
        .ok_or_else(|| ApiError::bad("template_structure_invalid", "模板结构必须是 JSON 对象"))?;
    if object.get("schema_version").and_then(|v| v.as_i64()) != Some(1) {
        return Err(ApiError::bad(
            "template_structure_invalid",
            "模板 schema_version 必须为 1",
        ));
    }
    let sections = object
        .get("sections")
        .and_then(|v| v.as_array())
        .ok_or_else(|| ApiError::bad("template_structure_invalid", "sections 必须是数组"))?;
    if sections.is_empty() || sections.len() > 3 {
        return Err(ApiError::bad(
            "template_structure_invalid",
            "sections 必须包含 1-3 个章节",
        ));
    }
    let allowed = ["findings", "impression", "recommendation"];
    let mut section_ids = std::collections::HashSet::new();
    let mut field_ids = std::collections::HashSet::new();
    for (section_index, section) in sections.iter().enumerate() {
        let section_obj = section.as_object().ok_or_else(|| {
            ApiError::bad(
                "template_structure_invalid",
                format!("sections[{section_index}] 必须是对象"),
            )
        })?;
        let section_id = section_obj
            .get("id")
            .and_then(|v| v.as_str())
            .ok_or_else(|| ApiError::bad("template_structure_invalid", "章节缺少 id"))?;
        if !allowed.contains(&section_id) || !section_ids.insert(section_id.to_owned()) {
            return Err(ApiError::bad(
                "template_structure_invalid",
                format!("非法或重复章节 id: {section_id}"),
            ));
        }
        let fields = section_obj
            .get("fields")
            .and_then(|v| v.as_array())
            .ok_or_else(|| ApiError::bad("template_structure_invalid", "章节 fields 必须是数组"))?;
        if fields.len() > 64 {
            return Err(ApiError::bad(
                "template_structure_invalid",
                "单章节字段数不能超过 64",
            ));
        }
        for field in fields {
            let field_obj = field
                .as_object()
                .ok_or_else(|| ApiError::bad("template_structure_invalid", "字段必须是对象"))?;
            let id = field_obj
                .get("id")
                .and_then(|v| v.as_str())
                .filter(|v| !v.trim().is_empty())
                .ok_or_else(|| ApiError::bad("template_structure_invalid", "字段缺少 id"))?;
            if !field_ids.insert(id.to_owned()) {
                return Err(ApiError::bad(
                    "template_structure_invalid",
                    format!("字段 id 重复: {id}"),
                ));
            }
            let label = field_obj
                .get("label")
                .and_then(|v| v.as_str())
                .filter(|v| !v.trim().is_empty() && v.len() <= 120)
                .ok_or_else(|| {
                    ApiError::bad(
                        "template_structure_invalid",
                        format!("字段 {id} 的 label 不能为空且不能超过 120 个字符"),
                    )
                })?;
            let _ = label;
            if field_obj
                .get("required")
                .is_some_and(|value| !value.is_boolean())
            {
                return Err(ApiError::bad(
                    "template_structure_invalid",
                    format!("字段 {id} 的 required 必须是布尔值"),
                ));
            }
            let kind = field_obj.get("kind").and_then(|v| v.as_str()).unwrap_or("");
            if !["text", "choice", "number"].contains(&kind) {
                return Err(ApiError::bad(
                    "template_structure_invalid",
                    format!("字段 {id} 的 kind 不支持"),
                ));
            }
            if kind == "choice"
                && field_obj
                    .get("options")
                    .and_then(|v| v.as_array())
                    .map(|options| options.is_empty() || options.len() > 64)
                    .unwrap_or(true)
            {
                return Err(ApiError::bad(
                    "template_structure_invalid",
                    format!("选择字段 {id} 必须有 1-64 个 options"),
                ));
            }
            if kind == "choice" {
                let mut option_ids = std::collections::HashSet::new();
                for option in field_obj["options"].as_array().unwrap() {
                    let option = option.as_object().ok_or_else(|| {
                        ApiError::bad(
                            "template_structure_invalid",
                            format!("选择字段 {id} 的 option 必须是对象"),
                        )
                    })?;
                    let option_id = option
                        .get("id")
                        .and_then(|value| value.as_str())
                        .filter(|value| !value.trim().is_empty())
                        .ok_or_else(|| {
                            ApiError::bad(
                                "template_structure_invalid",
                                format!("选择字段 {id} 的 option 缺少 id"),
                            )
                        })?;
                    let option_label = option
                        .get("label")
                        .and_then(|value| value.as_str())
                        .filter(|value| !value.trim().is_empty() && value.len() <= 160)
                        .ok_or_else(|| {
                            ApiError::bad(
                                "template_structure_invalid",
                                format!("选择字段 {id} 的 option label 无效"),
                            )
                        })?;
                    let _ = option_label;
                    if !option_ids.insert(option_id.to_owned()) {
                        return Err(ApiError::bad(
                            "template_structure_invalid",
                            format!("选择字段 {id} 的 option id 重复: {option_id}"),
                        ));
                    }
                    if option
                        .get("expands")
                        .is_some_and(|value| !value.is_boolean())
                    {
                        return Err(ApiError::bad(
                            "template_structure_invalid",
                            format!("选择字段 {id} 的 option expands 必须是布尔值"),
                        ));
                    }
                }
            }
            if kind == "number" {
                let min = field_obj.get("min").and_then(|value| value.as_f64());
                let max = field_obj.get("max").and_then(|value| value.as_f64());
                if (field_obj.get("min").is_some() && min.is_none())
                    || (field_obj.get("max").is_some() && max.is_none())
                    || min.zip(max).is_some_and(|(min, max)| min > max)
                {
                    return Err(ApiError::bad(
                        "template_structure_invalid",
                        format!("数值字段 {id} 的 min/max 无效"),
                    ));
                }
            }
        }
    }
    Ok(())
}

/// 结构化模板快照大小上限（1 MiB），超限直接 400。
const MAX_TEMPLATE_PAYLOAD_BYTES: usize = 1_048_576;

fn validate_template_payload(payload: &Option<serde_json::Value>) -> Result<(), ApiError> {
    let Some(payload) = payload else {
        return Ok(());
    };
    if serde_json::to_vec(payload)
        .map(|v| v.len())
        .unwrap_or(usize::MAX)
        > MAX_TEMPLATE_PAYLOAD_BYTES
    {
        return Err(ApiError::bad(
            "template_payload_too_large",
            "template_payload 超过 1 MiB 上限",
        ));
    }
    let object = payload.as_object().ok_or_else(|| {
        ApiError::bad(
            "template_payload_invalid",
            "template_payload 必须是 JSON 对象",
        )
    })?;
    let template_id = object
        .get("template_id")
        .and_then(|value| value.as_str())
        .ok_or_else(|| ApiError::bad("template_payload_invalid", "/template_id 缺失"))?;
    Uuid::parse_str(template_id)
        .map_err(|_| ApiError::bad("template_payload_invalid", "/template_id 不是 UUID"))?;
    if object
        .get("template_version")
        .and_then(|value| value.as_i64())
        .unwrap_or(0)
        < 1
    {
        return Err(ApiError::bad(
            "template_payload_invalid",
            "/template_version 必须是正整数",
        ));
    }
    let structure = object
        .get("structure")
        .ok_or_else(|| ApiError::bad("template_payload_invalid", "/structure 缺失"))?;
    validate_template_structure(structure)?;
    let values = object
        .get("values")
        .and_then(|value| value.as_object())
        .ok_or_else(|| ApiError::bad("template_payload_invalid", "/values 必须是对象"))?;
    let mut known = std::collections::HashMap::new();
    for section in structure["sections"].as_array().unwrap() {
        let section_id = section["id"].as_str().unwrap();
        for field in section["fields"].as_array().unwrap() {
            known.insert(
                format!("{section_id}.{}", field["id"].as_str().unwrap()),
                field,
            );
        }
    }
    for key in values.keys() {
        if !known.contains_key(key) {
            return Err(ApiError::bad(
                "template_payload_invalid",
                format!("/values/{key} 不是模板字段"),
            ));
        }
    }
    for (key, field) in known {
        let value = values.get(&key);
        if field.get("required").and_then(|value| value.as_bool()) == Some(true)
            && !value.map(json_value_present).unwrap_or(false)
        {
            return Err(ApiError::bad(
                "template_payload_invalid",
                format!("/values/{key} 为必填字段"),
            ));
        }
        let Some(value) = value else { continue };
        match field["kind"].as_str().unwrap() {
            "text" if !value.is_string() => {
                return Err(ApiError::bad(
                    "template_payload_invalid",
                    format!("/values/{key} 必须是字符串"),
                ));
            }
            "choice" => {
                let choice = value
                    .get("choice")
                    .and_then(|value| value.as_str())
                    .unwrap_or("");
                let valid = field["options"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|option| option["id"] == choice);
                if !valid {
                    return Err(ApiError::bad(
                        "template_payload_invalid",
                        format!("/values/{key}/choice 不是有效选项"),
                    ));
                }
                if value
                    .get("description")
                    .is_some_and(|value| !value.is_string())
                {
                    return Err(ApiError::bad(
                        "template_payload_invalid",
                        format!("/values/{key}/description 必须是字符串"),
                    ));
                }
            }
            "number" => {
                let number = value
                    .get("value")
                    .and_then(|value| value.as_f64())
                    .ok_or_else(|| {
                        ApiError::bad(
                            "template_payload_invalid",
                            format!("/values/{key}/value 必须是数值"),
                        )
                    })?;
                if field
                    .get("min")
                    .and_then(|value| value.as_f64())
                    .is_some_and(|min| number < min)
                    || field
                        .get("max")
                        .and_then(|value| value.as_f64())
                        .is_some_and(|max| number > max)
                {
                    return Err(ApiError::bad(
                        "template_payload_invalid",
                        format!("/values/{key}/value 超出允许范围"),
                    ));
                }
            }
            _ => {}
        }
    }
    if let Some(narrative) = object.get("narrative") {
        let narrative = narrative
            .as_object()
            .ok_or_else(|| ApiError::bad("template_payload_invalid", "/narrative 必须是对象"))?;
        for key in ["findings", "impression"] {
            let text = narrative
                .get(key)
                .and_then(|value| value.as_str())
                .filter(|value| !value.trim().is_empty() && value.chars().count() <= 20_000)
                .ok_or_else(|| {
                    ApiError::bad(
                        "template_payload_invalid",
                        format!("/narrative/{key} 必须是 1-20000 个字符"),
                    )
                })?;
            let _ = text;
        }
        if narrative
            .get("recommendation")
            .is_some_and(|value| !value.is_null() && value.as_str().is_none())
        {
            return Err(ApiError::bad(
                "template_payload_invalid",
                "/narrative/recommendation 必须是字符串或 null",
            ));
        }
        if narrative
            .get("source")
            .and_then(Value::as_str)
            .is_some_and(|source| !matches!(source, "llm" | "manual" | "template"))
        {
            return Err(ApiError::bad(
                "template_payload_invalid",
                "/narrative/source 无效",
            ));
        }
        if narrative
            .get("ai_run_id")
            .and_then(Value::as_str)
            .is_some_and(|value| Uuid::parse_str(value).is_err())
        {
            return Err(ApiError::bad(
                "template_payload_invalid",
                "/narrative/ai_run_id 不是 UUID",
            ));
        }
    }
    Ok(())
}

fn json_value_present(value: &serde_json::Value) -> bool {
    match value {
        serde_json::Value::Null => false,
        serde_json::Value::String(value) => !value.trim().is_empty(),
        serde_json::Value::Object(value) if value.contains_key("choice") => value
            .get("choice")
            .and_then(|choice| choice.as_str())
            .is_some_and(|choice| !choice.is_empty()),
        serde_json::Value::Object(value) if value.contains_key("value") => {
            value.get("value").is_some_and(|number| number.is_number())
        }
        _ => true,
    }
}

async fn report_templates(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Query(q): Query<TemplatesQuery>,
) -> Result<Json<Vec<pacs_db::ReportTemplate>>, ApiError> {
    Ok(Json(
        pacs_db::list_report_templates(&state.pool, identity.institution_id, q.modality.as_deref())
            .await
            .map_err(ApiError::db)?,
    ))
}

async fn admin_report_templates(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Query(q): Query<TemplatesQuery>,
) -> Result<Json<Vec<pacs_db::ReportTemplate>>, ApiError> {
    Ok(Json(
        pacs_db::list_report_templates_admin(
            &state.pool,
            identity.institution_id,
            identity.user_id,
            q.modality.as_deref(),
        )
        .await
        .map_err(ApiError::db)?,
    ))
}

#[derive(Deserialize)]
struct AdminTemplateCreateRequest {
    name: String,
    modality: String,
    body_part: Option<String>,
    structure: serde_json::Value,
    source: Option<serde_json::Value>,
}

async fn create_admin_report_template(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Json(req): Json<AdminTemplateCreateRequest>,
) -> Result<(StatusCode, Json<pacs_db::ReportTemplate>), ApiError> {
    let name = req.name.trim();
    let modality = req.modality.trim().to_uppercase();
    if name.is_empty() || name.chars().count() > 120 {
        return Err(ApiError::bad(
            "template_name_invalid",
            "模板名称不能为空且不能超过 120 个字符",
        ));
    }
    if modality.is_empty() || modality.chars().count() > 16 {
        return Err(ApiError::bad(
            "template_modality_invalid",
            "模态不能为空且不能超过 16 个字符",
        ));
    }
    validate_template_structure(&req.structure)?;
    if serde_json::to_vec(&req.structure)
        .map(|v| v.len())
        .unwrap_or(usize::MAX)
        > MAX_TEMPLATE_PAYLOAD_BYTES
    {
        return Err(ApiError::bad(
            "template_structure_too_large",
            "模板结构超过 1 MiB 上限",
        ));
    }
    let body_part = req
        .body_part
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let source = req.source.unwrap_or_else(|| {
        serde_json::json!({
            "organization": "本机构自定义",
            "derived_from": "管理员工作台新建"
        })
    });
    let template = pacs_db::create_report_template(
        &state.pool,
        pacs_db::CreateReportTemplateParams {
            institution_id: identity.institution_id,
            actor_id: identity.user_id,
            name,
            modality: &modality,
            body_part,
            structure: &req.structure,
            source: &source,
        },
    )
    .await
    .map_err(ApiError::db)?;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::ReportTemplateCreated,
        serde_json::json!({"template_id": template.id, "name": template.name, "modality": template.modality}),
    )
    .await;
    Ok((StatusCode::CREATED, Json(template)))
}

async fn save_admin_report_template(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(template_id): Path<Uuid>,
    Json(req): Json<AdminTemplateUpdateRequest>,
) -> Result<Json<pacs_db::ReportTemplate>, ApiError> {
    if req.name.trim().is_empty() || req.name.len() > 120 {
        return Err(ApiError::bad(
            "template_name_invalid",
            "模板名称不能为空且不能超过 120 个字符",
        ));
    }
    validate_template_structure(&req.structure)?;
    if serde_json::to_vec(&req.structure)
        .map(|v| v.len())
        .unwrap_or(usize::MAX)
        > MAX_TEMPLATE_PAYLOAD_BYTES
    {
        return Err(ApiError::bad(
            "template_structure_too_large",
            "模板结构超过 1 MiB 上限",
        ));
    }
    let source = req.source.unwrap_or_else(|| serde_json::json!({}));
    let template = pacs_db::save_report_template_draft(
        &state.pool,
        pacs_db::SaveReportTemplateDraftParams {
            institution_id: identity.institution_id,
            template_id,
            actor_id: identity.user_id,
            name: req.name.trim(),
            body_part: req.body_part.as_deref(),
            structure: &req.structure,
            source: &source,
        },
    )
    .await
    .map_err(ApiError::db)?;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::ReportTemplateDrafted,
        serde_json::json!({"template_id": template_id}),
    )
    .await;
    Ok(Json(template))
}

async fn publish_admin_report_template(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(template_id): Path<Uuid>,
) -> Result<Json<pacs_db::ReportTemplate>, ApiError> {
    let template = pacs_db::publish_report_template(
        &state.pool,
        identity.institution_id,
        template_id,
        identity.user_id,
    )
    .await
    .map_err(ApiError::db)?;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::ReportTemplatePublished,
        serde_json::json!({"template_id": template_id, "version": template.version}),
    )
    .await;
    Ok(Json(template))
}

async fn archive_admin_report_template(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(template_id): Path<Uuid>,
) -> Result<StatusCode, ApiError> {
    pacs_db::archive_report_template(&state.pool, identity.institution_id, template_id)
        .await
        .map_err(ApiError::db)?;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::ReportTemplateArchived,
        serde_json::json!({"template_id": template_id}),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

async fn admin_report_template_versions(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(template_id): Path<Uuid>,
) -> Result<Json<Vec<pacs_db::ReportTemplateVersion>>, ApiError> {
    Ok(Json(
        pacs_db::list_report_template_versions(&state.pool, identity.institution_id, template_id)
            .await
            .map_err(ApiError::db)?,
    ))
}
async fn list_reports(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Query(q): Query<ReportsQuery>,
) -> Result<Json<Vec<pacs_db::DiagnosticReport>>, ApiError> {
    Ok(Json(
        pacs_db::list_reports(
            &state.pool,
            identity.institution_id,
            identity.user_id,
            identity.role == Role::Admin,
            &q.study_uid,
        )
        .await
        .map_err(ApiError::db)?,
    ))
}

async fn require_report_access(
    state: &WebState,
    identity: &Identity,
    report_id: Uuid,
) -> Result<(), ApiError> {
    if pacs_db::can_access_report(
        &state.pool,
        identity.institution_id,
        identity.user_id,
        identity.role == Role::Admin,
        report_id,
    )
    .await
    .map_err(ApiError::db)?
    {
        Ok(())
    } else {
        Err(ApiError::not_found())
    }
}

async fn require_report_diagnosis(
    state: &WebState,
    identity: &Identity,
    report_id: Uuid,
) -> Result<(), ApiError> {
    if pacs_db::can_diagnose_report(
        &state.pool,
        identity.institution_id,
        identity.user_id,
        identity.role == Role::Admin,
        report_id,
    )
    .await
    .map_err(ApiError::db)?
    {
        Ok(())
    } else {
        Err(ApiError::not_found())
    }
}

async fn create_report(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Json(req): Json<CreateReportRequest>,
) -> Result<(StatusCode, Json<pacs_db::DiagnosticReport>), ApiError> {
    if !matches!(identity.role, Role::Radiologist | Role::Admin) {
        return Err(ApiError::forbidden("radiologist_required"));
    }
    if !pacs_db::can_diagnose_study(
        &state.pool,
        identity.institution_id,
        identity.user_id,
        identity.role == Role::Admin,
        &req.study_uid,
    )
    .await
    .map_err(ApiError::db)?
    {
        return Err(ApiError::not_found());
    }
    validate_template_payload(&req.template_payload)?;
    let report = pacs_db::create_report(
        &state.pool,
        identity.institution_id,
        identity.user_id,
        &req.study_uid,
        &req.covered_series_uids,
        req.template_payload,
        req.is_positive.unwrap_or(false),
    )
    .await
    .map_err(ApiError::db)?;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::ReportDrafted,
        serde_json::json!({"report_id":report.id,"study_uid":req.study_uid}),
    )
    .await;
    Ok((StatusCode::CREATED, Json(report)))
}

#[derive(Deserialize)]
struct AmendmentRequest {
    reason: String,
}
async fn begin_amendment(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(report_id): Path<Uuid>,
    Json(req): Json<AmendmentRequest>,
) -> Result<Json<pacs_db::DiagnosticReport>, ApiError> {
    if !matches!(identity.role, Role::Radiologist | Role::Admin) {
        return Err(ApiError::forbidden("radiologist_required"));
    }
    require_report_access(&state, &identity, report_id).await?;
    require_report_diagnosis(&state, &identity, report_id).await?;
    let report = pacs_db::begin_report_amendment(
        &state.pool,
        identity.institution_id,
        report_id,
        identity.user_id,
        &req.reason,
    )
    .await
    .map_err(ApiError::db)?;
    audit(
        &state,
        &identity,
        pacs_auth::audit::Action::ReportAmendmentStarted,
        serde_json::json!({"report_id":report_id,"reason":req.reason}),
    )
    .await;
    Ok(Json(report))
}

async fn report_versions(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(report_id): Path<Uuid>,
) -> Result<Json<Vec<pacs_db::ReportVersion>>, ApiError> {
    require_report_access(&state, &identity, report_id).await?;
    // Visibility is established by the report list/resource relationship; administrators can
    // always inspect institution history, while non-admin callers need at least report access.
    let versions = pacs_db::list_report_versions(
        &state.pool,
        identity.institution_id,
        report_id,
        identity.user_id,
        identity.role == Role::Admin,
    )
    .await
    .map_err(ApiError::db)?;
    Ok(Json(versions))
}

#[derive(Deserialize)]
struct DraftRequest {
    revision: i32,
    findings: String,
    impression: String,
    recommendation: Option<String>,
    template_payload: Option<serde_json::Value>,
    is_positive: Option<bool>,
    clear_template_payload: Option<bool>,
}

#[derive(Deserialize)]
struct AiDraftRequest {
    revision: i32,
    idempotency_key: String,
}

#[derive(Serialize)]
struct AiDraftResponse {
    run_id: Uuid,
    provider: String,
    model_version: String,
    prompt_version: String,
    findings: String,
    impression: String,
    recommendation: Option<String>,
}

async fn generate_ai_draft(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(report_id): Path<Uuid>,
    Json(req): Json<AiDraftRequest>,
) -> Result<Json<AiDraftResponse>, ApiError> {
    if !matches!(identity.role, Role::Radiologist | Role::Admin) {
        return Err(ApiError::forbidden("radiologist_required"));
    }
    require_report_access(&state, &identity, report_id).await?;
    require_report_diagnosis(&state, &identity, report_id).await?;
    let llm = institution_llm_config(&state.pool, identity.institution_id).await?;
    if !llm.enabled() {
        return Err(ApiError::service_unavailable(
            "llm_not_configured",
            "LLM 尚未启用，请管理员在机构设置中完成配置",
        ));
    }
    let hashes = {
        // prepare_report_ai_run 会从服务端锁定并读取 payload，客户端不能伪造输入。
        let reports = report_for_ai(&state, &identity, report_id).await?;
        crate::llm::LlmConfig::input_hashes(
            reports
                .template_payload
                .as_ref()
                .ok_or_else(|| ApiError::bad("template_required", "AI 起草要求先选择结构化模板"))?,
        )
        .map_err(|_| ApiError::llm("llm_invalid_input"))?
    };
    let (context, run) = pacs_db::prepare_report_ai_run(
        &state.pool,
        pacs_db::PrepareReportAiRunParams {
            institution_id: identity.institution_id,
            report_id,
            author_id: identity.user_id,
            revision: req.revision,
            idempotency_key: &req.idempotency_key,
            provider: llm.provider(),
            model_version: llm.model(),
            prompt_version: crate::llm::PROMPT_VERSION,
            input_schema_hash: &hashes.0,
            input_content_hash: &hashes.1,
        },
    )
    .await
    .map_err(ApiError::db)?;
    if run.status == "succeeded" {
        let output = run.output_payload.ok_or_else(ApiError::internal)?;
        let generated: crate::llm::GeneratedReport =
            serde_json::from_value(output).map_err(|_| ApiError::internal())?;
        return Ok(Json(AiDraftResponse {
            run_id: run.id,
            provider: run.provider,
            model_version: run.model_version,
            prompt_version: run.prompt_version,
            findings: generated.findings,
            impression: generated.impression,
            recommendation: generated.recommendation,
        }));
    }

    let started = std::time::Instant::now();
    match llm.generate(&context.template_payload).await {
        Ok(generated) => {
            let output = serde_json::to_value(&generated).map_err(|_| ApiError::internal())?;
            let output_hash = sha256_value(&output);
            pacs_db::complete_report_ai_run(
                &state.pool,
                pacs_db::CompleteReportAiRunParams {
                    institution_id: identity.institution_id,
                    run_id: run.id,
                    output_payload: Some(&output),
                    output_content_hash: Some(&output_hash),
                    status: "succeeded",
                    error_code: None,
                    latency_ms: started.elapsed().as_millis().min(i32::MAX as u128) as i32,
                },
            )
            .await
            .map_err(ApiError::db)?;
            audit(
                &state,
                &identity,
                pacs_auth::audit::Action::ReportAiGenerated,
                serde_json::json!({
                    "report_id": report_id,
                    "run_id": run.id,
                    "template_version": context.template_version,
                    "provider": llm.provider(),
                    "model": llm.model(),
                }),
            )
            .await;
            Ok(Json(AiDraftResponse {
                run_id: run.id,
                provider: run.provider,
                model_version: run.model_version,
                prompt_version: run.prompt_version,
                findings: generated.findings,
                impression: generated.impression,
                recommendation: generated.recommendation,
            }))
        }
        Err(error) => {
            let error_code = match error {
                crate::llm::LlmError::NotConfigured => "llm_not_configured",
                crate::llm::LlmError::Upstream | crate::llm::LlmError::UpstreamStatus(_) => {
                    "llm_upstream_error"
                }
                crate::llm::LlmError::InvalidResponse => "llm_invalid_response",
                crate::llm::LlmError::InvalidInput => "llm_invalid_input",
                crate::llm::LlmError::Configuration => "llm_configuration_error",
                crate::llm::LlmError::PhiSuspected => "llm_phi_suspected",
            };
            let _ = pacs_db::complete_report_ai_run(
                &state.pool,
                pacs_db::CompleteReportAiRunParams {
                    institution_id: identity.institution_id,
                    run_id: run.id,
                    output_payload: None,
                    output_content_hash: None,
                    status: "failed",
                    error_code: Some(error_code),
                    latency_ms: started.elapsed().as_millis().min(i32::MAX as u128) as i32,
                },
            )
            .await;
            Err(ApiError::llm(error_code))
        }
    }
}

async fn apply_ai_draft(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path((report_id, run_id)): Path<(Uuid, Uuid)>,
) -> Result<StatusCode, ApiError> {
    if !matches!(identity.role, Role::Radiologist | Role::Admin) {
        return Err(ApiError::forbidden("radiologist_required"));
    }
    require_report_access(&state, &identity, report_id).await?;
    pacs_db::mark_report_ai_applied(
        &state.pool,
        identity.institution_id,
        report_id,
        run_id,
        identity.user_id,
    )
    .await
    .map_err(ApiError::db)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Clone, sqlx::FromRow)]
struct ReportAiPayload {
    template_payload: Option<serde_json::Value>,
}

async fn report_for_ai(
    state: &WebState,
    identity: &Identity,
    report_id: Uuid,
) -> Result<ReportAiPayload, ApiError> {
    sqlx::query_as(
        "SELECT template_payload FROM diagnostic_reports WHERE id=$1 AND institution_id=$2 AND author_fk=$3",
    )
    .bind(report_id)
    .bind(identity.institution_id)
    .bind(identity.user_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(|_| ApiError::internal())?
    .ok_or_else(ApiError::not_found)
}

fn sha256_value(value: &serde_json::Value) -> String {
    use sha2::{Digest, Sha256};
    let mut digest = Sha256::new();
    digest.update(serde_json::to_vec(value).unwrap_or_default());
    format!("{:x}", digest.finalize())
}

async fn update_draft(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(report_id): Path<Uuid>,
    Json(req): Json<DraftRequest>,
) -> Result<Json<pacs_db::DiagnosticReport>, ApiError> {
    if !matches!(identity.role, Role::Radiologist | Role::Admin) {
        return Err(ApiError::forbidden("radiologist_required"));
    }
    require_report_access(&state, &identity, report_id).await?;
    validate_template_payload(&req.template_payload)?;
    Ok(Json(
        pacs_db::update_report_draft(
            &state.pool,
            identity.institution_id,
            report_id,
            identity.user_id,
            req.revision,
            &req.findings,
            &req.impression,
            req.recommendation.as_deref(),
            req.template_payload,
            req.is_positive.unwrap_or(false),
            req.clear_template_payload.unwrap_or(false),
        )
        .await
        .map_err(ApiError::db)?,
    ))
}

async fn sign_report(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(report_id): Path<Uuid>,
    Json(req): Json<RevisionRequest>,
) -> Result<StatusCode, ApiError> {
    if !matches!(identity.role, Role::Radiologist | Role::Admin) {
        return Err(ApiError::forbidden("radiologist_required"));
    }
    require_report_access(&state, &identity, report_id).await?;
    require_report_diagnosis(&state, &identity, report_id).await?;
    // 旧客户端仍可能调用该端点；数据层会明确拒绝作者直签，避免绕过审核流程。
    pacs_db::sign_report(
        &state.pool,
        identity.institution_id,
        report_id,
        identity.user_id,
        req.revision,
    )
    .await
    .map_err(ApiError::db)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn submit_report(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(report_id): Path<Uuid>,
    Json(req): Json<RevisionRequest>,
) -> Result<StatusCode, ApiError> {
    if !matches!(identity.role, Role::Radiologist | Role::Admin) {
        return Err(ApiError::forbidden("radiologist_required"));
    }
    require_report_access(&state, &identity, report_id).await?;
    require_report_diagnosis(&state, &identity, report_id).await?;
    pacs_db::submit_report(
        &state.pool,
        identity.institution_id,
        report_id,
        identity.user_id,
        req.revision,
    )
    .await
    .map_err(ApiError::db)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn require_review_permission(state: &WebState, identity: &Identity) -> Result<(), ApiError> {
    if identity.role == Role::Admin
        || (identity.role == Role::Radiologist
            && (identity.role.can(Permission::ReviewReport)
                || pacs_auth::repository::has_permission_grant(
                    &state.pool,
                    identity.user_id,
                    Permission::ReviewReport,
                )
                .await
                .map_err(ApiError::auth_repo)?))
    {
        Ok(())
    } else {
        Err(ApiError::forbidden("review_report_required"))
    }
}

async fn require_abnormal_study_permission(
    state: &WebState,
    identity: &Identity,
) -> Result<(), ApiError> {
    if identity.role.can(Permission::ViewAbnormalStudies)
        || pacs_auth::repository::has_permission_grant(
            &state.pool,
            identity.user_id,
            Permission::ViewAbnormalStudies,
        )
        .await
        .map_err(ApiError::auth_repo)?
    {
        Ok(())
    } else {
        Err(ApiError::forbidden("view_abnormal_studies_required"))
    }
}

#[derive(Deserialize)]
struct StudyQcQueueQuery {
    status: Option<String>,
    limit: Option<u32>,
    offset: Option<u64>,
}

async fn study_qc_queue(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Query(query): Query<StudyQcQueueQuery>,
) -> Result<Json<Vec<pacs_db::StudyQcQueueRow>>, ApiError> {
    require_abnormal_study_permission(&state, &identity).await?;
    let limit = query.limit.unwrap_or(50);
    if limit == 0 || limit > 100 {
        return Err(ApiError::bad("invalid_limit", "limit 必须在 1..=100 之间"));
    }
    let offset = i64::try_from(query.offset.unwrap_or(0))
        .map_err(|_| ApiError::bad("invalid_offset", "offset 超出范围"))?;
    Ok(Json(
        pacs_db::list_study_qc_queue(
            &state.pool,
            identity.institution_id,
            query.status.as_deref(),
            i64::from(limit),
            offset,
        )
        .await
        .map_err(ApiError::db)?,
    ))
}

async fn study_qc(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(study_uid): Path<String>,
) -> Result<Json<pacs_db::StudyQcQueueRow>, ApiError> {
    require_abnormal_study_permission(&state, &identity).await?;
    pacs_core::Uid::parse(&study_uid)
        .map_err(|_| ApiError::bad("invalid_uid", "Study UID 无效"))?;
    Ok(Json(
        pacs_db::get_study_qc(&state.pool, identity.institution_id, &study_uid)
            .await
            .map_err(ApiError::db)?,
    ))
}

#[derive(Deserialize)]
struct UpdateStudyQcRequest {
    revision: i32,
    status: String,
    error_type: Option<String>,
    comment: Option<String>,
}

async fn update_study_qc(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(study_uid): Path<String>,
    Json(req): Json<UpdateStudyQcRequest>,
) -> Result<Json<pacs_db::StudyQcQueueRow>, ApiError> {
    if !matches!(identity.role, Role::Admin | Role::Technician) {
        return Err(ApiError::forbidden("technician_required"));
    }
    pacs_core::Uid::parse(&study_uid)
        .map_err(|_| ApiError::bad("invalid_uid", "Study UID 无效"))?;
    Ok(Json(
        pacs_db::set_study_qc(
            &state.pool,
            identity.institution_id,
            &study_uid,
            identity.user_id,
            req.revision,
            &req.status,
            req.error_type.as_deref(),
            req.comment.as_deref(),
        )
        .await
        .map_err(ApiError::db)?,
    ))
}

async fn study_qc_events(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(study_uid): Path<String>,
) -> Result<Json<Vec<pacs_db::StudyQcEvent>>, ApiError> {
    require_abnormal_study_permission(&state, &identity).await?;
    pacs_core::Uid::parse(&study_uid)
        .map_err(|_| ApiError::bad("invalid_uid", "Study UID 无效"))?;
    Ok(Json(
        pacs_db::list_study_qc_events(&state.pool, identity.institution_id, &study_uid)
            .await
            .map_err(ApiError::db)?,
    ))
}

async fn review_start(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(report_id): Path<Uuid>,
    Json(req): Json<RevisionRequest>,
) -> Result<StatusCode, ApiError> {
    require_review_permission(&state, &identity).await?;
    require_report_access(&state, &identity, report_id).await?;
    require_report_diagnosis(&state, &identity, report_id).await?;
    pacs_db::start_report_review(
        &state.pool,
        identity.institution_id,
        report_id,
        identity.user_id,
        req.revision,
    )
    .await
    .map_err(ApiError::db)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct ReviewContentRequest {
    findings: String,
    impression: String,
    #[serde(alias = "suggestion")]
    recommendation: Option<String>,
}

#[derive(Deserialize)]
struct ApproveReportRequest {
    revision: i32,
    #[serde(default)]
    modified: bool,
    content: Option<ReviewContentRequest>,
    review_comment: Option<String>,
}

async fn approve_report(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(report_id): Path<Uuid>,
    Json(req): Json<ApproveReportRequest>,
) -> Result<StatusCode, ApiError> {
    require_review_permission(&state, &identity).await?;
    require_report_access(&state, &identity, report_id).await?;
    require_report_diagnosis(&state, &identity, report_id).await?;
    if req.modified && req.content.is_none() {
        return Err(ApiError::bad(
            "modified_content_required",
            "修改后签发必须提供报告内容",
        ));
    }
    let content = req.content.as_ref();
    pacs_db::approve_report(
        &state.pool,
        identity.institution_id,
        report_id,
        identity.user_id,
        req.revision,
        req.modified,
        content.map(|value| value.findings.as_str()),
        content.map(|value| value.impression.as_str()),
        content.and_then(|value| value.recommendation.as_deref()),
        req.review_comment.as_deref(),
    )
    .await
    .map_err(ApiError::db)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct ReturnReportRequest {
    revision: i32,
    reason: String,
}

async fn return_report(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(report_id): Path<Uuid>,
    Json(req): Json<ReturnReportRequest>,
) -> Result<StatusCode, ApiError> {
    require_review_permission(&state, &identity).await?;
    pacs_db::return_report(
        &state.pool,
        identity.institution_id,
        report_id,
        identity.user_id,
        req.revision,
        &req.reason,
    )
    .await
    .map_err(ApiError::db)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn report_review_events(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Path(report_id): Path<Uuid>,
) -> Result<Json<Vec<pacs_db::ReportReviewEvent>>, ApiError> {
    require_report_access(&state, &identity, report_id).await?;
    Ok(Json(
        pacs_db::list_report_review_events(
            &state.pool,
            identity.institution_id,
            report_id,
            identity.user_id,
            identity.role == Role::Admin,
        )
        .await
        .map_err(ApiError::db)?,
    ))
}

async fn audit(
    state: &WebState,
    identity: &Identity,
    action: pacs_auth::audit::Action,
    detail: serde_json::Value,
) {
    pacs_auth::audit::record(
        &state.pool,
        action,
        pacs_auth::audit::Outcome::Success,
        pacs_auth::audit::Entry::for_user(identity.user_id, &identity.username, identity.role)
            .with_institution(identity.institution_id)
            .with_detail(detail),
    )
    .await;
}

#[derive(Debug)]
struct ApiError {
    status: StatusCode,
    code: &'static str,
    message: String,
}
impl ApiError {
    fn bad(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            code,
            message: message.into(),
        }
    }
    fn forbidden(code: &'static str) -> Self {
        Self {
            status: StatusCode::FORBIDDEN,
            code,
            message: "权限不足".to_owned(),
        }
    }
    fn service_unavailable(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::SERVICE_UNAVAILABLE,
            code,
            message: message.into(),
        }
    }
    fn llm(code: &'static str) -> Self {
        let message = match code {
            "llm_not_configured" => "LLM 尚未配置或启用",
            "llm_invalid_response" => "LLM 返回内容无法解析，请重试或改为人工书写",
            "llm_upstream_error" => "LLM 服务暂时不可用，请稍后重试",
            "llm_invalid_input" => "结构化报告内容无效，请重新载入模板",
            "llm_configuration_error" => "LLM 配置无效，请联系管理员",
            _ => "LLM 起草失败，请改为人工书写",
        };
        Self::service_unavailable(code, message)
    }
    fn not_found() -> Self {
        Self {
            status: StatusCode::NOT_FOUND,
            code: "resource_not_found",
            message: "资源不存在".to_owned(),
        }
    }
    fn internal() -> Self {
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "internal_error",
            message: "内部错误".to_owned(),
        }
    }
    fn auth_repo(error: pacs_auth::repository::RepoError) -> Self {
        match error {
            pacs_auth::repository::RepoError::UsernameTaken { .. } => Self {
                status: StatusCode::CONFLICT,
                code: "username_taken",
                message: error.to_string(),
            },
            _ => {
                tracing::error!(%error, "账号 API 数据库错误");
                Self::internal()
            }
        }
    }
    fn db(error: pacs_db::DbError) -> Self {
        match error {
            pacs_db::DbError::NotFound => Self::not_found(),
            pacs_db::DbError::Conflict(message) => Self {
                status: StatusCode::CONFLICT,
                code: "state_conflict",
                message,
            },
            pacs_db::DbError::Invalid(message) => Self {
                status: StatusCode::UNPROCESSABLE_ENTITY,
                code: "validation_failed",
                message,
            },
            other => {
                tracing::error!(%other, "临床 API 数据库错误");
                Self::internal()
            }
        }
    }
}
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (
            self.status,
            Json(serde_json::json!({"error":{"code":self.code,"message":self.message}})),
        )
            .into_response()
    }
}
