//! v0.3 模块 C 集成测试：工作量统计 API（设计文档 §7）。
//!
//! 覆盖：
//! - 权限：无 ManageUsers（radiologist）访问 /admin/workload 403
//! - 按医生聚合：书写/签发/审核/退回/退回率/平均耗时口径
//! - 按日聚合（机构时区：UTC 晚间创建落到次日本地日）+ 按机构聚合
//! - user_id / institution_id 筛选、时间窗收窄、非法参数 400
//!
//! 沿用 report_review.rs 的专用机构隔离模式：全部数据落在独立机构，
//! 不污染 institution 1，与既有测试共享库并发互不干扰。

use std::sync::{Arc, OnceLock};
use tokio::sync::Mutex;

use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode, header};
use chrono::{DateTime, TimeZone, Utc};
use pacs_auth::{AccessTokenCodec, AuthService, Role};
use serde_json::Value;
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
        eprintln!("\n>>> 跳过工作量统计 API 测试: 未设置 PACS_TEST_DATABASE_URL\n");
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

/// 专用工作量测试机构（独立机构隔离：不污染 institution 1）。
/// 时区显式 Asia/Shanghai，day 分组用它验证本地日界（UTC 日 ≠ 本地日）。
async fn workload_institution(pool: &PgPool, code: &str) -> i64 {
    sqlx::query_scalar(
        "INSERT INTO institutions (code, name, timezone)
         VALUES ($1, '工作量测试机构', 'Asia/Shanghai')
         ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, timezone=EXCLUDED.timezone
         RETURNING id",
    )
    .bind(code)
    .fetch_one(pool)
    .await
    .unwrap()
}

fn utc(y: i32, m: u32, d: u32, h: u32) -> DateTime<Utc> {
    Utc.with_ymd_and_hms(y, m, d, h, 0, 0).single().unwrap()
}

/// 建 patient + 一个 study + 若干 series，返回 (study_id, series_ids)。
/// UID 带随机后缀，保证多次运行/并行测试间全局唯一。
async fn make_study_series(
    pool: &PgPool,
    institution_id: i64,
    patient_id: i64,
    label: &str,
    series_count: usize,
) -> (i64, Vec<i64>) {
    let suffix = Uuid::new_v4();
    let study: i64 = sqlx::query_scalar(
        "INSERT INTO studies (institution_id, patient_fk, study_instance_uid)
         VALUES ($1, $2, $3) RETURNING id",
    )
    .bind(institution_id)
    .bind(patient_id)
    .bind(format!("1.2.826.0.1.3680043.9.7.{label}.{suffix}"))
    .fetch_one(pool)
    .await
    .unwrap();
    let mut series_ids = Vec::with_capacity(series_count);
    for index in 0..series_count {
        let series: i64 = sqlx::query_scalar(
            "INSERT INTO series (study_fk, series_instance_uid, modality)
             VALUES ($1, $2, 'CT') RETURNING id",
        )
        .bind(study)
        .bind(format!("1.2.826.0.1.3680043.9.8.{label}.{index}.{suffix}"))
        .fetch_one(pool)
        .await
        .unwrap();
        series_ids.push(series);
    }
    (study, series_ids)
}

async fn make_work_item(
    pool: &PgPool,
    institution_id: i64,
    series_id: i64,
    claimed_at: Option<DateTime<Utc>>,
) {
    sqlx::query(
        "INSERT INTO diagnostic_work_items (id, institution_id, series_fk, status, claimed_at)
         VALUES (gen_random_uuid(), $1, $2, 'completed', $3)",
    )
    .bind(institution_id)
    .bind(series_id)
    .bind(claimed_at)
    .execute(pool)
    .await
    .unwrap();
}

async fn make_report(
    pool: &PgPool,
    institution_id: i64,
    study_id: i64,
    author_id: i64,
    created_at: DateTime<Utc>,
) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO diagnostic_reports
           (id, institution_id, study_fk, author_fk, status, findings, impression, created_at)
         VALUES (gen_random_uuid(), $1, $2, $3, 'signed', '所见', '印象', $4) RETURNING id",
    )
    .bind(institution_id)
    .bind(study_id)
    .bind(author_id)
    .bind(created_at)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn map_report_series(pool: &PgPool, report: Uuid, series_ids: &[i64]) {
    for &series in series_ids {
        sqlx::query("INSERT INTO diagnostic_report_series (report_fk, series_fk) VALUES ($1, $2)")
            .bind(report)
            .bind(series)
            .execute(pool)
            .await
            .unwrap();
    }
}

#[allow(clippy::too_many_arguments)]
async fn make_version(
    pool: &PgPool,
    report: Uuid,
    signed_by: i64,
    signed_at: DateTime<Utc>,
    reviewed_by: Option<i64>,
) {
    sqlx::query(
        "INSERT INTO diagnostic_report_versions
           (id, report_fk, version_number, findings, impression, covered_series_uids,
            access_incomplete, is_positive, signed_by, signed_at, reviewed_by, reviewed_at)
         VALUES (gen_random_uuid(), $1, 1, '所见', '印象', ARRAY[]::text[], false, false,
                 $2, $3, $4, $5)",
    )
    .bind(report)
    .bind(signed_by)
    .bind(signed_at)
    .bind(reviewed_by)
    .bind(reviewed_by.map(|_| signed_at))
    .execute(pool)
    .await
    .unwrap();
}

async fn make_review_event(
    pool: &PgPool,
    report: Uuid,
    actor_id: i64,
    action: &str,
    at: DateTime<Utc>,
) {
    sqlx::query(
        "INSERT INTO report_review_events (report_fk, actor_fk, action, created_at)
         VALUES ($1, $2, $3, $4)",
    )
    .bind(report)
    .bind(actor_id)
    .bind(action)
    .bind(at)
    .execute(pool)
    .await
    .unwrap();
}

/// 播种一份完整工作量数据集，返回各角色 id。
///
/// 时间窗约定 [2026-08-01, 2026-08-10)：
/// - R1：作者 A，创建 08-01 08:00，直签（signed_by A）08-01 20:00，覆盖 S1，
///   W1 claimed 08-01 09:00 → 耗时 11h
/// - R2：作者 A，创建 08-02 08:00，审核通过（signed_by 审核人=admin）08-02 21:00，
///   覆盖 S2a/S2b，W2a claimed 09:00 → 12h、W2b claimed 10:00 → 11h；
///   approved 事件 08-02 21:00
/// - R3：作者 B，创建 08-01 09:00，先退回后通过（signed_by admin）08-02 22:00，
///   覆盖 S3，W3 claimed 08-01 10:00 → 36h；rejected 事件 08-02 09:00、
///   approved 事件 08-02 22:00
/// - R4：作者 A，创建 08-10 08:00（窗外），版本签于 08-11（窗外），无领取
/// - R5：作者 A，创建 08-01 17:00 UTC（= 上海 08-02 01:00，跨本地日界），草稿无版本
async fn seed(pool: &PgPool, institution_id: i64) -> (i64, i64, i64) {
    // 机构按 code 复用（多测试并行共享库）；先清掉本机构上一轮种子，
    // 断言才能基于本轮数据（报告/事件/工作项由外键级联清理）。
    sqlx::query("DELETE FROM diagnostic_reports WHERE institution_id=$1")
        .bind(institution_id)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query("DELETE FROM diagnostic_work_items WHERE institution_id=$1")
        .bind(institution_id)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query("DELETE FROM studies WHERE institution_id=$1")
        .bind(institution_id)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query("DELETE FROM patients WHERE institution_id=$1")
        .bind(institution_id)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query("DELETE FROM users WHERE institution_id=$1 AND username LIKE 'wl-%'")
        .bind(institution_id)
        .execute(pool)
        .await
        .unwrap();

    // 用户名带随机后缀（机构按 code 复用，多次运行不撞 UNIQUE(institution_id, username)）；
    // display_name 固定，分组标签断言依赖它。
    let suffix = Uuid::new_v4();
    let admin_id: i64 = sqlx::query_scalar(
        "INSERT INTO users (institution_id, username, display_name, password_hash, role)
         VALUES ($1, $2, '系统管理员', 'unused', 'admin') RETURNING id",
    )
    .bind(institution_id)
    .bind(format!("wl-admin-{suffix}"))
    .fetch_one(pool)
    .await
    .unwrap();
    let doc_a: i64 = sqlx::query_scalar(
        "INSERT INTO users (institution_id, username, display_name, password_hash, role)
         VALUES ($1, $2, '王医师', 'unused', 'radiologist') RETURNING id",
    )
    .bind(institution_id)
    .bind(format!("wl-doctor-a-{suffix}"))
    .fetch_one(pool)
    .await
    .unwrap();
    let doc_b: i64 = sqlx::query_scalar(
        "INSERT INTO users (institution_id, username, display_name, password_hash, role)
         VALUES ($1, $2, '李医师', 'unused', 'radiologist') RETURNING id",
    )
    .bind(institution_id)
    .bind(format!("wl-doctor-b-{suffix}"))
    .fetch_one(pool)
    .await
    .unwrap();

    let patient: i64 = sqlx::query_scalar(
        "INSERT INTO patients (institution_id, patient_id) VALUES ($1, $2) RETURNING id",
    )
    .bind(institution_id)
    .bind(format!("wl-patient-{}", Uuid::new_v4()))
    .fetch_one(pool)
    .await
    .unwrap();

    let (study1, s1) = make_study_series(pool, institution_id, patient, "r1", 1).await;
    let (study2, s2) = make_study_series(pool, institution_id, patient, "r2", 2).await;
    let (study3, s3) = make_study_series(pool, institution_id, patient, "r3", 1).await;
    let (study4, s4) = make_study_series(pool, institution_id, patient, "r4", 1).await;
    let (study5, _s5) = make_study_series(pool, institution_id, patient, "r5", 1).await;

    make_work_item(pool, institution_id, s1[0], Some(utc(2026, 8, 1, 9))).await;
    make_work_item(pool, institution_id, s2[0], Some(utc(2026, 8, 2, 9))).await;
    make_work_item(pool, institution_id, s2[1], Some(utc(2026, 8, 2, 10))).await;
    make_work_item(pool, institution_id, s3[0], Some(utc(2026, 8, 1, 10))).await;
    make_work_item(pool, institution_id, s4[0], None).await;

    let r1 = make_report(pool, institution_id, study1, doc_a, utc(2026, 8, 1, 8)).await;
    let r2 = make_report(pool, institution_id, study2, doc_a, utc(2026, 8, 2, 8)).await;
    let r3 = make_report(pool, institution_id, study3, doc_b, utc(2026, 8, 1, 9)).await;
    let r4 = make_report(pool, institution_id, study4, doc_a, utc(2026, 8, 10, 8)).await;
    let _r5 = make_report(pool, institution_id, study5, doc_a, utc(2026, 8, 1, 17)).await;

    map_report_series(pool, r1, &s1).await;
    map_report_series(pool, r2, &s2).await;
    map_report_series(pool, r3, &s3).await;

    make_version(pool, r1, doc_a, utc(2026, 8, 1, 20), None).await;
    make_version(pool, r2, admin_id, utc(2026, 8, 2, 21), Some(admin_id)).await;
    make_version(pool, r3, admin_id, utc(2026, 8, 2, 22), Some(admin_id)).await;
    make_version(pool, r4, doc_a, utc(2026, 8, 11, 10), None).await;

    make_review_event(pool, r2, admin_id, "approved", utc(2026, 8, 2, 21)).await;
    make_review_event(pool, r3, admin_id, "rejected", utc(2026, 8, 2, 9)).await;
    make_review_event(pool, r3, admin_id, "approved", utc(2026, 8, 2, 22)).await;

    (admin_id, doc_a, doc_b)
}

fn group<'a>(body: &'a Value, name: &str) -> &'a Value {
    body["groups"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["group"] == name)
        .unwrap_or_else(|| panic!("缺少分组 {name}: {body}"))
}

fn approx(actual: f64, expected: f64) -> bool {
    (actual - expected).abs() < 1e-6
}

/// 无 ManageUsers 权限（radiologist）访问工作量统计必须被拒。
#[tokio::test]
async fn workload_requires_manage_users_permission() {
    let Some(pool) = pool().await else { return };
    let secret = b"workload-perm-secret-at-least-32-char";
    let (token, _) = token(&pool, secret, "wl-rad", Role::Radiologist, 1).await;
    let auth = Arc::new(AuthService::new(pool.clone(), secret).unwrap());
    let app = pacs_web::clinical_routes(pacs_web::WebState::new(pool.clone()), auth);

    let response = app
        .oneshot(
            Request::get("/admin/workload?from=2026-08-01&to=2026-08-10")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
}

/// 按医生聚合：书写按作者、签发按签发人、审核/退回按审核人，退回率与平均耗时口径。
#[tokio::test]
async fn workload_aggregates_by_doctor() {
    let Some(pool) = pool().await else { return };
    let institution_id = workload_institution(&pool, "workload-doctor").await;
    let (admin_id, doc_a, _doc_b) = seed(&pool, institution_id).await;
    let secret = b"workload-doctor-secret-32-byte!x";
    let (admin_token, _) = token(&pool, secret, "wl-doc-admin", Role::Admin, institution_id).await;
    let auth = Arc::new(AuthService::new(pool.clone(), secret).unwrap());
    let app = pacs_web::clinical_routes(pacs_web::WebState::new(pool.clone()), auth);
    let bearer = format!("Bearer {admin_token}");

    let response = app
        .clone()
        .oneshot(
            Request::get("/admin/workload?from=2026-08-01&to=2026-08-10&group_by=doctor")
                .header(header::AUTHORIZATION, &bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK, "admin 应能查询工作量");
    let body = response_json(response).await;

    // 王医师（A）：书写 R1+R2+R4+R5 = 4（to=08-10 含整天，R4 在窗内）；
    // 直签 R1 = 1；无审核决策；avg = (11+12+11)/3
    let a = group(&body, "王医师");
    assert_eq!(a["written"], 4, "书写数应含草稿与窗内全部报告:{body}");
    assert_eq!(
        a["signed"], 1,
        "签发按签发人(审核通过的报告记给审核人):{body}"
    );
    assert_eq!(a["reviewed"], 0);
    assert_eq!(a["rejected"], 0);
    assert!(a["reject_rate"].is_null(), "无审核决策退回率应为 null");
    assert!(
        approx(a["avg_hours"].as_f64().unwrap(), 11.333333),
        "{body}"
    );

    // 李医师（B）：书写 R3 = 1；签发 0（R3 由审核人签发）；avg = 36h
    let b = group(&body, "李医师");
    assert_eq!(b["written"], 1);
    assert_eq!(b["signed"], 0);
    assert_eq!(b["reviewed"], 0);
    assert!(approx(b["avg_hours"].as_f64().unwrap(), 36.0), "{body}");

    // 系统管理员（审核人）：签发 2（R2/R3 审核通过）、审核 2、退回 1、退回率 1/3；无书写耗时
    let admin = group(&body, "系统管理员");
    assert_eq!(admin["written"], 0);
    assert_eq!(admin["signed"], 2);
    assert_eq!(admin["reviewed"], 2);
    assert_eq!(admin["rejected"], 1);
    assert!(
        approx(admin["reject_rate"].as_f64().unwrap(), 1.0 / 3.0),
        "{body}"
    );
    assert!(
        admin["avg_hours"].is_null(),
        "审核人未书写报告,平均耗时应为 null"
    );

    // 合计：书写 5（R1-R5）、签发 3、审核 2、退回 1、退回率 1/3、avg=(11+12+11+36)/4
    let total = &body["total"];
    assert_eq!(total["written"], 5, "{body}");
    assert_eq!(total["signed"], 3);
    assert_eq!(total["reviewed"], 2);
    assert_eq!(total["rejected"], 1);
    assert!(
        approx(total["reject_rate"].as_f64().unwrap(), 1.0 / 3.0),
        "{body}"
    );
    assert!(approx(total["avg_hours"].as_f64().unwrap(), 17.5), "{body}");
    assert_eq!(
        body["groups"].as_array().unwrap().len(),
        3,
        "应有 3 个医生分组:{body}"
    );

    // group_id 应带用户 id
    assert_eq!(a["group_id"].as_str().unwrap(), doc_a.to_string());
    assert_eq!(admin["group_id"].as_str().unwrap(), admin_id.to_string());
}

/// 按日聚合（机构时区日界：UTC 08-01 17:00 的 R5 落在上海 08-02）与按机构聚合。
#[tokio::test]
async fn workload_groups_by_day_and_institution() {
    let Some(pool) = pool().await else { return };
    let institution_id = workload_institution(&pool, "workload-day").await;
    seed(&pool, institution_id).await;
    let secret = b"workload-day-secret-32-byte!!!!x";
    let (admin_token, _) = token(&pool, secret, "wl-day-admin", Role::Admin, institution_id).await;
    let auth = Arc::new(AuthService::new(pool.clone(), secret).unwrap());
    let app = pacs_web::clinical_routes(pacs_web::WebState::new(pool.clone()), auth);
    let bearer = format!("Bearer {admin_token}");

    // —— 按日 ——（机构时区 Asia/Shanghai = UTC+8：晚间事件会落到次日本地日）
    let response = app
        .clone()
        .oneshot(
            Request::get("/admin/workload?from=2026-08-01&to=2026-08-10&group_by=day")
                .header(header::AUTHORIZATION, &bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_json(response).await;

    // 08-01：书写 R1+R3（UTC 上午 = 上海当天）；无签发（R1 签于 20:00 UTC = 上海 08-02 04:00）
    let day1 = group(&body, "2026-08-01");
    assert_eq!(day1["written"], 2, "08-01 应含 R1+R3:{body}");
    assert_eq!(day1["signed"], 0, "R1 签发按上海时区已跨到 08-02:{body}");
    assert!(
        day1["avg_hours"].is_null(),
        "08-01 无签发,平均耗时应为 null"
    );

    // 08-02：书写 R2 + R5（UTC 17:00 → 上海 01:00 跨日）= 2；签发 R1 = 1；
    // 退回 1（R3 退回 09:00 UTC = 上海 17:00）；avg 11h（R1 当天签发）
    let day2 = group(&body, "2026-08-02");
    assert_eq!(
        day2["written"], 2,
        "UTC 晚间创建的 R5 应按机构时区计入 08-02:{body}"
    );
    assert_eq!(day2["signed"], 1, "R1 按上海时区记到 08-02:{body}");
    assert_eq!(day2["rejected"], 1, "R3 退回事件在上海 08-02:{body}");
    assert!(approx(day2["avg_hours"].as_f64().unwrap(), 11.0), "{body}");

    // 08-03：签发 R2+R3（21/22 点 UTC = 上海次日凌晨）；审核通过 2；avg = (12+11+36)/3
    let day3 = group(&body, "2026-08-03");
    assert_eq!(day3["signed"], 2, "R2/R3 签发按上海时区在 08-03:{body}");
    assert_eq!(
        day3["reviewed"], 2,
        "R2/R3 通过事件按上海时区在 08-03:{body}"
    );
    assert!(
        approx(day3["avg_hours"].as_f64().unwrap(), 59.0 / 3.0),
        "{body}"
    );

    // —— 按机构 —— v0.3 租户边界下只有本机构一组，指标等于合计
    let response = app
        .oneshot(
            Request::get("/admin/workload?from=2026-08-01&to=2026-08-10&group_by=institution")
                .header(header::AUTHORIZATION, &bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_json(response).await;
    let groups = body["groups"].as_array().unwrap();
    assert_eq!(groups.len(), 1, "租户边界下按机构分组应只有本机构:{body}");
    assert_eq!(groups[0]["group"], "工作量测试机构");
    assert_eq!(groups[0]["written"], 5);
    assert_eq!(groups[0]["signed"], 3);
    let total = &body["total"];
    assert_eq!(total["written"], 5);
    assert_eq!(total["signed"], 3);
}

/// 筛选：user_id 只看某人、institution_id 跨机构返回空、时间窗收窄生效。
#[tokio::test]
async fn workload_filters_user_institution_and_window() {
    let Some(pool) = pool().await else { return };
    let institution_id = workload_institution(&pool, "workload-filter").await;
    let (_admin_id, doc_a, _doc_b) = seed(&pool, institution_id).await;
    let other = workload_institution(&pool, "workload-filter-other").await;
    let secret = b"workload-filter-secret-32-byte!x";
    let (admin_token, _) = token(&pool, secret, "wl-fl-admin", Role::Admin, institution_id).await;
    let auth = Arc::new(AuthService::new(pool.clone(), secret).unwrap());
    let app = pacs_web::clinical_routes(pacs_web::WebState::new(pool.clone()), auth);
    let bearer = format!("Bearer {admin_token}");

    // user_id = doc_a：只有王医师一组；合计=该医生指标
    let response = app
        .clone()
        .oneshot(
            Request::get(format!(
                "/admin/workload?from=2026-08-01&to=2026-08-10&user_id={doc_a}"
            ))
            .header(header::AUTHORIZATION, &bearer)
            .body(Body::empty())
            .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_json(response).await;
    let groups = body["groups"].as_array().unwrap();
    assert_eq!(groups.len(), 1, "user_id 筛选应只剩一人:{body}");
    assert_eq!(groups[0]["group"], "王医师");
    assert_eq!(groups[0]["written"], 4);
    assert_eq!(groups[0]["signed"], 1);
    assert_eq!(body["total"]["written"], 4);
    assert_eq!(body["total"]["signed"], 1);

    // institution_id = 其它机构 → 空结果（管理员不能跨机构看工作量，与 audit 口径一致）
    let response = app
        .clone()
        .oneshot(
            Request::get(format!(
                "/admin/workload?from=2026-08-01&to=2026-08-10&institution_id={other}"
            ))
            .header(header::AUTHORIZATION, &bearer)
            .body(Body::empty())
            .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_json(response).await;
    assert_eq!(
        body["groups"].as_array().unwrap().len(),
        0,
        "跨机构应空:{body}"
    );
    assert_eq!(body["total"]["written"], 0);

    // institution_id = 本机构 → 与不传一致
    let response = app
        .clone()
        .oneshot(
            Request::get(format!(
                "/admin/workload?from=2026-08-01&to=2026-08-10&institution_id={institution_id}"
            ))
            .header(header::AUTHORIZATION, &bearer)
            .body(Body::empty())
            .unwrap(),
        )
        .await
        .unwrap();
    let body = response_json(response).await;
    assert_eq!(body["groups"].as_array().unwrap().len(), 3, "{body}");

    // 时间窗收窄 from=08-02 to=08-03（含整天，边界 [08-02, 08-04) UTC）：
    // 书写只剩 R2；签发 R2+R3（08-02 21:00/22:00 UTC）；审核决策全在窗内
    let response = app
        .oneshot(
            Request::get("/admin/workload?from=2026-08-02&to=2026-08-03&group_by=doctor")
                .header(header::AUTHORIZATION, &bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_json(response).await;
    let total = &body["total"];
    assert_eq!(total["written"], 1, "窗内应只剩 R2:{body}");
    assert_eq!(total["signed"], 2, "窗内签发 R2+R3(均为审核人签发):{body}");
    assert_eq!(total["reviewed"], 2, "R2/R3 的通过事件都在 08-02:{body}");
    assert_eq!(total["rejected"], 1);
    let a = group(&body, "王医师");
    assert_eq!(a["written"], 1);
    assert_eq!(
        a["signed"], 0,
        "窗内签发均记给审核人,王医师签发数为 0:{body}"
    );
}

/// 非法参数：from 非日期、group_by 非法 → 400。
#[tokio::test]
async fn workload_rejects_bad_params() {
    let Some(pool) = pool().await else { return };
    let institution_id = workload_institution(&pool, "workload-bad").await;
    let secret = b"workload-bad-secret-32-byte!!!xx";
    let (admin_token, _) = token(&pool, secret, "wl-bad-admin", Role::Admin, institution_id).await;
    let auth = Arc::new(AuthService::new(pool.clone(), secret).unwrap());
    let app = pacs_web::clinical_routes(pacs_web::WebState::new(pool.clone()), auth);
    let bearer = format!("Bearer {admin_token}");

    let response = app
        .clone()
        .oneshot(
            Request::get("/admin/workload?from=not-a-date&to=2026-08-10")
                .header(header::AUTHORIZATION, &bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        response.status(),
        StatusCode::BAD_REQUEST,
        "非法 from 应 400"
    );

    let response = app
        .clone()
        .oneshot(
            Request::get("/admin/workload?from=2026-08-01&to=2026-08-10&group_by=month")
                .header(header::AUTHORIZATION, &bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        response.status(),
        StatusCode::BAD_REQUEST,
        "非法 group_by 应 400"
    );

    // 缺省参数：from/to 缺省近 30 天、group_by 缺省 doctor（无参数也能 200，响应形状完整）
    let response = app
        .oneshot(
            Request::get("/admin/workload")
                .header(header::AUTHORIZATION, &bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_json(response).await;
    assert!(body["groups"].is_array(), "{body}");
    assert!(body["total"]["written"].is_number(), "{body}");
}
