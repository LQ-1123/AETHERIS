//! 审计补链集成测试（Phase 0）：
//! - 审计查询 API：权限拒绝 / 正常查询 + 筛选分页 / 查看动作本身入审计
//! - 病人列表搜索（/patients）触发 QueryImages 审计写入
//!
//! 沿用 admin_console.rs 的可跳过模式：未设置 PACS_TEST_DATABASE_URL 时跳过。

use std::sync::{Arc, OnceLock};
use tokio::sync::Mutex;

use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode, header};
use chrono::Utc;
use pacs_auth::{AccessTokenCodec, AuthService, Role};
use serde_json::{Value, json};
use sqlx::migrate::MigrateDatabase;
use sqlx::{PgPool, Postgres};
use tower::ServiceExt;
use uuid::Uuid;

static DB_SETUP: OnceLock<Mutex<()>> = OnceLock::new();

async fn pool() -> Option<PgPool> {
    dotenvy::dotenv().ok();
    let Ok(url) = std::env::var("PACS_TEST_DATABASE_URL") else {
        assert!(
            std::env::var_os("CI").is_none(),
            "CI 必须设置 PACS_TEST_DATABASE_URL"
        );
        eprintln!("\n>>> 跳过审计补链测试: 未设置 PACS_TEST_DATABASE_URL\n");
        return None;
    };
    let slot = DB_SETUP.get_or_init(|| Mutex::new(()));
    let _guard = slot.lock().await;
    if !Postgres::database_exists(&url).await.unwrap_or(false) {
        Postgres::create_database(&url)
            .await
            .expect("应能创建测试库");
    }
    let setup_pool = pacs_db::connect(&url).await.expect("应能连接测试库");
    pacs_db::migrate(&setup_pool).await.expect("迁移应能应用");
    drop(setup_pool);
    drop(_guard);
    pacs_db::connect(&url).await.ok()
}

async fn response_json(response: axum::response::Response) -> Value {
    serde_json::from_slice(&to_bytes(response.into_body(), 1024 * 1024).await.unwrap()).unwrap()
}

async fn token_for(
    pool: &PgPool,
    secret: &[u8],
    prefix: &str,
    role: Role,
) -> (String, i64, String) {
    let suffix = Uuid::new_v4();
    let username = format!("{prefix}-{suffix}");
    let user_id: i64 = sqlx::query_scalar(
        "INSERT INTO users (institution_id, username, password_hash, role)
         VALUES (1, $1, 'unused', $2) RETURNING id",
    )
    .bind(&username)
    .bind(role.as_str())
    .fetch_one(pool)
    .await
    .unwrap();
    let codec = AccessTokenCodec::new(secret).unwrap();
    let token = codec
        .issue(user_id, 1, &username, role, Utc::now())
        .unwrap();
    (token, user_id, username)
}

/// 直接写一条审计记录（模拟真实业务写入，如登录/查询）。
async fn seed_audit(pool: &PgPool, user_id: i64, username: &str, action: &str, detail: Value) {
    sqlx::query(
        r#"INSERT INTO audit_log
             (institution_id, user_fk, username, action, outcome, patient_id, study_instance_uid, detail)
           VALUES (1, $1, $2, $3, 'success', 'P-0001', '1.2.840.114089.1.2', $4)"#,
    )
    .bind(user_id)
    .bind(username)
    .bind(action)
    .bind(detail)
    .execute(pool)
    .await
    .unwrap();
}

/// 无 ViewAuditLog 权限（radiologist）访问审计查询 API 必须被拒。
#[tokio::test]
async fn audit_log_requires_view_audit_log_permission() {
    let Some(pool) = pool().await else { return };
    let secret = b"audit-api-test-secret-at-least-32-char";
    let (token, _, _) = token_for(&pool, secret, "audit-rad", Role::Radiologist).await;
    let auth = Arc::new(AuthService::new(pool.clone(), secret).unwrap());
    let app = pacs_web::clinical_routes(pacs_web::WebState::new(pool.clone()), auth);

    let response = app
        .oneshot(
            Request::get("/admin/audit")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
}

/// admin 正常查询：列表返回、筛选生效、分页 total 正确。
#[tokio::test]
async fn audit_log_lists_and_filters_for_admin() {
    let Some(pool) = pool().await else { return };
    let secret = b"audit-api-test-secret-at-least-32-char";
    let (token, admin_id, admin_name) = token_for(&pool, secret, "audit-admin", Role::Admin).await;
    seed_audit(
        &pool,
        admin_id,
        &admin_name,
        "query_images",
        json!({"match": "PatientName=ZHANG*", "result_count": 3, "wildcard": true}),
    )
    .await;
    seed_audit(
        &pool,
        admin_id,
        &admin_name,
        "retrieve_images",
        json!({"count": 1}),
    )
    .await;
    let auth = Arc::new(AuthService::new(pool.clone(), secret).unwrap());
    let app = pacs_web::clinical_routes(pacs_web::WebState::new(pool.clone()), auth);
    let bearer = format!("Bearer {token}");

    // 全部
    let response = app
        .clone()
        .oneshot(
            Request::get("/admin/audit?action=query_images")
                .header(header::AUTHORIZATION, &bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_json(response).await;
    assert!(body["total"].as_i64().unwrap() >= 1, "{body}");
    let items = body["items"].as_array().unwrap();
    assert!(
        items.iter().all(|item| item["action"] == "query_images"),
        "action 筛选应只返回 query_images:{body}"
    );
    assert!(
        items.iter().any(|item| item["detail"]["wildcard"] == true),
        "detail 应带通配标记:{body}"
    );

    // study 筛选 + 分页
    let response = app
        .clone()
        .oneshot(
            Request::get("/admin/audit?study=1.2.840.114089&limit=1&offset=0")
                .header(header::AUTHORIZATION, &bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_json(response).await;
    assert_eq!(body["items"].as_array().unwrap().len(), 1);
    assert!(body["total"].as_i64().unwrap() >= 2, "{body}");
    assert_eq!(body["limit"], 1);
    assert_eq!(body["offset"], 0);

    // 无效时间参数 → 400
    let response = app
        .oneshot(
            Request::get("/admin/audit?from=not-a-date")
                .header(header::AUTHORIZATION, &bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
}

/// 查看审计日志这个动作本身要入审计（审计的可追溯性不能有死角）。
#[tokio::test]
async fn viewing_audit_log_is_itself_audited() {
    let Some(pool) = pool().await else { return };
    let secret = b"audit-api-test-secret-at-least-32-char";
    let (token, admin_id, _) = token_for(&pool, secret, "audit-viewer", Role::Admin).await;
    let auth = Arc::new(AuthService::new(pool.clone(), secret).unwrap());
    let app = pacs_web::clinical_routes(pacs_web::WebState::new(pool.clone()), auth);

    let response = app
        .oneshot(
            Request::get("/admin/audit?action=login")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);

    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM audit_log WHERE user_fk=$1 AND action='view_audit_log'",
    )
    .bind(admin_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(count >= 1, "查看审计本身应写入 view_audit_log 审计记录");
}

/// 病人列表搜索（Viewer 工作列表）应触发 QueryImages 审计写入。
#[tokio::test]
async fn patients_search_writes_query_images_audit() {
    let Some(pool) = pool().await else { return };
    let secret = b"audit-api-test-secret-at-least-32-char";
    let (token, admin_id, _) = token_for(&pool, secret, "audit-pat", Role::Admin).await;
    let auth = Arc::new(AuthService::new(pool.clone(), secret).unwrap());
    let app = pacs_web::worklist_routes(pacs_web::WebState::new(pool.clone()), auth);

    let response = app
        .oneshot(
            Request::get("/patients?query=ZHANG&limit=10")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(response.status() == StatusCode::OK || response.status() == StatusCode::BAD_REQUEST);

    let rows: Vec<(String, Option<Value>)> = sqlx::query_as(
        "SELECT action, detail FROM audit_log
         WHERE user_fk=$1 AND action='query_images' ORDER BY id DESC LIMIT 1",
    )
    .bind(admin_id)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(rows.len(), 1, "病人搜索应写入 query_images 审计");
    let (action, detail) = &rows[0];
    assert_eq!(action, "query_images");
    assert_eq!(detail.as_ref().unwrap()["match"], "ZHANG");
    assert!(
        detail.as_ref().unwrap()["result_count"].is_number(),
        "detail 应含结果条数"
    );
}
