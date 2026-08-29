use crate::WebState;
use axum::{
    Json, Router,
    extract::{Extension, State},
    http::StatusCode,
    routing::get,
};
use pacs_auth::{AuthService, Identity, Permission};
use serde::Deserialize;
use std::sync::Arc;

pub fn routes(state: WebState, auth: Arc<AuthService>) -> Router {
    Router::new()
        .route(
            "/v1/preferences/hotkeys",
            get(get_preferences).patch(update_preferences),
        )
        .with_state(state)
        .layer(axum::middleware::from_fn(move |request, next| {
            let auth = Arc::clone(&auth);
            async move { pacs_auth::require(auth, Permission::ViewImages, request, next).await }
        }))
}

#[derive(Deserialize)]
struct UpdateRequest {
    platform: String,
    schema_version: i32,
    overrides: serde_json::Value,
    expected_revision: Option<i32>,
}

async fn get_preferences(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
) -> Result<Json<Vec<pacs_db::UserHotkeyPreferences>>, HotkeyError> {
    let mut result = Vec::new();
    for platform in ["windows", "macos"] {
        if let Some(item) = pacs_db::get_user_hotkeys(&state.pool, identity.user_id, platform)
            .await
            .map_err(HotkeyError::db)?
        {
            result.push(item);
        }
    }
    Ok(Json(result))
}

async fn update_preferences(
    State(state): State<WebState>,
    Extension(identity): Extension<Identity>,
    Json(request): Json<UpdateRequest>,
) -> Result<(StatusCode, Json<pacs_db::UserHotkeyPreferences>), HotkeyError> {
    if !matches!(request.platform.as_str(), "windows" | "macos")
        || request.schema_version <= 0
        || !request.overrides.is_object()
        || request.overrides.to_string().len() > 128 * 1024
    {
        return Err(HotkeyError::BadRequest("快捷键偏好格式无效".into()));
    }
    let Some(overrides) = request.overrides.as_object() else {
        return Err(HotkeyError::BadRequest("快捷键覆盖项必须是对象".into()));
    };
    let mut seen = std::collections::HashMap::<String, &str>::new();
    for (action, value) in overrides {
        if action.is_empty() || action.len() > 96 {
            return Err(HotkeyError::BadRequest("快捷键 action ID 无效".into()));
        }
        if let Some(value) = value.as_str() {
            if value.len() > 64 || value.split('+').any(|part| part.trim().is_empty()) {
                return Err(HotkeyError::BadRequest("快捷键格式无效".into()));
            }
            let canonical = value.to_ascii_lowercase().replace("cmd", "meta");
            if let Some(previous) = seen.insert(canonical, action) {
                return Err(HotkeyError::BadRequest(format!("快捷键与 {previous} 冲突")));
            }
        } else if !value.is_null() {
            return Err(HotkeyError::BadRequest(
                "快捷键值必须为字符串或 null".into(),
            ));
        }
    }
    let item = pacs_db::upsert_user_hotkeys(
        &state.pool,
        identity.user_id,
        &request.platform,
        request.schema_version,
        &request.overrides,
        request.expected_revision,
    )
    .await
    .map_err(HotkeyError::db)?;
    pacs_auth::audit::record(
        &state.pool,
        pacs_auth::audit::Action::HotkeyPreferencesChanged,
        pacs_auth::audit::Outcome::Success,
        pacs_auth::audit::Entry::for_user(identity.user_id, &identity.username, identity.role)
            .with_detail(
                serde_json::json!({"platform": request.platform, "revision": item.revision}),
            ),
    )
    .await;
    Ok((StatusCode::OK, Json(item)))
}

#[derive(Debug, thiserror::Error)]
enum HotkeyError {
    #[error("{0}")]
    BadRequest(String),
    #[error("冲突: {0}")]
    Conflict(String),
    #[error("内部错误")]
    Internal,
}
impl HotkeyError {
    fn db(error: pacs_db::DbError) -> Self {
        match error {
            pacs_db::DbError::Conflict(message) => Self::Conflict(message),
            pacs_db::DbError::Invalid(message) => Self::BadRequest(message),
            other => {
                tracing::error!(%other, "快捷键偏好操作失败");
                Self::Internal
            }
        }
    }
}
impl axum::response::IntoResponse for HotkeyError {
    fn into_response(self) -> axum::response::Response {
        let status = match self {
            Self::BadRequest(_) => StatusCode::BAD_REQUEST,
            Self::Conflict(_) => StatusCode::CONFLICT,
            Self::Internal => StatusCode::INTERNAL_SERVER_ERROR,
        };
        (status, Json(serde_json::json!({"error": self.to_string()}))).into_response()
    }
}
