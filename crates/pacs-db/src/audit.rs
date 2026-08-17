//! 审计日志查询（Phase 0 审计补链：审计可写不可查的修复）。
//!
//! 审计写入在 `pacs_auth::audit::record`，这里补读取侧：按机构 + 可选筛选
//! 分页列出审计条目。所有查询强制带 `institution_id` —— 与项目其它入口一致，
//! 防止调用方忘记租户边界（管理员只能看本机构的日志）。

use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::Value;
use sqlx::PgPool;

use crate::DbError;

/// 单条审计记录（对应 audit_log 一行）。
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct AuditLogEntry {
    pub id: i64,
    pub occurred_at: DateTime<Utc>,
    /// 用户名快照；用户被删后置空，但动作本身仍要可追溯。
    pub username: Option<String>,
    pub action: String,
    pub outcome: String,
    pub patient_id: Option<String>,
    pub study_instance_uid: Option<String>,
    pub series_instance_uid: Option<String>,
    pub sop_instance_uid: Option<String>,
    pub client_ip: Option<String>,
    pub detail: Option<Value>,
    pub institution_id: i64,
}

/// 审计查询筛选。全部字段可选；机构是强制租户边界。
#[derive(Debug, Clone, Default)]
pub struct AuditLogFilter<'a> {
    /// 调用方所在机构 —— 查询硬性限定在这一机构内。
    pub institution_id: i64,
    /// 按动作精确匹配（`Action::as_str` 的值）。
    pub action: Option<&'a str>,
    /// 按用户 id 精确匹配。
    pub user_id: Option<i64>,
    /// 额外限定机构。传了与调用方机构不同的值会得到空结果
    /// （管理员不能跨机构读日志，与 `users`/`devices` 等入口口径一致）。
    pub institution: Option<i64>,
    /// 起始时间（含）。
    pub from: Option<DateTime<Utc>>,
    /// 截止时间（不含；日期粒度在 handler 侧转成次日零点）。
    pub to: Option<DateTime<Utc>>,
    /// 病人号包含匹配。
    pub patient: Option<&'a str>,
    /// StudyInstanceUID 包含匹配。
    pub study: Option<&'a str>,
    pub limit: i64,
    pub offset: i64,
}

/// 一页审计日志：条目 + 同一筛选下的总数（前端分页条要用）。
#[derive(Debug, Clone, Serialize)]
pub struct AuditLogPage {
    pub items: Vec<AuditLogEntry>,
    pub total: i64,
}

const MAX_PAGE_SIZE: i64 = 200;

pub async fn list_audit_log(
    pool: &PgPool,
    filter: &AuditLogFilter<'_>,
) -> Result<AuditLogPage, DbError> {
    let limit = filter.limit.clamp(1, MAX_PAGE_SIZE);
    let offset = filter.offset.max(0);
    let total: i64 = sqlx::query_scalar(
        r#"
        SELECT count(*) FROM audit_log
        WHERE institution_id = $1
          AND ($2::text IS NULL OR action = $2)
          AND ($3::bigint IS NULL OR user_fk = $3)
          AND ($4::bigint IS NULL OR institution_id = $4)
          AND ($5::timestamptz IS NULL OR occurred_at >= $5)
          AND ($6::timestamptz IS NULL OR occurred_at < $6)
          AND ($7::text IS NULL OR patient_id ILIKE '%' || $7 || '%')
          AND ($8::text IS NULL OR study_instance_uid ILIKE '%' || $8 || '%')
        "#,
    )
    .bind(filter.institution_id)
    .bind(filter.action)
    .bind(filter.user_id)
    .bind(filter.institution)
    .bind(filter.from)
    .bind(filter.to)
    .bind(filter.patient)
    .bind(filter.study)
    .fetch_one(pool)
    .await?;
    let items: Vec<AuditLogEntry> = sqlx::query_as(
        r#"
        SELECT id, occurred_at, username, action, outcome,
               patient_id, study_instance_uid, series_instance_uid, sop_instance_uid,
               client_ip, detail, institution_id
        FROM audit_log
        WHERE institution_id = $1
          AND ($2::text IS NULL OR action = $2)
          AND ($3::bigint IS NULL OR user_fk = $3)
          AND ($4::bigint IS NULL OR institution_id = $4)
          AND ($5::timestamptz IS NULL OR occurred_at >= $5)
          AND ($6::timestamptz IS NULL OR occurred_at < $6)
          AND ($7::text IS NULL OR patient_id ILIKE '%' || $7 || '%')
          AND ($8::text IS NULL OR study_instance_uid ILIKE '%' || $8 || '%')
        ORDER BY occurred_at DESC, id DESC
        LIMIT $9 OFFSET $10
        "#,
    )
    .bind(filter.institution_id)
    .bind(filter.action)
    .bind(filter.user_id)
    .bind(filter.institution)
    .bind(filter.from)
    .bind(filter.to)
    .bind(filter.patient)
    .bind(filter.study)
    .bind(limit)
    .bind(offset)
    .fetch_all(pool)
    .await?;
    Ok(AuditLogPage { items, total })
}
