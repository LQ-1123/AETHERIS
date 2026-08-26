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
    assert_eq!(latest, 44);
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
