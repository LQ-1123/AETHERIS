//! v0.5 Phase 1 Web API boundaries: Study QC visibility and report return races.

use std::sync::{Arc, OnceLock};

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode, header};
use axum::response::Response;
use chrono::Utc;
use pacs_auth::{AccessTokenCodec, AuthService, Role};
use serde_json::{Value, json};
use sqlx::migrate::MigrateDatabase;
use sqlx::{PgPool, Postgres};
use tokio::sync::Mutex;
use tower::ServiceExt;
use uuid::Uuid;

static DB_SETUP: OnceLock<Mutex<()>> = OnceLock::new();

async fn pool() -> Option<PgPool> {
    dotenvy::dotenv().ok();
    let Ok(url) = std::env::var("PACS_TEST_DATABASE_URL") else {
        assert!(
            std::env::var_os("CI").is_none(),
            "CI must set PACS_TEST_DATABASE_URL"
        );
        eprintln!("\n>>> skipping Phase 1 Web API tests: PACS_TEST_DATABASE_URL is unset\n");
        return None;
    };
    let slot = DB_SETUP.get_or_init(|| Mutex::new(()));
    let _guard = slot.lock().await;
    if !Postgres::database_exists(&url).await.unwrap_or(false) {
        Postgres::create_database(&url)
            .await
            .expect("test database should be creatable");
    }
    let setup_pool = pacs_db::connect(&url)
        .await
        .expect("test database should be reachable");
    pacs_db::migrate(&setup_pool)
        .await
        .expect("migrations should apply");
    drop(setup_pool);
    drop(_guard);
    pacs_db::connect(&url).await.ok()
}

#[derive(Clone)]
struct Actor {
    id: i64,
    bearer: String,
}

struct Fixture {
    pool: PgPool,
    app: Router,
    institution_id: i64,
    admin: Actor,
    author: Actor,
    technician: Actor,
    viewer: Actor,
    reviewer: Actor,
    other_reviewer: Actor,
    outsider: Actor,
    study_uid: String,
    series_uid: String,
    series_id: i64,
    device_id: Uuid,
}

async fn insert_actor(
    pool: &PgPool,
    codec: &AccessTokenCodec,
    institution_id: i64,
    role: Role,
    prefix: &str,
    suffix: Uuid,
) -> Actor {
    let username = format!("{prefix}-{suffix}");
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO users(institution_id,username,password_hash,role)\
         VALUES($1,$2,'unused',$3) RETURNING id",
    )
    .bind(institution_id)
    .bind(&username)
    .bind(role.as_str())
    .fetch_one(pool)
    .await
    .unwrap();
    let token = codec
        .issue(id, institution_id, &username, role, Utc::now())
        .unwrap();
    Actor {
        id,
        bearer: format!("Bearer {token}"),
    }
}

async fn fixture(pool: PgPool, secret: &[u8]) -> Fixture {
    let suffix = Uuid::new_v4();
    let numeric = suffix
        .to_string()
        .chars()
        .filter(char::is_ascii_digit)
        .collect::<String>();
    let institution_id: i64 =
        sqlx::query_scalar("INSERT INTO institutions(code,name) VALUES($1,$2) RETURNING id")
            .bind(format!("phase1-{suffix}"))
            .bind("Phase 1 API test institution")
            .fetch_one(&pool)
            .await
            .unwrap();
    let codec = AccessTokenCodec::new(secret).unwrap();
    let admin = insert_actor(
        &pool,
        &codec,
        institution_id,
        Role::Admin,
        "phase1-admin",
        suffix,
    )
    .await;
    let author = insert_actor(
        &pool,
        &codec,
        institution_id,
        Role::Radiologist,
        "phase1-author",
        suffix,
    )
    .await;
    let technician = insert_actor(
        &pool,
        &codec,
        institution_id,
        Role::Technician,
        "phase1-tech",
        suffix,
    )
    .await;
    let viewer = insert_actor(
        &pool,
        &codec,
        institution_id,
        Role::Viewer,
        "phase1-viewer",
        suffix,
    )
    .await;
    let reviewer = insert_actor(
        &pool,
        &codec,
        institution_id,
        Role::Radiologist,
        "phase1-reviewer",
        suffix,
    )
    .await;
    let other_reviewer = insert_actor(
        &pool,
        &codec,
        institution_id,
        Role::Radiologist,
        "phase1-reviewer2",
        suffix,
    )
    .await;
    let outsider = insert_actor(
        &pool,
        &codec,
        institution_id,
        Role::Radiologist,
        "phase1-outsider",
        suffix,
    )
    .await;

    let device_id = Uuid::new_v4();
    let ae_suffix = suffix.to_string().replace('-', "").to_uppercase();
    sqlx::query(
        r#"INSERT INTO dicom_devices
           (id,institution_id,name,calling_ae_title,source_ip,status,approved_by,approved_at)
           VALUES($1,$2,'Phase 1 CT',$3,'127.0.0.31','active',$4,now())"#,
    )
    .bind(device_id)
    .bind(institution_id)
    .bind(format!("P1{}", &ae_suffix[..8]))
    .bind(admin.id)
    .execute(&pool)
    .await
    .unwrap();

    let patient_id: i64 = sqlx::query_scalar(
        "INSERT INTO patients(institution_id,patient_id,name) VALUES($1,$2,'Phase 1 patient') RETURNING id",
    )
    .bind(institution_id)
    .bind(format!("P1-{suffix}"))
    .fetch_one(&pool)
    .await
    .unwrap();
    let study_uid = format!("1.2.826.0.1.3680043.9.7951.{numeric}");
    let study_id: i64 = sqlx::query_scalar(
        r#"INSERT INTO studies
           (institution_id,patient_fk,study_instance_uid,modalities,number_of_series,number_of_instances)
           VALUES($1,$2,$3,ARRAY['CT'],1,1) RETURNING id"#,
    )
    .bind(institution_id)
    .bind(patient_id)
    .bind(&study_uid)
    .fetch_one(&pool)
    .await
    .unwrap();
    let series_uid = format!("1.2.826.0.1.3680043.9.7952.{numeric}");
    let series_id: i64 = sqlx::query_scalar(
        r#"INSERT INTO series
           (study_fk,series_instance_uid,modality,number_of_instances,source_device_fk,source_status)
           VALUES($1,$2,'CT',1,$3,'trusted') RETURNING id"#,
    )
    .bind(study_id)
    .bind(&series_uid)
    .bind(device_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query(
        r#"INSERT INTO instances
           (series_fk,sop_instance_uid,transfer_syntax_uid,storage_path,file_size,file_sha256,
            logical_instance_id)
           VALUES($1,$2,'1.2.840.10008.1.2.1','phase1/test.dcm',1,'\x00',gen_random_uuid())"#,
    )
    .bind(series_id)
    .bind(format!("1.2.826.0.1.3680043.9.7953.{numeric}"))
    .execute(&pool)
    .await
    .unwrap();

    for actor in [&author, &viewer, &reviewer, &other_reviewer] {
        sqlx::query(
            "INSERT INTO user_device_grants(user_fk,device_fk,granted_by) VALUES($1,$2,$3)",
        )
        .bind(actor.id)
        .bind(device_id)
        .bind(admin.id)
        .execute(&pool)
        .await
        .unwrap();
    }
    for actor in [&author, &reviewer, &other_reviewer] {
        sqlx::query(
            "INSERT INTO user_permission_grants(user_fk,permission,granted_by)\
             VALUES($1,'review_report',$2)",
        )
        .bind(actor.id)
        .bind(admin.id)
        .execute(&pool)
        .await
        .unwrap();
    }

    let auth = Arc::new(AuthService::new(pool.clone(), secret).unwrap());
    let app = pacs_web::clinical_routes(pacs_web::WebState::new(pool.clone()), auth);
    Fixture {
        pool,
        app,
        institution_id,
        admin,
        author,
        technician,
        viewer,
        reviewer,
        other_reviewer,
        outsider,
        study_uid,
        series_uid,
        series_id,
        device_id,
    }
}

fn get(path: impl AsRef<str>, actor: &Actor) -> Request<Body> {
    Request::get(path.as_ref())
        .header(header::AUTHORIZATION, &actor.bearer)
        .body(Body::empty())
        .unwrap()
}

fn json_request(method: &str, path: impl AsRef<str>, actor: &Actor, body: Value) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(path.as_ref())
        .header(header::AUTHORIZATION, &actor.bearer)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

async fn response_json(response: Response) -> Value {
    serde_json::from_slice(&to_bytes(response.into_body(), 1024 * 1024).await.unwrap()).unwrap()
}

async fn assert_error(response: Response, status: StatusCode, code: &str) {
    let actual = response.status();
    let body = response_json(response).await;
    assert_eq!(actual, status, "unexpected response body: {body}");
    assert_eq!(body["error"]["code"], code, "unexpected error body: {body}");
}

async fn insert_under_review_report(fixture: &Fixture) -> Uuid {
    let report_id = Uuid::new_v4();
    sqlx::query(
        r#"INSERT INTO diagnostic_reports
           (id,institution_id,study_fk,author_fk,status,findings,impression,revision,
            submitted_at,reviewer_fk)
           SELECT $1,$2,st.id,$3,'under_review','Initial findings','Initial impression',3,
                  now(),$4
           FROM studies st WHERE st.institution_id=$2 AND st.study_instance_uid=$5"#,
    )
    .bind(report_id)
    .bind(fixture.institution_id)
    .bind(fixture.author.id)
    .bind(fixture.reviewer.id)
    .bind(&fixture.study_uid)
    .execute(&fixture.pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO diagnostic_report_series(report_fk,series_fk) VALUES($1,$2)")
        .bind(report_id)
        .bind(fixture.series_id)
        .execute(&fixture.pool)
        .await
        .unwrap();
    sqlx::query(
        r#"INSERT INTO report_review_events(report_fk,actor_fk,action)
           VALUES($1,$2,'submitted'),($1,$3,'review_started')"#,
    )
    .bind(report_id)
    .bind(fixture.author.id)
    .bind(fixture.reviewer.id)
    .execute(&fixture.pool)
    .await
    .unwrap();
    report_id
}

async fn insert_second_device_series(fixture: &Fixture) -> (Uuid, i64) {
    let device_id = Uuid::new_v4();
    let suffix = Uuid::new_v4().to_string().replace('-', "");
    let ae_title = format!("P2{}", &suffix[..8]);
    sqlx::query(
        r#"INSERT INTO dicom_devices
           (id,institution_id,name,calling_ae_title,source_ip,status,approved_by,approved_at)
           VALUES($1,$2,'Phase 1 CT B',$3,'127.0.0.32','active',$4,now())"#,
    )
    .bind(device_id)
    .bind(fixture.institution_id)
    .bind(ae_title)
    .bind(fixture.admin.id)
    .execute(&fixture.pool)
    .await
    .unwrap();
    let study_id: i64 = sqlx::query_scalar(
        "SELECT id FROM studies WHERE institution_id=$1 AND study_instance_uid=$2",
    )
    .bind(fixture.institution_id)
    .bind(&fixture.study_uid)
    .fetch_one(&fixture.pool)
    .await
    .unwrap();
    let series_id: i64 = sqlx::query_scalar(
        r#"INSERT INTO series
           (study_fk,series_instance_uid,modality,number_of_instances,source_device_fk,source_status)
           VALUES($1,$2,'CT',1,$3,'trusted') RETURNING id"#,
    )
    .bind(study_id)
    .bind(format!("1.2.826.0.1.3680043.9.7954.{suffix}"))
    .bind(device_id)
    .fetch_one(&fixture.pool)
    .await
    .unwrap();
    (device_id, series_id)
}

#[tokio::test]
async fn qc_api_enforces_roles_transitions_revision_and_direct_uid_visibility() {
    let Some(pool) = pool().await else { return };
    let fixture = fixture(pool, b"phase1-qc-test-secret-at-least-32").await;

    for actor in [&fixture.admin, &fixture.technician] {
        let response = fixture
            .app
            .clone()
            .oneshot(get("/study-qc", actor))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
    }
    for actor in [&fixture.author, &fixture.viewer] {
        let response = fixture
            .app
            .clone()
            .oneshot(get("/study-qc", actor))
            .await
            .unwrap();
        assert_error(
            response,
            StatusCode::FORBIDDEN,
            "view_abnormal_studies_required",
        )
        .await;
    }

    for actor in [&fixture.author, &fixture.viewer] {
        let response = fixture
            .app
            .clone()
            .oneshot(json_request(
                "PUT",
                format!("/studies/{}/qc", fixture.study_uid),
                actor,
                json!({
                    "revision": 0,
                    "status": "qc_failed",
                    "error_type": "missing_series",
                    "comment": "Thin slices are missing"
                }),
            ))
            .await
            .unwrap();
        assert_error(response, StatusCode::FORBIDDEN, "technician_required").await;
    }

    let failed = fixture
        .app
        .clone()
        .oneshot(json_request(
            "PUT",
            format!("/studies/{}/qc", fixture.study_uid),
            &fixture.technician,
            json!({
                "revision": 0,
                "status": "qc_failed",
                "error_type": "missing_series",
                "comment": "Thin slices are missing"
            }),
        ))
        .await
        .unwrap();
    assert_eq!(failed.status(), StatusCode::OK);
    let failed = response_json(failed).await;
    assert_eq!(failed["status"], "qc_failed");
    assert_eq!(failed["revision"], 1);

    let denied_create = fixture
        .app
        .clone()
        .oneshot(json_request(
            "POST",
            "/reports",
            &fixture.author,
            json!({
                "study_uid": &fixture.study_uid,
                "covered_series_uids": [&fixture.series_uid]
            }),
        ))
        .await
        .unwrap();
    assert_eq!(
        denied_create.status(),
        StatusCode::NOT_FOUND,
        "明确异常 Study 不能通过直接报告创建入口绕过 QC"
    );

    let hidden = fixture
        .app
        .clone()
        .oneshot(get(
            format!("/studies/{}/clinical-context", fixture.study_uid),
            &fixture.author,
        ))
        .await
        .unwrap();
    assert_eq!(
        hidden.status(),
        StatusCode::NOT_FOUND,
        "a known abnormal Study UID must not bypass the server-side QC gate"
    );

    let illegal = fixture
        .app
        .clone()
        .oneshot(json_request(
            "PUT",
            format!("/studies/{}/qc", fixture.study_uid),
            &fixture.technician,
            json!({"revision": 1, "status": "qc_passed"}),
        ))
        .await
        .unwrap();
    assert_error(illegal, StatusCode::CONFLICT, "state_conflict").await;

    let waiting = fixture
        .app
        .clone()
        .oneshot(json_request(
            "PUT",
            format!("/studies/{}/qc", fixture.study_uid),
            &fixture.technician,
            json!({
                "revision": 1,
                "status": "waiting_resend",
                "error_type": "missing_series",
                "comment": "Resend requested"
            }),
        ))
        .await
        .unwrap();
    assert_eq!(waiting.status(), StatusCode::OK);
    assert_eq!(response_json(waiting).await["revision"], 2);

    let stale = fixture
        .app
        .clone()
        .oneshot(json_request(
            "PUT",
            format!("/studies/{}/qc", fixture.study_uid),
            &fixture.technician,
            json!({
                "revision": 1,
                "status": "waiting_resend",
                "error_type": "missing_series",
                "comment": "Stale retry"
            }),
        ))
        .await
        .unwrap();
    assert_error(stale, StatusCode::CONFLICT, "state_conflict").await;

    let admin_reopened = fixture
        .app
        .clone()
        .oneshot(json_request(
            "PUT",
            format!("/studies/{}/qc", fixture.study_uid),
            &fixture.admin,
            json!({"revision": 2, "status": "qc_pending", "comment": "Admin reopened"}),
        ))
        .await
        .unwrap();
    assert_eq!(admin_reopened.status(), StatusCode::OK);

    let abnormal_again = fixture
        .app
        .clone()
        .oneshot(json_request(
            "PUT",
            format!("/studies/{}/qc", fixture.study_uid),
            &fixture.technician,
            json!({
                "revision": 3,
                "status": "qc_failed",
                "error_type": "motion",
                "comment": "Motion artifact"
            }),
        ))
        .await
        .unwrap();
    assert_eq!(abnormal_again.status(), StatusCode::OK);

    sqlx::query(
        "INSERT INTO user_permission_grants(user_fk,permission,granted_by)\
         VALUES($1,'view_abnormal_studies',$2)",
    )
    .bind(fixture.author.id)
    .bind(fixture.admin.id)
    .execute(&fixture.pool)
    .await
    .unwrap();
    let visible = fixture
        .app
        .clone()
        .oneshot(get(
            format!("/studies/{}/clinical-context", fixture.study_uid),
            &fixture.author,
        ))
        .await
        .unwrap();
    assert_eq!(visible.status(), StatusCode::OK);

    sqlx::query(
        "INSERT INTO user_permission_grants(user_fk,permission,granted_by)\
         VALUES($1,'view_abnormal_studies',$2)",
    )
    .bind(fixture.outsider.id)
    .bind(fixture.admin.id)
    .execute(&fixture.pool)
    .await
    .unwrap();
    let still_hidden = fixture
        .app
        .clone()
        .oneshot(get(
            format!("/studies/{}/clinical-context", fixture.study_uid),
            &fixture.outsider,
        ))
        .await
        .unwrap();
    assert_eq!(
        still_hidden.status(),
        StatusCode::NOT_FOUND,
        "abnormal visibility must not bypass the normal device grant"
    );

    assert_ne!(fixture.device_id, Uuid::nil());
}

#[tokio::test]
async fn qc_creation_allows_only_one_same_revision_winner() {
    let Some(pool) = pool().await else { return };
    let fixture = fixture(pool, b"phase1-qc-concurrency-secret-at-least-32").await;
    let path = format!("/studies/{}/qc", fixture.study_uid);
    let first = json_request(
        "PUT",
        &path,
        &fixture.technician,
        json!({"revision": 0, "status": "qc_pending"}),
    );
    let second = json_request(
        "PUT",
        &path,
        &fixture.admin,
        json!({"revision": 0, "status": "qc_pending"}),
    );
    let (first, second) = tokio::join!(
        fixture.app.clone().oneshot(first),
        fixture.app.clone().oneshot(second)
    );
    let statuses = [first.unwrap().status(), second.unwrap().status()];
    assert_eq!(
        statuses
            .iter()
            .filter(|status| **status == StatusCode::OK)
            .count(),
        1,
        "同一 revision 创建 QC 记录必须只有一个成功者: {statuses:?}"
    );
    assert_eq!(
        statuses
            .iter()
            .filter(|status| **status == StatusCode::CONFLICT)
            .count(),
        1,
        "并发失败者必须得到 409: {statuses:?}"
    );
    let (revision, event_count): (i32, i64) = sqlx::query_as(
        "SELECT q.revision,(SELECT count(*) FROM study_qc_events e WHERE e.study_qc_fk=q.id)
         FROM study_qc q JOIN studies st ON st.id=q.study_fk
         WHERE q.institution_id=$1 AND st.study_instance_uid=$2",
    )
    .bind(fixture.institution_id)
    .bind(&fixture.study_uid)
    .fetch_one(&fixture.pool)
    .await
    .unwrap();
    assert_eq!(revision, 1);
    assert_eq!(event_count, 1, "并发创建不得产生重复 QC 事件");
}

#[tokio::test]
async fn report_return_and_approve_enforce_assignee_revision_and_single_winner() {
    let Some(pool) = pool().await else { return };
    let fixture = fixture(pool, b"phase1-review-race-secret-at-least-32").await;
    let report_id = insert_under_review_report(&fixture).await;
    let path = format!("/reports/{report_id}/review/return");

    let empty_reason = fixture
        .app
        .clone()
        .oneshot(json_request(
            "POST",
            &path,
            &fixture.reviewer,
            json!({"revision": 3, "reason": "   "}),
        ))
        .await
        .unwrap();
    assert_error(
        empty_reason,
        StatusCode::UNPROCESSABLE_ENTITY,
        "validation_failed",
    )
    .await;

    for actor in [&fixture.author, &fixture.other_reviewer] {
        let denied = fixture
            .app
            .clone()
            .oneshot(json_request(
                "POST",
                &path,
                actor,
                json!({"revision": 3, "reason": "Not the assigned reviewer"}),
            ))
            .await
            .unwrap();
        assert_error(denied, StatusCode::CONFLICT, "state_conflict").await;
    }

    let stale = fixture
        .app
        .clone()
        .oneshot(json_request(
            "POST",
            &path,
            &fixture.reviewer,
            json!({"revision": 2, "reason": "Stale reviewer window"}),
        ))
        .await
        .unwrap();
    assert_error(stale, StatusCode::CONFLICT, "state_conflict").await;

    let return_request = json_request(
        "POST",
        &path,
        &fixture.reviewer,
        json!({"revision": 3, "reason": "Please clarify the comparison"}),
    );
    let approve_request = json_request(
        "POST",
        format!("/reports/{report_id}/review/approve"),
        &fixture.reviewer,
        json!({"revision": 3, "modified": false, "review_comment": "Approved"}),
    );
    let (returned, approved) = tokio::join!(
        fixture.app.clone().oneshot(return_request),
        fixture.app.clone().oneshot(approve_request)
    );
    let returned = returned.unwrap();
    let approved = approved.unwrap();
    let statuses = [returned.status(), approved.status()];
    assert_eq!(
        statuses
            .iter()
            .filter(|status| **status == StatusCode::NO_CONTENT)
            .count(),
        1,
        "return and approve must have exactly one winner: {statuses:?}"
    );
    assert_eq!(
        statuses
            .iter()
            .filter(|status| **status == StatusCode::CONFLICT)
            .count(),
        1,
        "the losing terminal action must map to 409: {statuses:?}"
    );

    let (status, revision): (String, i32) =
        sqlx::query_as("SELECT status,revision FROM diagnostic_reports WHERE id=$1")
            .bind(report_id)
            .fetch_one(&fixture.pool)
            .await
            .unwrap();
    assert!(matches!(status.as_str(), "returned" | "signed"));
    assert_eq!(revision, 4);
    let terminal_events: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM report_review_events
         WHERE report_fk=$1 AND action IN ('returned','approved')",
    )
    .bind(report_id)
    .fetch_one(&fixture.pool)
    .await
    .unwrap();
    assert_eq!(
        terminal_events, 1,
        "only the winning terminal event may commit"
    );
}

#[tokio::test]
async fn returned_report_must_be_edited_before_resubmission() {
    let Some(pool) = pool().await else { return };
    let fixture = fixture(pool, b"phase1-return-edit-secret-at-least-32").await;
    let report_id = insert_under_review_report(&fixture).await;

    let returned = fixture
        .app
        .clone()
        .oneshot(json_request(
            "POST",
            format!("/reports/{report_id}/review/return"),
            &fixture.reviewer,
            json!({"revision": 3, "reason": "Add comparison details"}),
        ))
        .await
        .unwrap();
    assert_eq!(returned.status(), StatusCode::NO_CONTENT);

    let direct_resubmit = fixture
        .app
        .clone()
        .oneshot(json_request(
            "POST",
            format!("/reports/{report_id}/submit"),
            &fixture.author,
            json!({"revision": 4}),
        ))
        .await
        .unwrap();
    assert_error(direct_resubmit, StatusCode::CONFLICT, "state_conflict").await;

    let edited = fixture
        .app
        .clone()
        .oneshot(json_request(
            "PUT",
            format!("/reports/{report_id}/draft"),
            &fixture.author,
            json!({
                "revision": 4,
                "findings": "Updated findings with prior-study comparison",
                "impression": "Updated impression",
                "is_positive": false
            }),
        ))
        .await
        .unwrap();
    assert_eq!(edited.status(), StatusCode::OK);
    let edited = response_json(edited).await;
    assert_eq!(edited["revision"], 5);

    let resubmitted = fixture
        .app
        .clone()
        .oneshot(json_request(
            "POST",
            format!("/reports/{report_id}/submit"),
            &fixture.author,
            json!({"revision": 5}),
        ))
        .await
        .unwrap();
    assert_eq!(resubmitted.status(), StatusCode::NO_CONTENT);
    let state: (String, i32) =
        sqlx::query_as("SELECT status,revision FROM diagnostic_reports WHERE id=$1")
            .bind(report_id)
            .fetch_one(&fixture.pool)
            .await
            .unwrap();
    assert_eq!(state, ("submitted".to_owned(), 6));
}

#[tokio::test]
async fn assigned_reviewer_can_return_after_qc_failure_but_not_bypass_device_scope() {
    let Some(pool) = pool().await else { return };
    let fixture = fixture(pool, b"phase1-report-admission-secret-at-least-32").await;
    let report_id = insert_under_review_report(&fixture).await;

    let failed = fixture
        .app
        .clone()
        .oneshot(json_request(
            "PUT",
            format!("/studies/{}/qc", fixture.study_uid),
            &fixture.technician,
            json!({
                "revision": 0,
                "status": "qc_failed",
                "error_type": "incomplete",
                "comment": "QC failed after review started"
            }),
        ))
        .await
        .unwrap();
    assert_eq!(failed.status(), StatusCode::OK);

    let returned = fixture
        .app
        .clone()
        .oneshot(json_request(
            "POST",
            format!("/reports/{report_id}/review/return"),
            &fixture.reviewer,
            json!({"revision": 3, "reason": "Return despite later QC failure"}),
        ))
        .await
        .unwrap();
    assert_eq!(
        returned.status(),
        StatusCode::NO_CONTENT,
        "return must remain available to the assigned reviewer after QC becomes abnormal"
    );

    sqlx::query("DELETE FROM diagnostic_reports WHERE id=$1")
        .bind(report_id)
        .execute(&fixture.pool)
        .await
        .unwrap();
    let report_id = insert_under_review_report(&fixture).await;
    let (device_b, _series_b) = insert_second_device_series(&fixture).await;
    sqlx::query("DELETE FROM user_device_grants WHERE user_fk=$1 AND device_fk=$2")
        .bind(fixture.reviewer.id)
        .bind(fixture.device_id)
        .execute(&fixture.pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO user_device_grants(user_fk,device_fk,granted_by) VALUES($1,$2,$3)")
        .bind(fixture.reviewer.id)
        .bind(device_b)
        .bind(fixture.admin.id)
        .execute(&fixture.pool)
        .await
        .unwrap();

    let reports = fixture
        .app
        .clone()
        .oneshot(get(
            format!("/reports?study_uid={}", fixture.study_uid),
            &fixture.reviewer,
        ))
        .await
        .unwrap();
    assert_eq!(reports.status(), StatusCode::OK);
    assert!(response_json(reports).await.as_array().unwrap().is_empty());

    let approve = fixture
        .app
        .clone()
        .oneshot(json_request(
            "POST",
            format!("/reports/{report_id}/review/approve"),
            &fixture.reviewer,
            json!({"revision": 3, "modified": false}),
        ))
        .await
        .unwrap();
    assert_eq!(
        approve.status(),
        StatusCode::NOT_FOUND,
        "reviewer with only same-Study device B must not approve a report covering A"
    );

    let returned = fixture
        .app
        .clone()
        .oneshot(json_request(
            "POST",
            format!("/reports/{report_id}/review/return"),
            &fixture.reviewer,
            json!({"revision": 3, "reason": "No access to covered device A"}),
        ))
        .await
        .unwrap();
    assert_error(returned, StatusCode::CONFLICT, "state_conflict").await;

    let (status, revision): (String, i32) =
        sqlx::query_as("SELECT status,revision FROM diagnostic_reports WHERE id=$1")
            .bind(report_id)
            .fetch_one(&fixture.pool)
            .await
            .unwrap();
    assert_eq!(status, "under_review");
    assert_eq!(revision, 3);
}
