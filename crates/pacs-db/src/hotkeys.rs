use serde::Serialize;
use sqlx::PgPool;

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct UserHotkeyPreferences {
    pub platform: String,
    pub schema_version: i32,
    pub overrides: serde_json::Value,
    pub revision: i32,
}

pub async fn get_user_hotkeys(
    pool: &PgPool,
    user_fk: i64,
    platform: &str,
) -> Result<Option<UserHotkeyPreferences>, crate::DbError> {
    Ok(sqlx::query_as::<_, UserHotkeyPreferences>("SELECT platform, schema_version, overrides, revision FROM user_hotkey_preferences WHERE user_fk = $1 AND platform = $2")
        .bind(user_fk).bind(platform).fetch_optional(pool).await?)
}

pub async fn upsert_user_hotkeys(
    pool: &PgPool,
    user_fk: i64,
    platform: &str,
    schema_version: i32,
    overrides: &serde_json::Value,
    expected_revision: Option<i32>,
) -> Result<UserHotkeyPreferences, crate::DbError> {
    let mut tx = pool.begin().await?;
    let current = sqlx::query_as::<_, UserHotkeyPreferences>("SELECT platform, schema_version, overrides, revision FROM user_hotkey_preferences WHERE user_fk = $1 AND platform = $2 FOR UPDATE")
        .bind(user_fk).bind(platform).fetch_optional(&mut *tx).await?;
    let result = if let Some(current) = current {
        if expected_revision.is_some() && expected_revision != Some(current.revision) {
            return Err(crate::DbError::Conflict(
                "快捷键设置已被其他设备修改，请重新加载".into(),
            ));
        }
        sqlx::query_as::<_, UserHotkeyPreferences>("UPDATE user_hotkey_preferences SET schema_version=$3, overrides=$4, revision=revision+1, updated_at=now() WHERE user_fk=$1 AND platform=$2 RETURNING platform, schema_version, overrides, revision")
            .bind(user_fk).bind(platform).bind(schema_version).bind(overrides).fetch_one(&mut *tx).await?
    } else {
        if expected_revision.is_some() && expected_revision != Some(0) {
            return Err(crate::DbError::Conflict("快捷键设置版本冲突".into()));
        }
        sqlx::query_as::<_, UserHotkeyPreferences>("INSERT INTO user_hotkey_preferences (user_fk, platform, schema_version, overrides) VALUES ($1,$2,$3,$4) RETURNING platform, schema_version, overrides, revision")
            .bind(user_fk).bind(platform).bind(schema_version).bind(overrides).fetch_one(&mut *tx).await?
    };
    tx.commit().await?;
    Ok(result)
}
