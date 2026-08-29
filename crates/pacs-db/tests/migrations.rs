use std::path::PathBuf;
use std::str::FromStr;

use sqlx::migrate::Migrator;
use sqlx::postgres::{PgConnectOptions, PgConnection, PgPoolOptions};
use sqlx::{AssertSqlSafe, Connection, Executor, PgPool};
use uuid::Uuid;

fn migrations_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("migrations")
}

async fn isolated_database(prefix: &str) -> Option<(PgPool, PgConnectOptions, String)> {
    dotenvy::dotenv().ok();
    let Ok(url) = std::env::var("PACS_TEST_DATABASE_URL") else {
        assert!(
            std::env::var_os("CI").is_none(),
            "CI 必须设置 PACS_TEST_DATABASE_URL"
        );
        eprintln!("跳过迁移升级测试: 未设置 PACS_TEST_DATABASE_URL");
        return None;
    };
    let base = PgConnectOptions::from_str(&url).expect("测试数据库 URL 应有效");
    let database = format!("{prefix}_{}", Uuid::new_v4().simple());
    let maintenance_options = base.clone().database("postgres");
    let mut maintenance = PgConnection::connect_with(&maintenance_options)
        .await
        .expect("应能连接 PostgreSQL 维护数据库");
    let create_database = format!(r#"CREATE DATABASE "{database}""#);
    maintenance
        .execute(AssertSqlSafe(create_database))
        .await
        .expect("应能创建隔离迁移测试数据库");
    let pool = PgPoolOptions::new()
        .max_connections(4)
        .connect_with(base.clone().database(&database))
        .await
        .expect("应能连接隔离迁移测试数据库");
    Some((pool, base, database))
}

async fn drop_isolated_database(pool: PgPool, base: PgConnectOptions, database: &str) {
    pool.close().await;
    let maintenance_options = base.database("postgres");
    let mut maintenance = PgConnection::connect_with(&maintenance_options)
        .await
        .expect("应能重新连接 PostgreSQL 维护数据库");
    let drop_database = format!(r#"DROP DATABASE "{database}" WITH (FORCE)"#);
    maintenance
        .execute(AssertSqlSafe(drop_database))
        .await
        .expect("应能清理隔离迁移测试数据库");
}

#[tokio::test]
async fn migrations_apply_to_empty_database() {
    let Some((pool, base, database)) = isolated_database("pacs_empty_migration").await else {
        return;
    };
    let migrator = Migrator::new(migrations_dir())
        .await
        .expect("应能读取迁移目录");
    migrator.run(&pool).await.expect("空数据库迁移应成功");

    let latest: i64 =
        sqlx::query_scalar("SELECT max(version) FROM _sqlx_migrations WHERE success = true")
            .fetch_one(&pool)
            .await
            .expect("应能读取 SQLx 迁移版本");
    // Keep this explicit so adding a migration requires updating the migration
    // acceptance test instead of silently validating only an older baseline.
    assert_eq!(latest, 45);
    let device_fk_exists: bool = sqlx::query_scalar(
        "SELECT EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema='public'
             AND table_name='dicom_route_destinations'
             AND column_name='device_fk'
         )",
    )
    .fetch_one(&pool)
    .await
    .expect("应能检查 Router 设备关联列");
    assert!(device_fk_exists);

    drop_isolated_database(pool, base, &database).await;
}

#[tokio::test]
async fn migration_0035_upgrade_preserves_routes_and_enforces_device_delete_policy() {
    let Some((pool, base, database)) = isolated_database("pacs_0035_upgrade").await else {
        return;
    };
    let migrator = Migrator::new(migrations_dir())
        .await
        .expect("应能读取迁移目录");
    migrator
        .run_to(35, &pool)
        .await
        .expect("应能建立 0035 基线数据库");

    let device_id = Uuid::new_v4();
    let destination_id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO dicom_devices
           (id,institution_id,name,calling_ae_title,source_ip,status)
         VALUES ($1,1,'Upgrade CT','UPGRADE_CT','10.0.0.51','active')",
    )
    .bind(device_id)
    .execute(&pool)
    .await
    .expect("应能写入 0035 设备基线");
    sqlx::query(
        "INSERT INTO dicom_route_destinations
           (id,institution_id,name,protocol,host,port,called_ae_title,calling_ae_title)
         VALUES ($1,1,'Existing Route','dimse','10.0.0.51',11112,'UPGRADE_CT','REMOTE_PACS')",
    )
    .bind(destination_id)
    .execute(&pool)
    .await
    .expect("应能写入 0035 Router 基线");

    migrator
        .run(&pool)
        .await
        .expect("0035 数据库应能升级到当前迁移版本");

    let linked_device: Option<Uuid> =
        sqlx::query_scalar("SELECT device_fk FROM dicom_route_destinations WHERE id=$1")
            .bind(destination_id)
            .fetch_one(&pool)
            .await
            .expect("升级后既有目的地应继续存在");
    assert_eq!(linked_device, None, "升级不得猜测或自动关联既有目的地");

    sqlx::query("UPDATE dicom_route_destinations SET device_fk=$2 WHERE id=$1")
        .bind(destination_id)
        .bind(device_id)
        .execute(&pool)
        .await
        .expect("同机构目的地应能关联已存在设备");
    let linked_delete = sqlx::query("DELETE FROM dicom_devices WHERE id=$1")
        .bind(device_id)
        .execute(&pool)
        .await;
    assert!(
        linked_delete.is_err(),
        "0037 后存在关联目的地时必须拒绝物理删除设备"
    );

    sqlx::query("UPDATE dicom_route_destinations SET device_fk=NULL WHERE id=$1")
        .bind(destination_id)
        .execute(&pool)
        .await
        .expect("应能显式解除设备关联");
    let deleted = sqlx::query("DELETE FROM dicom_devices WHERE id=$1")
        .bind(device_id)
        .execute(&pool)
        .await
        .expect("解除 Router 关联后应能删除设备");
    assert_eq!(deleted.rows_affected(), 1);

    drop_isolated_database(pool, base, &database).await;
}

#[tokio::test]
async fn migration_0037_upgrade_preserves_clinical_data_and_adds_ai_settings() {
    let Some((pool, base, database)) = isolated_database("pacs_0037_upgrade").await else {
        return;
    };
    let migrator = Migrator::new(migrations_dir())
        .await
        .expect("应能读取迁移目录");
    migrator
        .run_to(37, &pool)
        .await
        .expect("应能建立 0037 基线数据库");

    let user_id: i64 = sqlx::query_scalar(
        "INSERT INTO users (institution_id, username, display_name, password_hash, role)
         VALUES (1, 'migration.radiologist', '迁移医生', 'test-hash', 'radiologist')
         RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .expect("应能写入代表性用户");
    let patient_id: i64 = sqlx::query_scalar(
        "INSERT INTO patients (institution_id, patient_id, name, name_normalized)
         VALUES (1, 'MIGRATION-PATIENT', '迁移患者', '迁移患者')
         RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .expect("应能写入代表性患者");
    let study_id: i64 = sqlx::query_scalar(
        "INSERT INTO studies (patient_fk, institution_id, study_instance_uid, study_date, description)
         VALUES ($1, 1, '1.2.826.0.1.3680043.9.7951.9001', '2026-08-27', '迁移验收检查')
         RETURNING id",
    )
    .bind(patient_id)
    .fetch_one(&pool)
    .await
    .expect("应能写入代表性检查");
    let series_id: i64 = sqlx::query_scalar(
        "INSERT INTO series (study_fk, series_instance_uid, series_number, modality, description)
         VALUES ($1, '1.2.826.0.1.3680043.9.7951.9002', 1, 'CT', '迁移序列')
         RETURNING id",
    )
    .bind(study_id)
    .fetch_one(&pool)
    .await
    .expect("应能写入代表性序列");
    let instance_id: i64 = sqlx::query_scalar(
        "INSERT INTO instances
           (series_fk, logical_instance_id, sop_instance_uid, sop_class_uid, transfer_syntax_uid,
            storage_path, file_size, file_sha256)
         VALUES ($1, gen_random_uuid(), '1.2.826.0.1.3680043.9.7951.9003',
                 '1.2.840.10008.5.1.4.1.1.2', '1.2.840.10008.1.2.1',
                 'hot/migration.dcm', 4, decode('00000000', 'hex'))
         RETURNING id",
    )
    .bind(series_id)
    .fetch_one(&pool)
    .await
    .expect("应能写入代表性实例");
    let report_id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO diagnostic_reports
           (id, institution_id, study_fk, author_fk, status, findings, impression)
         VALUES ($1, 1, $2, $3, 'draft', '迁移所见', '迁移意见')",
    )
    .bind(report_id)
    .bind(study_id)
    .bind(user_id)
    .execute(&pool)
    .await
    .expect("应能写入代表性报告");
    sqlx::query(
        "INSERT INTO audit_log (user_fk, username, action, outcome, study_instance_uid)
         VALUES ($1, 'migration.radiologist', 'report_drafted', 'success', '1.2.826.0.1.3680043.9.7951.9001')",
    )
    .bind(user_id)
    .execute(&pool)
    .await
    .expect("应能写入代表性审计");

    migrator
        .run(&pool)
        .await
        .expect("0037 数据库应能升级到当前迁移版本");

    let preserved: (i64, i64, i64) = sqlx::query_as(
        "SELECT
           (SELECT count(*) FROM patients WHERE patient_id='MIGRATION-PATIENT'),
           (SELECT count(*) FROM instances WHERE id=$1),
           (SELECT count(*) FROM diagnostic_reports WHERE id=$2)",
    )
    .bind(instance_id)
    .bind(report_id)
    .fetch_one(&pool)
    .await
    .expect("应能读取迁移后代表性数据");
    assert_eq!(preserved, (1, 1, 1), "迁移不得丢失临床索引和报告");

    let template_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM report_templates WHERE institution_id=1 ORDER BY name LIMIT 1",
    )
    .fetch_one(&pool)
    .await
    .expect("迁移后应保留内置报告模板");
    sqlx::query(
        "INSERT INTO report_ai_runs
           (institution_id, report_fk, requested_by, template_id, template_version,
            idempotency_key, provider, model_version, prompt_version,
            input_schema_hash, input_content_hash, status)
         VALUES (1, $1, $2, $3, 1, 'migration-check', 'openai_compatible',
                 'test-model', 'v1', 'schema-hash', 'content-hash', 'queued')",
    )
    .bind(report_id)
    .bind(user_id)
    .bind(template_id)
    .execute(&pool)
    .await
    .expect("0043 AI 运行表应可写入");
    sqlx::query("UPDATE institutions SET llm_enabled=true, llm_model='migration-model' WHERE id=1")
        .execute(&pool)
        .await
        .expect("0044 机构 AI 设置应可写入");
    let llm_model: String = sqlx::query_scalar("SELECT llm_model FROM institutions WHERE id=1")
        .fetch_one(&pool)
        .await
        .expect("应能读取机构 AI 设置");
    assert_eq!(llm_model, "migration-model");
    sqlx::query("INSERT INTO user_hotkey_preferences (user_fk, platform, overrides) VALUES ($1, 'macos', '{\"capture-pane\":\"P\"}')")
        .bind(user_id)
        .execute(&pool)
        .await
        .expect("0045 Viewer 快捷键偏好表应可写入");
    let hotkey_revision: i32 = sqlx::query_scalar("SELECT revision FROM user_hotkey_preferences WHERE user_fk=$1 AND platform='macos'")
        .bind(user_id)
        .fetch_one(&pool)
        .await
        .expect("应能读取 Viewer 快捷键偏好");
    assert_eq!(hotkey_revision, 1);

    drop_isolated_database(pool, base, &database).await;
}
