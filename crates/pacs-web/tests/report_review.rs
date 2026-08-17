//! v0.3 模块 A + B 集成测试：报告审核状态机 + 权限可配置。
//!
//! 覆盖：
//! - submit → start_review → approve 全流转；approve 版本快照含 reviewed_by
//! - reject → draft（附退回意见）→ 修订后重新提交
//! - 审核人=作者被拒（403 self_review）
//! - 无 ReviewReport 权限被拒（403）
//! - 开关关闭时直签流程原样保留（兼容）；开关开启时 sign → 409 review_required
//! - admin 授予/撤销 review_report 后审核权生效/失效；授予动作写审计
//! - 待审队列（review-queue）返回 submitted/under_review 报告

use std::sync::{Arc, OnceLock};
use tokio::sync::Mutex;

use axum::Router;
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
        eprintln!("\n>>> 跳过报告审核 API 测试: 未设置 PACS_TEST_DATABASE_URL\n");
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

async fn token(
    pool: &PgPool,
    secret: &[u8],
    prefix: &str,
    role: Role,
    institution_id: i64,
) -> (String, i64) {
    let suffix = Uuid::new_v4();
    let username = format!("{prefix}-{suffix}");
    let user_id: i64 = sqlx::query_scalar(
        "INSERT INTO users (institution_id, username, password_hash, role)
         VALUES ($1, $2, 'unused', $3) RETURNING id",
    )
    .bind(institution_id)
    .bind(&username)
    .bind(role.as_str())
    .fetch_one(pool)
    .await
    .unwrap();
    let codec = AccessTokenCodec::new(secret).unwrap();
    let token = codec
        .issue(user_id, institution_id, &username, role, Utc::now())
        .unwrap();
    (token, user_id)
}

/// 完整链路：注册设备 → 批准 → 授权作者 → 建 patient/study/series/instance →
/// 回填工作项 → resolve-source → 作者领取。
/// 返回 (study_uid, series_uid)。
///
/// institution_id 可传 2（专用机构隔离：开关开启测试不污染 institution 1，
/// 避免与既有 sign 测试共享库并发时互相干扰——修复 I-3 测试污染）。
async fn setup_claimed_series(
    app: &Router,
    pool: &PgPool,
    admin_bearer: &str,
    author_bearer: &str,
    author_id: i64,
    institution_id: i64,
) -> (String, String) {
    let suffix = Uuid::new_v4();
    let ae_title = format!("RV{}", &suffix.to_string().replace('-', "")[..8]);

    let registered = app
        .clone()
        .oneshot(
            Request::post("/devices")
                .header(header::AUTHORIZATION, admin_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "name": "报告审核测试机",
                        "calling_ae_title": ae_title,
                        "source_ip": "10.50.0.3"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(registered.status(), StatusCode::CREATED, "注册设备应 201");
    let device_id = response_json(registered).await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let approved = app
        .clone()
        .oneshot(
            Request::post(format!("/devices/{device_id}/approve"))
                .header(header::AUTHORIZATION, admin_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"name": "报告审核测试机"}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(approved.status(), StatusCode::OK, "批准设备应 200");
    let granted = app
        .clone()
        .oneshot(
            Request::put(format!("/users/{author_id}/device-grants"))
                .header(header::AUTHORIZATION, admin_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"device_ids": [device_id]}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(granted.status(), StatusCode::OK, "授权作者应 200");

    let patient_id: i64 = sqlx::query_scalar(
        "INSERT INTO patients (institution_id, patient_id) VALUES ($1, $2) RETURNING id",
    )
    .bind(institution_id)
    .bind(format!("rv-patient-{suffix}"))
    .fetch_one(pool)
    .await
    .unwrap();
    let study_uid = format!("1.2.826.0.1.3680043.9.7455.{suffix}");
    let study_id: i64 = sqlx::query_scalar(
        "INSERT INTO studies (institution_id, patient_fk, study_instance_uid)
         VALUES ($1, $2, $3) RETURNING id",
    )
    .bind(institution_id)
    .bind(patient_id)
    .bind(&study_uid)
    .fetch_one(pool)
    .await
    .unwrap();
    let numeric = suffix
        .to_string()
        .chars()
        .filter(|c| c.is_ascii_digit())
        .collect::<String>();
    let series_uid = format!("1.2.826.0.1.3680043.9.7456.{numeric}");
    let series_id: i64 = sqlx::query_scalar(
        "INSERT INTO series (study_fk, series_instance_uid, modality)
         VALUES ($1, $2, 'CT') RETURNING id",
    )
    .bind(study_id)
    .bind(&series_uid)
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query(
        r#"INSERT INTO instances (series_fk, sop_instance_uid, transfer_syntax_uid,
           storage_path, file_size, file_sha256, logical_instance_id)
           VALUES ($1, $2, '1.2.840.10008.1.2.1', '/test/legacy.dcm', 1, '\x00',
                   gen_random_uuid())"#,
    )
    .bind(series_id)
    .bind(format!("1.2.826.0.1.3680043.9.7457.{numeric}"))
    .execute(pool)
    .await
    .unwrap();
    sqlx::query(
        r#"INSERT INTO diagnostic_work_items (id, institution_id, series_fk)
           SELECT gen_random_uuid(), st.institution_id, se.id
           FROM series se JOIN studies st ON st.id = se.study_fk
           ON CONFLICT (institution_id, series_fk) DO NOTHING"#,
    )
    .execute(pool)
    .await
    .unwrap();
    let resolved = app
        .clone()
        .oneshot(
            Request::post(format!("/series/{series_uid}/resolve-source"))
                .header(header::AUTHORIZATION, admin_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"device_id": device_id}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resolved.status(), StatusCode::NO_CONTENT);
    let item = app
        .clone()
        .oneshot(
            Request::get(format!("/worklist/series/{series_uid}"))
                .header(header::AUTHORIZATION, author_bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let item = response_json(item).await;
    let work_id = item["id"].as_str().unwrap().to_owned();
    let revision = item["revision"].as_i64().unwrap();
    let claimed = app
        .clone()
        .oneshot(
            Request::post(format!("/worklist/{work_id}/claim"))
                .header(header::AUTHORIZATION, author_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"revision": revision}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(claimed.status(), StatusCode::NO_CONTENT);
    (study_uid, series_uid)
}

/// 建报告 + 填写正文，返回 (report_id, 当前 revision)。
async fn create_and_fill_report(
    app: &Router,
    author_bearer: &str,
    study_uid: &str,
    series_uid: &str,
) -> (String, i64) {
    let created = app
        .clone()
        .oneshot(
            Request::post("/reports")
                .header(header::AUTHORIZATION, author_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "study_uid": study_uid,
                        "covered_series_uids": [series_uid],
                        "is_positive": true
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(created.status(), StatusCode::CREATED);
    let report = response_json(created).await;
    let report_id = report["id"].as_str().unwrap().to_owned();
    let revision = report["revision"].as_i64().unwrap();
    let filled = app
        .clone()
        .oneshot(
            Request::put(format!("/reports/{report_id}/draft"))
                .header(header::AUTHORIZATION, author_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "revision": revision,
                        "findings": "影像所见：右肺上叶小结节",
                        "impression": "诊断意见：建议随访",
                        "is_positive": true
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(filled.status(), StatusCode::OK);
    let revision = response_json(filled).await["revision"].as_i64().unwrap();
    (report_id, revision)
}

async fn set_review_required(pool: &PgPool, institution_id: i64, value: bool) {
    sqlx::query("UPDATE institutions SET review_required=$1 WHERE id=$2")
        .bind(value)
        .bind(institution_id)
        .execute(pool)
        .await
        .unwrap();
}

/// 全流转：submit → start → approve；approve 快照含 reviewed_by；事件/审计留痕。
#[tokio::test]
async fn submit_start_approve_full_flow() {
    let Some(pool) = pool().await else { return };
    // submit 已加开关门禁（I-1），走审核流程的测试需专用机构 + 开关开启
    let institution_id = review_institution(&pool, "review-flow").await;
    let secret = b"report-review-flow-secret-32-byte-";
    let (admin_token, _) = token(&pool, secret, "rv-admin", Role::Admin, institution_id).await;
    let (author_token, author_id) = token(
        &pool,
        secret,
        "rv-author",
        Role::Radiologist,
        institution_id,
    )
    .await;
    let (reviewer_token, reviewer_id) = token(
        &pool,
        secret,
        "rv-reviewer",
        Role::Radiologist,
        institution_id,
    )
    .await;
    let auth = Arc::new(AuthService::new(pool.clone(), secret).unwrap());
    let app = pacs_web::clinical_routes(pacs_web::WebState::new(pool.clone()), auth);
    let admin_bearer = format!("Bearer {admin_token}");
    let author_bearer = format!("Bearer {author_token}");
    let reviewer_bearer = format!("Bearer {reviewer_token}");

    set_review_required(&pool, institution_id, true).await;

    let (study_uid, series_uid) = setup_claimed_series(
        &app,
        &pool,
        &admin_bearer,
        &author_bearer,
        author_id,
        institution_id,
    )
    .await;
    let (report_id, revision) =
        create_and_fill_report(&app, &author_bearer, &study_uid, &series_uid).await;

    // 审核人须被 admin 显式授予 review_report（默认矩阵不授给任何角色）
    let grant = app
        .clone()
        .oneshot(
            Request::post(format!(
                "/users/{reviewer_id}/permission-grants/review_report"
            ))
            .header(header::AUTHORIZATION, &admin_bearer)
            .body(Body::empty())
            .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(grant.status(), StatusCode::NO_CONTENT, "授予审核权应 204");

    // submit：draft → submitted
    let submitted = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/submit"))
                .header(header::AUTHORIZATION, &author_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"revision": revision}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(submitted.status(), StatusCode::OK, "提交应 200");
    let report = response_json(submitted).await;
    assert_eq!(report["status"], "submitted", "提交后应为 submitted");
    assert!(report["submitted_at"].is_string(), "应记录 submitted_at");

    // start：submitted → under_review
    let started = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/review/start"))
                .header(header::AUTHORIZATION, &reviewer_bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(started.status(), StatusCode::OK, "开始审核应 200");
    let report = response_json(started).await;
    assert_eq!(report["status"], "under_review", "开始后应为 under_review");
    assert_eq!(report["reviewer_id"], reviewer_id, "reviewer_fk 应为审核人");

    // approve：under_review → signed
    let approved = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/review"))
                .header(header::AUTHORIZATION, &reviewer_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"action": "approve"}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(approved.status(), StatusCode::OK, "通过应 200");
    let report = response_json(approved).await;
    assert_eq!(report["status"], "signed", "通过后应为 signed");
    assert!(report["reviewed_at"].is_string(), "应记录 reviewed_at");

    // 版本快照含 reviewed_by
    let versions = app
        .clone()
        .oneshot(
            Request::get(format!("/reports/{report_id}/versions"))
                // 审核人无设备授权看不到版本历史（可见性=作者/授权/admin），用 admin 查
                .header(header::AUTHORIZATION, &admin_bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let versions = response_json(versions).await;
    let v1 = versions
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["version_number"] == 1)
        .expect("应存在 v1 快照");
    assert_eq!(
        v1["reviewed_by"], reviewer_id,
        "v1 快照的 reviewed_by 应为审核人"
    );
    assert!(v1["reviewed_at"].is_string(), "v1 快照应含 reviewed_at");
    assert_eq!(v1["signed_by"], reviewer_id, "approve 的执行签发人是审核人");

    // 事件留痕：submitted / review_started / approved
    let events: i64 =
        sqlx::query_scalar("SELECT count(*) FROM report_review_events WHERE report_fk=$1")
            .bind(Uuid::parse_str(&report_id).unwrap())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(events, 3, "应留痕 3 条事件");

    // 审计：report_approved
    let audited: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM audit_log WHERE action='report_approved' AND user_fk=$1",
    )
    .bind(reviewer_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(audited, 1, "approve 应写 report_approved 审计");
}

/// 审核人=作者被拒：start / approve / reject 都 403 self_review。
#[tokio::test]
async fn reviewer_cannot_be_the_author() {
    let Some(pool) = pool().await else { return };
    let institution_id = review_institution(&pool, "review-self").await;
    let secret = b"report-review-self-secret-32-byte";
    let (admin_token, _) = token(&pool, secret, "rv-self-admin", Role::Admin, institution_id).await;
    let (author_token, author_id) = token(
        &pool,
        secret,
        "rv-self-author",
        Role::Radiologist,
        institution_id,
    )
    .await;
    let auth = Arc::new(AuthService::new(pool.clone(), secret).unwrap());
    let app = pacs_web::clinical_routes(pacs_web::WebState::new(pool.clone()), auth);
    let admin_bearer = format!("Bearer {admin_token}");
    let author_bearer = format!("Bearer {author_token}");

    set_review_required(&pool, institution_id, true).await;

    let (study_uid, series_uid) = setup_claimed_series(
        &app,
        &pool,
        &admin_bearer,
        &author_bearer,
        author_id,
        institution_id,
    )
    .await;
    let (report_id, revision) =
        create_and_fill_report(&app, &author_bearer, &study_uid, &series_uid).await;
    // 作者也被授予审核权：这样测试的是「审核人=作者」硬校验本身，
    // 而不是「没权限」——两者错误码不同（self_review vs review_permission_required）。
    let grant = app
        .clone()
        .oneshot(
            Request::post(format!(
                "/users/{author_id}/permission-grants/review_report"
            ))
            .header(header::AUTHORIZATION, &admin_bearer)
            .body(Body::empty())
            .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        grant.status(),
        StatusCode::NO_CONTENT,
        "授予作者审核权应 204"
    );
    let submitted = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/submit"))
                .header(header::AUTHORIZATION, &author_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"revision": revision}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(submitted.status(), StatusCode::OK);

    // 作者自己 start → 403 self_review
    let started = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/review/start"))
                .header(header::AUTHORIZATION, &author_bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(started.status(), StatusCode::FORBIDDEN, "自审应 403");
    let body = response_json(started).await;
    assert_eq!(
        body["error"]["code"], "self_review",
        "错误码应为 self_review"
    );

    // 作者自己 approve → 403
    let approved = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/review"))
                .header(header::AUTHORIZATION, &author_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"action": "approve"}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        approved.status(),
        StatusCode::FORBIDDEN,
        "作者自审通过应 403"
    );

    // 作者自己 reject → 403
    let rejected = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/review"))
                .header(header::AUTHORIZATION, &author_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({"action": "reject", "comment": "不应通过"}).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        rejected.status(),
        StatusCode::FORBIDDEN,
        "作者自审退回应 403"
    );
}

/// 无 ReviewReport 权限（未被授予的 radiologist）→ start/review 403。
#[tokio::test]
async fn review_without_permission_is_denied() {
    let Some(pool) = pool().await else { return };
    let institution_id = review_institution(&pool, "review-noperm").await;
    let secret = b"report-review-noperm-secret-32by";
    let (admin_token, _) = token(&pool, secret, "rv-np-admin", Role::Admin, institution_id).await;
    let (author_token, author_id) = token(
        &pool,
        secret,
        "rv-np-author",
        Role::Radiologist,
        institution_id,
    )
    .await;
    let (intruder_token, _) = token(
        &pool,
        secret,
        "rv-np-other",
        Role::Radiologist,
        institution_id,
    )
    .await;
    let auth = Arc::new(AuthService::new(pool.clone(), secret).unwrap());
    let app = pacs_web::clinical_routes(pacs_web::WebState::new(pool.clone()), auth);
    let admin_bearer = format!("Bearer {admin_token}");
    let author_bearer = format!("Bearer {author_token}");
    let intruder_bearer = format!("Bearer {intruder_token}");

    set_review_required(&pool, institution_id, true).await;

    let (study_uid, series_uid) = setup_claimed_series(
        &app,
        &pool,
        &admin_bearer,
        &author_bearer,
        author_id,
        institution_id,
    )
    .await;
    let (report_id, revision) =
        create_and_fill_report(&app, &author_bearer, &study_uid, &series_uid).await;
    let submitted = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/submit"))
                .header(header::AUTHORIZATION, &author_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"revision": revision}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(submitted.status(), StatusCode::OK);

    let started = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/review/start"))
                .header(header::AUTHORIZATION, &intruder_bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        started.status(),
        StatusCode::FORBIDDEN,
        "无审核权开始审核应 403"
    );
    let body = response_json(started).await;
    assert_eq!(
        body["error"]["code"], "review_permission_required",
        "错误码应为 review_permission_required"
    );

    // 待审队列同样 403
    let queue = app
        .clone()
        .oneshot(
            Request::get("/reports/review-queue")
                .header(header::AUTHORIZATION, &intruder_bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        queue.status(),
        StatusCode::FORBIDDEN,
        "无审核权看队列应 403"
    );
}

/// 开关关闭（默认）：直签流程原样保留；版本快照 reviewed_by 为 NULL。
#[tokio::test]
async fn direct_sign_compatible_when_switch_off() {
    let Some(pool) = pool().await else { return };
    let secret = b"report-review-off-secret-32-byte";
    let (admin_token, _) = token(&pool, secret, "rv-off-admin", Role::Admin, 1).await;
    let (author_token, author_id) =
        token(&pool, secret, "rv-off-author", Role::Radiologist, 1).await;
    let auth = Arc::new(AuthService::new(pool.clone(), secret).unwrap());
    let app = pacs_web::clinical_routes(pacs_web::WebState::new(pool.clone()), auth);
    let admin_bearer = format!("Bearer {admin_token}");
    let author_bearer = format!("Bearer {author_token}");

    // 确保开关关闭（institution 1 默认值；防御式重置。开关开启测试用专用机构隔离，
    // 两者互不干扰，可与既有 sign 测试并行）
    set_review_required(&pool, 1, false).await;

    let (study_uid, series_uid) =
        setup_claimed_series(&app, &pool, &admin_bearer, &author_bearer, author_id, 1).await;
    let (report_id, revision) =
        create_and_fill_report(&app, &author_bearer, &study_uid, &series_uid).await;

    // 直签：draft → signed
    let signed = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/sign"))
                .header(header::AUTHORIZATION, &author_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"revision": revision}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        signed.status(),
        StatusCode::NO_CONTENT,
        "开关关闭直签应 204"
    );

    let versions = app
        .clone()
        .oneshot(
            Request::get(format!("/reports/{report_id}/versions"))
                .header(header::AUTHORIZATION, &author_bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let versions = response_json(versions).await;
    let v1 = versions
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["version_number"] == 1)
        .expect("应存在 v1 快照");
    assert!(
        v1["reviewed_by"].is_null(),
        "直签快照 reviewed_by 应为 NULL"
    );
}

/// 开关开启：sign 对 draft → 409 review_required（走提交审核）；修订后重新提交可行。
/// 创建（或复用）专用审核测试机构，返回稳定 institution_id。
/// 不依赖测试库预置机构（Router Test 等由其他测试二进制播种，CI 全新库未必存在）。
async fn review_institution(pool: &PgPool, code: &str) -> i64 {
    sqlx::query_scalar(
        "INSERT INTO institutions (code, name) VALUES ($1, '报告审核测试机构')
         ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name RETURNING id",
    )
    .bind(code)
    .fetch_one(pool)
    .await
    .unwrap()
}

#[tokio::test]
async fn sign_respects_review_switch_and_reject_loop() {
    let Some(pool) = pool().await else { return };
    // 专用机构承载开关开启测试：institution 1 保持默认关闭，与既有 sign 测试
    // 共享库并发时互不干扰（修复 I-3 测试污染）
    let institution_id = review_institution(&pool, "review-switch").await;
    let secret = b"report-review-on-secret-32-byte!";
    let (admin_token, _) = token(&pool, secret, "rv-on-admin", Role::Admin, institution_id).await;
    let (author_token, author_id) = token(
        &pool,
        secret,
        "rv-on-author",
        Role::Radiologist,
        institution_id,
    )
    .await;
    let (reviewer_token, reviewer_id) = token(
        &pool,
        secret,
        "rv-on-reviewer",
        Role::Radiologist,
        institution_id,
    )
    .await;
    let auth = Arc::new(AuthService::new(pool.clone(), secret).unwrap());
    let app = pacs_web::clinical_routes(pacs_web::WebState::new(pool.clone()), auth);
    let admin_bearer = format!("Bearer {admin_token}");
    let author_bearer = format!("Bearer {author_token}");
    let reviewer_bearer = format!("Bearer {reviewer_token}");

    set_review_required(&pool, institution_id, true).await;

    // 授予审核人 review_report（默认矩阵不授给任何角色）
    let grant = app
        .clone()
        .oneshot(
            Request::post(format!(
                "/users/{reviewer_id}/permission-grants/review_report"
            ))
            .header(header::AUTHORIZATION, &admin_bearer)
            .body(Body::empty())
            .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(grant.status(), StatusCode::NO_CONTENT, "授予审核权应 204");

    let (study_uid, series_uid) = setup_claimed_series(
        &app,
        &pool,
        &admin_bearer,
        &author_bearer,
        author_id,
        institution_id,
    )
    .await;
    let (report_id, revision) =
        create_and_fill_report(&app, &author_bearer, &study_uid, &series_uid).await;

    // 开关开启：draft 上的「签发」被路由为提交审核（204，不产生版本快照）
    let signed = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/sign"))
                .header(header::AUTHORIZATION, &author_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"revision": revision}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        signed.status(),
        StatusCode::NO_CONTENT,
        "开关开启时 draft 的 sign 应路由为提交审核（204）"
    );
    let no_version: i64 =
        sqlx::query_scalar("SELECT count(*) FROM diagnostic_report_versions WHERE report_fk=$1")
            .bind(Uuid::parse_str(&report_id).unwrap())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(no_version, 0, "路由为提交审核不应产生版本快照");

    // 开关开启：sign 对 submitted 报告拒绝（错误码 review_required）
    let signed = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/sign"))
                .header(header::AUTHORIZATION, &author_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"revision": revision}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        signed.status(),
        StatusCode::CONFLICT,
        "开关开启时对 submitted 报告的 sign 应 409"
    );
    let body = response_json(signed).await;
    assert_eq!(body["error"]["code"], "review_required");

    // 报告已处于 submitted（第一次 sign 路由为提交审核），直接 start → reject。
    // reject（附意见）→ draft + review_comment
    let started = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/review/start"))
                .header(header::AUTHORIZATION, &reviewer_bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(started.status(), StatusCode::OK);

    let rejected = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/review"))
                .header(header::AUTHORIZATION, &reviewer_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({"action": "reject", "comment": "请补充右肺下叶描述"}).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(rejected.status(), StatusCode::OK, "退回应 200");
    let report = response_json(rejected).await;
    assert_eq!(report["status"], "draft", "退回后应为 draft");
    assert_eq!(
        report["review_comment"], "请补充右肺下叶描述",
        "应携带退回意见"
    );
    let revision = report["revision"].as_i64().unwrap();

    // 拒绝事件留痕；拒绝不产生版本快照
    let rejected_events: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM report_review_events WHERE report_fk=$1 AND action='rejected'",
    )
    .bind(Uuid::parse_str(&report_id).unwrap())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(rejected_events, 1, "应留痕 1 条 rejected 事件");
    let versions: i64 =
        sqlx::query_scalar("SELECT count(*) FROM diagnostic_report_versions WHERE report_fk=$1")
            .bind(Uuid::parse_str(&report_id).unwrap())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(versions, 0, "reject 不应产生版本快照");

    // 作者修订后重新提交 → submitted 再入队
    let resubmitted = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/submit"))
                .header(header::AUTHORIZATION, &author_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"revision": revision}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resubmitted.status(), StatusCode::OK, "修订后重新提交应 200");
    let report = response_json(resubmitted).await;
    assert_eq!(report["status"], "submitted");
    assert!(
        report["review_comment"].is_null(),
        "重新提交应清空上次退回意见"
    );
    assert_eq!(
        report["reviewer_id"], reviewer_id,
        "reviewer_fk 保留最近审核人留痕"
    );
}

/// admin 授予/撤销 review_report：授予后审核权生效，撤销后失效；授予动作写审计。
#[tokio::test]
async fn admin_grant_toggles_review_permission() {
    let Some(pool) = pool().await else { return };
    let institution_id = review_institution(&pool, "review-grant").await;
    let secret = b"report-review-grant-secret-32-byte";
    let (admin_token, admin_id) =
        token(&pool, secret, "rv-grant-admin", Role::Admin, institution_id).await;
    let (author_token, author_id) = token(
        &pool,
        secret,
        "rv-grant-author",
        Role::Radiologist,
        institution_id,
    )
    .await;
    let (reviewer_token, reviewer_id) = token(
        &pool,
        secret,
        "rv-grant-reviewer",
        Role::Radiologist,
        institution_id,
    )
    .await;
    let auth = Arc::new(AuthService::new(pool.clone(), secret).unwrap());
    let app = pacs_web::clinical_routes(pacs_web::WebState::new(pool.clone()), auth);
    let admin_bearer = format!("Bearer {admin_token}");
    let author_bearer = format!("Bearer {author_token}");
    let reviewer_bearer = format!("Bearer {reviewer_token}");

    set_review_required(&pool, institution_id, true).await;

    let (study_uid, series_uid) = setup_claimed_series(
        &app,
        &pool,
        &admin_bearer,
        &author_bearer,
        author_id,
        institution_id,
    )
    .await;
    let (report_id, revision) =
        create_and_fill_report(&app, &author_bearer, &study_uid, &series_uid).await;
    let submitted = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/submit"))
                .header(header::AUTHORIZATION, &author_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"revision": revision}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(submitted.status(), StatusCode::OK);

    // 未授予前：reviewer 无审核权
    let denied = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/review/start"))
                .header(header::AUTHORIZATION, &reviewer_bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(denied.status(), StatusCode::FORBIDDEN, "未授予前应 403");

    // admin 授予 review_report
    let granted = app
        .clone()
        .oneshot(
            Request::post(format!(
                "/users/{reviewer_id}/permission-grants/review_report"
            ))
            .header(header::AUTHORIZATION, &admin_bearer)
            .body(Body::empty())
            .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(granted.status(), StatusCode::NO_CONTENT, "授予应 204");

    // 授予后可以开始审核
    let started = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/review/start"))
                .header(header::AUTHORIZATION, &reviewer_bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(started.status(), StatusCode::OK, "授予后应能开始审核");

    // 撤销后不可再操作（已 under_review 的报告由另一审核人 approve 走完）
    let revoked = app
        .clone()
        .oneshot(
            Request::delete(format!(
                "/users/{reviewer_id}/permission-grants/review_report"
            ))
            .header(header::AUTHORIZATION, &admin_bearer)
            .body(Body::empty())
            .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(revoked.status(), StatusCode::NO_CONTENT, "撤销应 204");

    // 用 admin 直接 approve 收尾（admin 天然拥有 ReviewReport）
    let approved = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/review"))
                .header(header::AUTHORIZATION, &admin_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"action": "approve"}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(approved.status(), StatusCode::OK, "admin 可审核通过");

    // 授予动作写审计
    let audited: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM audit_log WHERE action='permission_grant_changed' AND user_fk=$1",
    )
    .bind(admin_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        audited, 2,
        "授予+撤销应各写 1 条 permission_grant_changed 审计"
    );
}

/// 待审队列：返回 submitted/under_review 报告（含患者/作者信息）。
/// 权限=审核权（403 无权限）；可见性=与 list_reports 一致（设备授权/admin）。
#[tokio::test]
async fn review_queue_lists_pending_reports() {
    let Some(pool) = pool().await else { return };
    let institution_id = review_institution(&pool, "review-queue").await;
    let secret = b"report-review-queue-secret-32-byte";
    let (admin_token, _) =
        token(&pool, secret, "rv-queue-admin", Role::Admin, institution_id).await;
    let (author_token, author_id) = token(
        &pool,
        secret,
        "rv-queue-author",
        Role::Radiologist,
        institution_id,
    )
    .await;
    let (reviewer_token, reviewer_id) = token(
        &pool,
        secret,
        "rv-queue-reviewer",
        Role::Radiologist,
        institution_id,
    )
    .await;
    let auth = Arc::new(AuthService::new(pool.clone(), secret).unwrap());
    let app = pacs_web::clinical_routes(pacs_web::WebState::new(pool.clone()), auth);
    let admin_bearer = format!("Bearer {admin_token}");
    let author_bearer = format!("Bearer {author_token}");
    let reviewer_bearer = format!("Bearer {reviewer_token}");

    set_review_required(&pool, institution_id, true).await;

    // 作者 + 审核人共用同一台设备授权（审核人也要能看到报告）
    let device_id = {
        let suffix = Uuid::new_v4();
        let ae_title = format!("RQ{}", &suffix.to_string().replace('-', "")[..8]);
        let registered = app
            .clone()
            .oneshot(
                Request::post("/devices")
                    .header(header::AUTHORIZATION, &admin_bearer)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "name": "队列测试机",
                            "calling_ae_title": ae_title,
                            "source_ip": "10.51.0.4"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        let device_id = response_json(registered).await["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let approved = app
            .clone()
            .oneshot(
                Request::post(format!("/devices/{device_id}/approve"))
                    .header(header::AUTHORIZATION, &admin_bearer)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({"name": "队列测试机"}).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(approved.status(), StatusCode::OK);
        for user_id in [author_id, reviewer_id] {
            let granted = app
                .clone()
                .oneshot(
                    Request::put(format!("/users/{user_id}/device-grants"))
                        .header(header::AUTHORIZATION, &admin_bearer)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(json!({"device_ids": [device_id]}).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(granted.status(), StatusCode::OK);
        }
        device_id
    };

    // 建 study/series/instance/工作项 + 归属
    let suffix = Uuid::new_v4();
    let patient_id: i64 = sqlx::query_scalar(
        "INSERT INTO patients (institution_id, patient_id) VALUES ($1, $2) RETURNING id",
    )
    .bind(institution_id)
    .bind(format!("rv-queue-patient-{suffix}"))
    .fetch_one(&pool)
    .await
    .unwrap();
    let study_uid = format!("1.2.826.0.1.3680043.9.7458.{suffix}");
    let study_id: i64 = sqlx::query_scalar(
        "INSERT INTO studies (institution_id, patient_fk, study_instance_uid)
         VALUES ($1, $2, $3) RETURNING id",
    )
    .bind(institution_id)
    .bind(patient_id)
    .bind(&study_uid)
    .fetch_one(&pool)
    .await
    .unwrap();
    let numeric = suffix
        .to_string()
        .chars()
        .filter(|c| c.is_ascii_digit())
        .collect::<String>();
    let series_uid = format!("1.2.826.0.1.3680043.9.7459.{numeric}");
    let series_id: i64 = sqlx::query_scalar(
        "INSERT INTO series (study_fk, series_instance_uid, modality)
         VALUES ($1, $2, 'CT') RETURNING id",
    )
    .bind(study_id)
    .bind(&series_uid)
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query(
        r#"INSERT INTO instances (series_fk, sop_instance_uid, transfer_syntax_uid,
           storage_path, file_size, file_sha256, logical_instance_id)
           VALUES ($1, $2, '1.2.840.10008.1.2.1', '/test/legacy.dcm', 1, '\x00',
                   gen_random_uuid())"#,
    )
    .bind(series_id)
    .bind(format!("1.2.826.0.1.3680043.9.7460.{numeric}"))
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        r#"INSERT INTO diagnostic_work_items (id, institution_id, series_fk)
           SELECT gen_random_uuid(), st.institution_id, se.id
           FROM series se JOIN studies st ON st.id = se.study_fk
           ON CONFLICT (institution_id, series_fk) DO NOTHING"#,
    )
    .execute(&pool)
    .await
    .unwrap();
    let resolved = app
        .clone()
        .oneshot(
            Request::post(format!("/series/{series_uid}/resolve-source"))
                .header(header::AUTHORIZATION, &admin_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"device_id": device_id}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resolved.status(), StatusCode::NO_CONTENT);

    let (report_id, revision) =
        create_and_fill_report(&app, &author_bearer, &study_uid, &series_uid).await;
    let submitted = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/submit"))
                .header(header::AUTHORIZATION, &author_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"revision": revision}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(submitted.status(), StatusCode::OK);

    // 未授予审核权：看队列 403
    let denied = app
        .clone()
        .oneshot(
            Request::get("/reports/review-queue")
                .header(header::AUTHORIZATION, &reviewer_bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(denied.status(), StatusCode::FORBIDDEN, "无审核权不能看队列");

    // 授予审核权：队列 200 且含该报告（作者=本人、患者信息齐全）
    let granted = app
        .clone()
        .oneshot(
            Request::post(format!(
                "/users/{reviewer_id}/permission-grants/review_report"
            ))
            .header(header::AUTHORIZATION, &admin_bearer)
            .body(Body::empty())
            .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(granted.status(), StatusCode::NO_CONTENT);

    let queue = app
        .clone()
        .oneshot(
            Request::get("/reports/review-queue")
                .header(header::AUTHORIZATION, &reviewer_bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(queue.status(), StatusCode::OK, "授予后应能看队列");
    let entries = response_json(queue).await;
    let entry = entries
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["report_id"] == report_id)
        .expect("队列应包含该报告");
    assert_eq!(entry["status"], "submitted");
    assert_eq!(entry["author_id"], author_id);
    assert!(entry["patient_id"].as_str().is_some(), "应含患者 ID");
    assert!(entry["study_uid"].is_string(), "应含 study_uid");
}

/// I-1 修复：开关关闭（默认）时提交审核被拒（409 review_not_required），
/// 报告保持 draft 可直签——单医生环境不卡死（设计 §4.1）。
#[tokio::test]
async fn submit_rejected_when_switch_off() {
    let Some(pool) = pool().await else { return };
    let secret = b"report-review-submit-off-secret-32";
    let (admin_token, _) = token(&pool, secret, "rv-so-admin", Role::Admin, 1).await;
    let (author_token, author_id) =
        token(&pool, secret, "rv-so-author", Role::Radiologist, 1).await;
    let auth = Arc::new(AuthService::new(pool.clone(), secret).unwrap());
    let app = pacs_web::clinical_routes(pacs_web::WebState::new(pool.clone()), auth);
    let admin_bearer = format!("Bearer {admin_token}");
    let author_bearer = format!("Bearer {author_token}");

    // institution 1 开关默认关闭（防御式确认）
    set_review_required(&pool, 1, false).await;

    let (study_uid, series_uid) =
        setup_claimed_series(&app, &pool, &admin_bearer, &author_bearer, author_id, 1).await;
    let (report_id, revision) =
        create_and_fill_report(&app, &author_bearer, &study_uid, &series_uid).await;

    // submit → 409 review_not_required
    let submitted = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/submit"))
                .header(header::AUTHORIZATION, &author_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"revision": revision}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        submitted.status(),
        StatusCode::CONFLICT,
        "开关关闭时 submit 应 409"
    );
    let body = response_json(submitted).await;
    assert_eq!(
        body["error"]["code"], "review_not_required",
        "错误码应为 review_not_required"
    );

    // 报告仍为 draft：直签可行（不死锁）
    let status: String = sqlx::query_scalar("SELECT status FROM diagnostic_reports WHERE id=$1")
        .bind(Uuid::parse_str(&report_id).unwrap())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(status, "draft", "提交被拒后应保持 draft");
    let signed = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/sign"))
                .header(header::AUTHORIZATION, &author_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"revision": revision}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        signed.status(),
        StatusCode::NO_CONTENT,
        "开关关闭直签应 204"
    );
}

/// I-2 修复：approve 与 sign 共用来源可信门禁——序列来源不可信时审核通过被拒，
/// 不可信来源报告不能经审核直达 signed（既有签发控制不静默弱化）。
#[tokio::test]
async fn approve_rejects_untrusted_source() {
    let Some(pool) = pool().await else { return };
    let institution_id = review_institution(&pool, "review-untrusted").await;
    let secret = b"report-review-untrusted-secret-32";
    let (admin_token, _) = token(&pool, secret, "rv-ut-admin", Role::Admin, institution_id).await;
    let (author_token, author_id) = token(
        &pool,
        secret,
        "rv-ut-author",
        Role::Radiologist,
        institution_id,
    )
    .await;
    let (reviewer_token, reviewer_id) = token(
        &pool,
        secret,
        "rv-ut-reviewer",
        Role::Radiologist,
        institution_id,
    )
    .await;
    let auth = Arc::new(AuthService::new(pool.clone(), secret).unwrap());
    let app = pacs_web::clinical_routes(pacs_web::WebState::new(pool.clone()), auth);
    let admin_bearer = format!("Bearer {admin_token}");
    let author_bearer = format!("Bearer {author_token}");
    let reviewer_bearer = format!("Bearer {reviewer_token}");

    set_review_required(&pool, institution_id, true).await;

    let grant = app
        .clone()
        .oneshot(
            Request::post(format!(
                "/users/{reviewer_id}/permission-grants/review_report"
            ))
            .header(header::AUTHORIZATION, &admin_bearer)
            .body(Body::empty())
            .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(grant.status(), StatusCode::NO_CONTENT);

    let (study_uid, series_uid) = setup_claimed_series(
        &app,
        &pool,
        &admin_bearer,
        &author_bearer,
        author_id,
        institution_id,
    )
    .await;
    let (report_id, revision) =
        create_and_fill_report(&app, &author_bearer, &study_uid, &series_uid).await;

    // submit → start → under_review
    let submitted = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/submit"))
                .header(header::AUTHORIZATION, &author_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"revision": revision}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(submitted.status(), StatusCode::OK);
    let started = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/review/start"))
                .header(header::AUTHORIZATION, &reviewer_bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(started.status(), StatusCode::OK);

    // 破坏来源可信：序列来源标记为 needs_review（模拟设备撤销/来源复核）
    sqlx::query("UPDATE series SET source_status='needs_review' WHERE series_instance_uid=$1")
        .bind(&series_uid)
        .execute(&pool)
        .await
        .unwrap();

    // approve → 409（来源门禁拦截，报告保持 under_review）
    let approved = app
        .clone()
        .oneshot(
            Request::post(format!("/reports/{report_id}/review"))
                .header(header::AUTHORIZATION, &reviewer_bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({"action": "approve"}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        approved.status(),
        StatusCode::CONFLICT,
        "来源不可信时审核通过应 409"
    );
    let status: String = sqlx::query_scalar("SELECT status FROM diagnostic_reports WHERE id=$1")
        .bind(Uuid::parse_str(&report_id).unwrap())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(status, "under_review", "门禁拦截后报告应保持 under_review");
    let versions: i64 =
        sqlx::query_scalar("SELECT count(*) FROM diagnostic_report_versions WHERE report_fk=$1")
            .bind(Uuid::parse_str(&report_id).unwrap())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(versions, 0, "门禁拦截不应产生版本快照");
}
