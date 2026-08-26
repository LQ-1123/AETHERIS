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

/// 建库/迁移串行化（两个测试并发跑时避免同时建库），连接池则每个测试自建——
/// PgPool 不能跨 tokio runtime 共享（前一个测试的 runtime 关停后池不可用）。
static DB_SETUP: OnceLock<Mutex<()>> = OnceLock::new();

async fn pool() -> Option<PgPool> {
    dotenvy::dotenv().ok();
    let Ok(url) = std::env::var("PACS_TEST_DATABASE_URL") else {
        assert!(
            std::env::var_os("CI").is_none(),
            "CI 必须设置 PACS_TEST_DATABASE_URL"
        );
        eprintln!("\n>>> 跳过报告模板 API 测试: 未设置 PACS_TEST_DATABASE_URL\n");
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

async fn radiologist_token(pool: &PgPool, secret: &[u8], prefix: &str) -> (String, i64) {
    let suffix = Uuid::new_v4();
    let username = format!("{prefix}-{suffix}");
    let user_id: i64 = sqlx::query_scalar(
        "INSERT INTO users (institution_id, username, password_hash, role)
         VALUES (1, $1, 'unused', 'radiologist') RETURNING id",
    )
    .bind(&username)
    .fetch_one(pool)
    .await
    .unwrap();
    let codec = AccessTokenCodec::new(secret).unwrap();
    let token = codec
        .issue(user_id, 1, &username, Role::Radiologist, Utc::now())
        .unwrap();
    (token, user_id)
}

async fn admin_token(pool: &PgPool, secret: &[u8], prefix: &str) -> (String, i64) {
    let suffix = Uuid::new_v4();
    let username = format!("{prefix}-{suffix}");
    let user_id: i64 = sqlx::query_scalar(
        "INSERT INTO users (institution_id, username, password_hash, role)
         VALUES (1, $1, 'unused', 'admin') RETURNING id",
    )
    .bind(&username)
    .fetch_one(pool)
    .await
    .unwrap();
    let codec = AccessTokenCodec::new(secret).unwrap();
    let token = codec
        .issue(user_id, 1, &username, Role::Admin, Utc::now())
        .unwrap();
    (token, user_id)
}

#[tokio::test]
async fn report_templates_are_seeded_and_filterable() {
    let Some(pool) = pool().await else { return };
    let secret = b"report-tpl-test-secret-at-least-32-byte";
    let (token, _user_id) = radiologist_token(&pool, secret, "report-tpl").await;
    let auth = Arc::new(AuthService::new(pool.clone(), secret).unwrap());
    let app = pacs_web::clinical_routes(pacs_web::WebState::new(pool), auth);

    let unauthorized = app
        .clone()
        .oneshot(
            Request::get("/report-templates")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);

    let listed = app
        .clone()
        .oneshot(
            Request::get("/report-templates")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(listed.status(), StatusCode::OK);
    let templates = response_json(listed).await;
    let templates = templates.as_array().expect("应返回模板数组");
    assert!(
        templates.len() >= 25,
        "迁移应内置至少 25 个种子模板，实际 {}",
        templates.len()
    );
    assert!(
        templates
            .iter()
            .filter(|template| template["builtin"].as_bool().unwrap_or(false))
            .count()
            >= 25,
        "至少应保留 25 个内置模板"
    );
    for template in templates {
        assert_eq!(template["structure"]["schema_version"], 1);
        // I5：section.id 固定枚举
        for section in template["structure"]["sections"].as_array().unwrap() {
            let id = section["id"].as_str().expect("section.id 缺失");
            assert!(
                matches!(id, "findings" | "impression" | "recommendation"),
                "非法 section.id: {id}"
            );
            for field in section["fields"].as_array().expect("fields 应为数组") {
                assert!(
                    field.get("default").is_none(),
                    "模板 {} 的字段 {} 不得预设默认值",
                    template["name"],
                    field["id"]
                );
            }
        }
    }

    let expanded_sources = [
        ("CT-颈椎", "50584"),
        ("CT-鼻窦", "50614"),
        ("CT-泌尿系结石", "221"),
        ("MR-颈椎", "50890"),
        ("MR-腰椎", "50592"),
        ("MR-膝关节", "303"),
        ("DR-腹部", "99"),
        ("DR-骨盆", "224"),
        ("DR-肩关节", "50023"),
        ("DR-踝关节", "142"),
        ("CT-腰椎", "50585"),
        ("CT-膝关节", "50833"),
        ("MR-髋关节", "55"),
        ("MR-腕关节", "73"),
        ("MR-踝关节", "41"),
        ("MR-胸椎", "50594"),
        ("DR-腰椎", "156"),
        ("DR-膝关节", "152"),
        ("DR-腕关节", "157"),
        ("DR-足部", "148"),
    ];
    for (name, source_id) in expanded_sources {
        let template = templates
            .iter()
            .find(|template| template["name"] == name)
            .unwrap_or_else(|| panic!("应包含扩展模板 {name}"));
        assert_eq!(template["source"]["organization"], "RSNA RadReport");
        assert_eq!(template["source"]["source_id"], source_id);
        assert_eq!(
            template["source"]["selection_design"],
            "explicit_no_default"
        );
        assert_eq!(
            template["source"]["review_status"],
            "needs_local_radiology_review"
        );
        assert!(
            template["structure"]["sections"]
                .as_array()
                .unwrap()
                .iter()
                .find(|section| section["id"] == "findings")
                .unwrap()["fields"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|field| field["kind"] == "choice")
                .count()
                >= 3,
            "扩展模板 {name} 至少应提供 3 个快捷选择字段"
        );
    }
    let chest = templates
        .iter()
        .find(|template| template["name"] == "CT-胸部")
        .expect("应包含 CT-胸部模板");
    assert!(
        chest["version"].as_i64().unwrap_or_default() >= 3,
        "快捷选择模板版本应至少为 v3"
    );
    assert_eq!(
        chest["source"]["selection_design"], "explicit_no_default",
        "快捷选择不得预设正常值"
    );
    let chest_fields = chest["structure"]["sections"]
        .as_array()
        .unwrap()
        .iter()
        .find(|section| section["id"] == "findings")
        .unwrap()["fields"]
        .as_array()
        .unwrap();
    let lung = chest_fields
        .iter()
        .find(|field| field["id"] == "f4")
        .expect("CT-胸部应包含肺实质字段");
    assert_eq!(lung["kind"], "choice");
    assert!(
        lung["options"]
            .as_array()
            .unwrap()
            .iter()
            .any(|option| option["id"] == "nodule" && option["expands"] == true),
        "肺结节应可一键选择并补充描述"
    );

    let ct_only = app
        .clone()
        .oneshot(
            Request::get("/report-templates?modality=CT")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ct_only.status(), StatusCode::OK);
    let ct_only = response_json(ct_only).await;
    for template in ct_only.as_array().unwrap() {
        assert_eq!(template["modality"], "CT");
    }
}

/// I2 派生缓存单向：结构化报告（payload 非空）的草稿更新必须携带 payload，
/// 缺 payload → 422；携带 payload → 200。
#[tokio::test]
async fn structured_draft_update_requires_payload() {
    let Some(pool) = pool().await else { return };
    let secret = b"report-i2-test-secret-at-least-32-byte";
    let (token, user_id) = radiologist_token(&pool, secret, "report-i2").await;
    let auth = Arc::new(AuthService::new(pool.clone(), secret).unwrap());
    let app = pacs_web::clinical_routes(pacs_web::WebState::new(pool.clone()), auth);

    let suffix = Uuid::new_v4();
    let patient_id: i64 = sqlx::query_scalar(
        "INSERT INTO patients (institution_id, patient_id) VALUES (1, $1) RETURNING id",
    )
    .bind(format!("i2-patient-{suffix}"))
    .fetch_one(&pool)
    .await
    .unwrap();
    let study_uid = format!("1.2.826.0.1.3680043.9.7433.{suffix}");
    let study_id: i64 = sqlx::query_scalar(
        "INSERT INTO studies (institution_id, patient_fk, study_instance_uid)
         VALUES (1, $1, $2) RETURNING id",
    )
    .bind(patient_id)
    .bind(&study_uid)
    .fetch_one(&pool)
    .await
    .unwrap();
    let report_id = Uuid::new_v4();
    sqlx::query(
        r#"INSERT INTO diagnostic_reports
           (id,institution_id,study_fk,author_fk,status,findings,impression,template_payload)
           VALUES($1,1,$2,$3,'draft','所见','印象','{"schema_version":1,"sections":[],"values":{}}'::jsonb)"#,
    )
    .bind(report_id)
    .bind(study_id)
    .bind(user_id)
    .execute(&pool)
    .await
    .unwrap();

    let without_payload = app
        .clone()
        .oneshot(
            Request::put(format!("/reports/{report_id}/draft"))
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "revision": 1,
                        "findings": "绕过 payload 直接改文本",
                        "impression": "不应成功",
                        "recommendation": null
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let without_status = without_payload.status();
    let without_body = response_json(without_payload).await;
    assert_eq!(
        without_status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "结构化报告缺 payload 的草稿更新必须 422，实际 {without_status} body={without_body}"
    );

    let with_payload = app
        .clone()
        .oneshot(
            Request::put(format!("/reports/{report_id}/draft"))
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "revision": 1,
                        "findings": "所见（由 payload 渲染）",
                        "impression": "印象",
                        "recommendation": null,
                        "template_payload": {
                            "template_id": Uuid::new_v4(),
                            "template_version": 1,
                            "structure": {
                                "schema_version": 1,
                                "sections": [{
                                    "id": "findings",
                                    "title": "影像所见",
                                    "fields": [{"id":"f1","kind":"text","label":"所见","required":true}]
                                }]
                            },
                            "values": {"findings.f1":"所见（由 payload 渲染）"}
                        }
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(with_payload.status(), StatusCode::OK);
    let report = response_json(with_payload).await;
    assert!(report["template_payload"].is_object());
    assert_eq!(report["findings"], "所见（由 payload 渲染）");
}

#[tokio::test]
async fn admin_template_draft_publish_and_archive_preserve_versions() {
    let Some(pool) = pool().await else { return };
    let secret = b"report-tpl-admin-secret-at-least-32-byte";
    let (token, _admin_id) = admin_token(&pool, secret, "report-tpl-admin").await;
    let auth = Arc::new(AuthService::new(pool.clone(), secret).unwrap());
    let template_id: Uuid = sqlx::query_scalar(
        r#"INSERT INTO report_templates
             (id,institution_id,name,modality,body_part,version,structure,builtin,status,active_version,revision,source)
           SELECT gen_random_uuid(),institution_id,'CT-测试模板','CT','head',version,structure,false,
                  'active',active_version,1,source
           FROM report_templates WHERE institution_id=1 AND modality='CT' AND status='active'
           LIMIT 1 RETURNING id"#,
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query(
        r#"INSERT INTO report_template_versions
             (template_fk,version,name,modality,body_part,structure,source)
           SELECT id,version,name,modality,body_part,structure,source FROM report_templates WHERE id=$1"#,
    )
    .bind(template_id)
    .execute(&pool)
    .await
    .unwrap();
    let app = pacs_web::clinical_routes(pacs_web::WebState::new(pool.clone()), auth);
    let bearer = format!("Bearer {token}");

    let listed = app
        .clone()
        .oneshot(
            Request::get("/report-templates/manage")
                .header(header::AUTHORIZATION, &bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(listed.status(), StatusCode::OK);
    let templates = response_json(listed).await;
    let template = templates
        .as_array()
        .unwrap()
        .iter()
        .find(|value| value["id"] == template_id.to_string())
        .unwrap();
    let template_id = template["id"].as_str().unwrap().to_owned();
    let old_name = template["name"].as_str().unwrap().to_owned();
    let old_version = template["version"].as_i64().unwrap();
    let structure = template["structure"].clone();
    let source = template["source"].clone();

    let invalid_options = app
        .clone()
        .oneshot(
            Request::put(format!("/report-templates/manage/{template_id}"))
                .header(header::AUTHORIZATION, &bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "name": "CT-非法选项测试",
                        "body_part": "head",
                        "structure": {
                            "schema_version": 1,
                            "sections": [{
                                "id": "findings",
                                "title": "影像所见",
                                "fields": [{
                                    "id": "f1",
                                    "kind": "choice",
                                    "label": "测试字段",
                                    "options": [
                                        {"id": "same", "label": "选项一"},
                                        {"id": "same", "label": "选项二"}
                                    ]
                                }]
                            }]
                        },
                        "source": source.clone(),
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(invalid_options.status(), StatusCode::BAD_REQUEST);

    let saved = app
        .clone()
        .oneshot(
            Request::put(format!("/report-templates/manage/{template_id}"))
                .header(header::AUTHORIZATION, &bearer)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "name": "CT-头颅（测试草稿）",
                        "body_part": "head",
                        "structure": structure,
                        "source": source,
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(saved.status(), StatusCode::OK);
    assert_eq!(response_json(saved).await["draft_exists"], true);

    let own_draft = app
        .clone()
        .oneshot(
            Request::get("/report-templates/manage")
                .header(header::AUTHORIZATION, &bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let own_draft = response_json(own_draft).await;
    let own_draft = own_draft
        .as_array()
        .unwrap()
        .iter()
        .find(|value| value["id"] == template_id)
        .unwrap();
    assert_eq!(own_draft["name"], "CT-头颅（测试草稿）");
    assert_eq!(own_draft["draft_exists"], true);

    let (other_token, _other_admin_id) = admin_token(&pool, secret, "report-tpl-other-admin").await;
    let other_bearer = format!("Bearer {other_token}");
    let other_list = app
        .clone()
        .oneshot(
            Request::get("/report-templates/manage")
                .header(header::AUTHORIZATION, &other_bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let other_list = response_json(other_list).await;
    let other_view = other_list
        .as_array()
        .unwrap()
        .iter()
        .find(|value| value["id"] == template_id)
        .unwrap();
    assert_eq!(other_view["name"], old_name);
    assert_eq!(other_view["draft_exists"], false);

    let other_publish = app
        .clone()
        .oneshot(
            Request::post(format!("/report-templates/manage/{template_id}/publish"))
                .header(header::AUTHORIZATION, &other_bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(other_publish.status(), StatusCode::NOT_FOUND);

    let published = app
        .clone()
        .oneshot(
            Request::post(format!("/report-templates/manage/{template_id}/publish"))
                .header(header::AUTHORIZATION, &bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(published.status(), StatusCode::OK);
    let published = response_json(published).await;
    assert_eq!(published["version"].as_i64(), Some(old_version + 1));
    assert_eq!(published["name"], "CT-头颅（测试草稿）");

    let versions = app
        .clone()
        .oneshot(
            Request::get(format!("/report-templates/manage/{template_id}/versions"))
                .header(header::AUTHORIZATION, &bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(versions.status(), StatusCode::OK);
    assert!(response_json(versions).await.as_array().unwrap().len() >= 2);

    let archived = app
        .oneshot(
            Request::post(format!("/report-templates/manage/{template_id}/archive"))
                .header(header::AUTHORIZATION, &bearer)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(archived.status(), StatusCode::NO_CONTENT);
    sqlx::query("DELETE FROM report_templates WHERE id=$1")
        .bind(Uuid::parse_str(&template_id).unwrap())
        .execute(&pool)
        .await
        .unwrap();
}
