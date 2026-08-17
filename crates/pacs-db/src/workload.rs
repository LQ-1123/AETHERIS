//! 工作量统计（v0.3 模块 C，设计文档 §7）。
//!
//! 全部指标来自业务表聚合，不扫审计表（管理运营视角，§7.1）：
//!
//! | 指标 | 来源 |
//! | --- | --- |
//! | 书写数 | `diagnostic_reports.author_fk` 按 `created_at` |
//! | 签发数 | `diagnostic_report_versions.signed_by/signed_at` |
//! | 审核数 | `report_review_events.action='approved'` 按 `actor_fk` |
//! | 退回数/退回率 | `rejected / (approved+rejected)` |
//! | 平均书写耗时 | `diagnostic_work_items.claimed_at` → 版本表 `signed_at` |
//!
//! 租户边界与审计查询一致：查询硬性限定调用方机构，跨机构参数返回空结果
//! （管理员只能看本机构的工作量，绩效数据属个人信息，§7.2）。
//!
//! # avg_hours 的口径（join 方式）
//!
//! 每条已签发版本（`diagnostic_report_versions.signed_at` 落在时间窗内），按
//! `diagnostic_report_series` 关联到其覆盖序列的工作项，取工作项 `claimed_at`
//! （作者领取时刻）到该版本 `signed_at` 的间隔；`claimed_at IS NULL`（历史数据
//! 未领取）或 `claimed_at >= signed_at`（异常数据）的行不计入。耗时按工作项行
//! 平均（一份报告覆盖多序列时每个序列的工作项各计一次），归属到报告作者
//! （领取工作项并书写的人）。时间窗按 `signed_at`（完成时刻）判定。
//!
//! # 分组的日期口径
//!
//! `group_by=day` 按机构时区（`institutions.timezone`，与 worklist「今日」口径
//! 一致）的自然日聚合，避免 UTC 日界把跨夜报告劈成两天。

use std::collections::{BTreeMap, BTreeSet};

use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::PgPool;

use crate::DbError;

/// 分组维度。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkloadGroupBy {
    /// 按用户（医生）聚合。
    Doctor,
    /// 按机构聚合。v0.3 租户边界下管理员只看本机构，此维度恒为单组；
    /// 维度本身按通用实现，v0.5 放开跨机构可见性时无需改查询。
    Institution,
    /// 按自然日聚合（机构时区）。
    Day,
}

/// 工作量查询筛选。
#[derive(Debug, Clone)]
pub struct WorkloadFilter {
    /// 调用方所在机构 —— 查询硬性限定在这一机构内。
    pub institution_id: i64,
    /// 额外限定机构。传了与调用方机构不同的值会得到空结果
    /// （与 `audit_log` 的 `institution` 参数口径一致）。
    pub institution: Option<i64>,
    /// 只看某位用户（书写按作者、签发按签发人、审核按审核人）。
    pub user_id: Option<i64>,
    /// 起始时间（含）。
    pub from: DateTime<Utc>,
    /// 截止时间（不含）。
    pub to: DateTime<Utc>,
    pub group_by: WorkloadGroupBy,
}

/// 单个分组的工作量指标。
#[derive(Debug, Clone, Serialize)]
pub struct WorkloadGroup {
    /// 分组标签：医生名（display_name ?? username）/ 机构名 / 日期 YYYY-MM-DD。
    pub group: String,
    /// 分组键：医生/机构为 id 的字符串，日为日期字符串。
    pub group_id: Option<String>,
    pub written: i64,
    pub signed: i64,
    pub reviewed: i64,
    pub rejected: i64,
    /// 退回率 = rejected / (approved+rejected)；无审核决策时为 null。
    pub reject_rate: Option<f64>,
    /// 平均书写耗时（小时）；无可计算行时为 null。
    pub avg_hours: Option<f64>,
}

/// 合计指标（跨分组汇总；退回率/平均耗时按总量重算，不是分组均值的平均）。
#[derive(Debug, Clone, Serialize)]
pub struct WorkloadTotals {
    pub written: i64,
    pub signed: i64,
    pub reviewed: i64,
    pub rejected: i64,
    pub reject_rate: Option<f64>,
    pub avg_hours: Option<f64>,
}

/// 工作量统计结果：分组列表 + 合计。
#[derive(Debug, Clone, Serialize)]
pub struct WorkloadSummary {
    pub groups: Vec<WorkloadGroup>,
    pub total: WorkloadTotals,
}

impl WorkloadGroupBy {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Doctor => "doctor",
            Self::Institution => "institution",
            Self::Day => "day",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "doctor" => Some(Self::Doctor),
            "institution" => Some(Self::Institution),
            "day" => Some(Self::Day),
            _ => None,
        }
    }

    /// `user_col`：该指标的用户归属列；`ts_expr`：该指标的时间列表达式。
    fn fragments(self, user_col: &str, ts_expr: &str) -> GroupSql {
        match self {
            Self::Doctor => GroupSql {
                select: "u.id::text AS group_key".to_owned(),
                join: format!("JOIN users u ON u.id = {user_col}"),
                group_by: "u.id".to_owned(),
            },
            Self::Institution => GroupSql {
                select: "r.institution_id::text AS group_key".to_owned(),
                join: String::new(),
                group_by: "r.institution_id".to_owned(),
            },
            Self::Day => GroupSql {
                select: format!(
                    "to_char(({ts_expr} AT TIME ZONE i.timezone)::date, 'YYYY-MM-DD') AS group_key"
                ),
                join: "JOIN institutions i ON i.id = r.institution_id".to_owned(),
                group_by: "1".to_owned(),
            },
        }
    }
}

/// 分组维度 → SQL 片段（select 分组键 / 附加 join / group by）。
struct GroupSql {
    select: String,
    join: String,
    group_by: String,
}

/// 聚合查询入口。返回按分组标签排序的组列表 + 合计。
pub async fn workload(pool: &PgPool, filter: &WorkloadFilter) -> Result<WorkloadSummary, DbError> {
    let written = written_by_group(pool, filter).await?;
    let signed = signed_by_group(pool, filter).await?;
    let reviews = reviews_by_group(pool, filter).await?;
    let hours = hours_by_group(pool, filter).await?;

    // 合并分组键。
    let mut keys = BTreeSet::new();
    for key in written
        .keys()
        .chain(signed.keys())
        .chain(reviews.keys())
        .chain(hours.keys())
    {
        keys.insert(key.clone());
    }

    let labels = resolve_labels(pool, filter.group_by, &keys).await?;

    let mut groups = Vec::with_capacity(keys.len());
    let mut total = WorkloadTotals {
        written: 0,
        signed: 0,
        reviewed: 0,
        rejected: 0,
        reject_rate: None,
        avg_hours: None,
    };
    let mut total_duration_count = 0i64;
    let mut total_duration_sum = 0.0f64;
    for key in &keys {
        let group_written = written.get(key).copied().unwrap_or(0);
        let group_signed = signed.get(key).copied().unwrap_or(0);
        let (approved, rejected) = reviews.get(key).copied().unwrap_or((0, 0));
        let (duration_count, avg) = hours.get(key).copied().unwrap_or((0, 0.0));
        let label = labels.get(key).cloned().unwrap_or_else(|| key.clone());
        groups.push(WorkloadGroup {
            group: label,
            group_id: Some(key.clone()),
            written: group_written,
            signed: group_signed,
            reviewed: approved,
            rejected,
            reject_rate: reject_rate(approved, rejected),
            avg_hours: (duration_count > 0).then_some(avg),
        });
        total.written += group_written;
        total.signed += group_signed;
        total.reviewed += approved;
        total.rejected += rejected;
        total_duration_count += duration_count;
        total_duration_sum += avg * duration_count as f64;
    }
    total.reject_rate = reject_rate(total.reviewed, total.rejected);
    total.avg_hours =
        (total_duration_count > 0).then(|| total_duration_sum / total_duration_count as f64);

    // 分组按标签排序（医生名/机构名/日期串，后者天然按时间序）。
    groups.sort_by(|a, b| a.group.cmp(&b.group));
    Ok(WorkloadSummary { groups, total })
}

/// 书写数：`diagnostic_reports.author_fk` 按 `created_at`。
async fn written_by_group(
    pool: &PgPool,
    filter: &WorkloadFilter,
) -> Result<BTreeMap<String, i64>, DbError> {
    let g = filter.group_by.fragments("r.author_fk", "r.created_at");
    let sql = format!(
        "SELECT {select}, count(*)::bigint AS n
         FROM diagnostic_reports r {join}
         WHERE r.institution_id = $1 AND r.created_at >= $2 AND r.created_at < $3
           AND ($4::bigint IS NULL OR r.author_fk = $4)
           AND ($5::bigint IS NULL OR r.institution_id = $5)
         GROUP BY {group_by}",
        select = g.select,
        join = g.join,
        group_by = g.group_by,
    );
    fetch_counts(pool, &sql, filter).await
}

/// 签发数：`diagnostic_report_versions.signed_by/signed_at`。
async fn signed_by_group(
    pool: &PgPool,
    filter: &WorkloadFilter,
) -> Result<BTreeMap<String, i64>, DbError> {
    let g = filter.group_by.fragments("v.signed_by", "v.signed_at");
    let sql = format!(
        "SELECT {select}, count(*)::bigint AS n
         FROM diagnostic_report_versions v
         JOIN diagnostic_reports r ON r.id = v.report_fk {join}
         WHERE r.institution_id = $1 AND v.signed_at >= $2 AND v.signed_at < $3
           AND ($4::bigint IS NULL OR v.signed_by = $4)
           AND ($5::bigint IS NULL OR r.institution_id = $5)
         GROUP BY {group_by}",
        select = g.select,
        join = g.join,
        group_by = g.group_by,
    );
    fetch_counts(pool, &sql, filter).await
}

/// 审核/退回数：`report_review_events` 的 approved/rejected 按 `actor_fk`。
async fn reviews_by_group(
    pool: &PgPool,
    filter: &WorkloadFilter,
) -> Result<BTreeMap<String, (i64, i64)>, DbError> {
    let g = filter.group_by.fragments("e.actor_fk", "e.created_at");
    let sql = format!(
        "SELECT {select},
                count(*) FILTER (WHERE e.action = 'approved')::bigint AS approved,
                count(*) FILTER (WHERE e.action = 'rejected')::bigint AS rejected
         FROM report_review_events e
         JOIN diagnostic_reports r ON r.id = e.report_fk {join}
         WHERE r.institution_id = $1 AND e.created_at >= $2 AND e.created_at < $3
           AND e.action IN ('approved', 'rejected')
           AND ($4::bigint IS NULL OR e.actor_fk = $4)
           AND ($5::bigint IS NULL OR r.institution_id = $5)
         GROUP BY {group_by}",
        select = g.select,
        join = g.join,
        group_by = g.group_by,
    );
    let rows: Vec<(String, i64, i64)> = sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(filter.institution_id)
        .bind(filter.from)
        .bind(filter.to)
        .bind(filter.user_id)
        .bind(filter.institution)
        .fetch_all(pool)
        .await?;
    Ok(rows.into_iter().map(|(key, a, r)| (key, (a, r))).collect())
}

/// 平均书写耗时：版本 `signed_at` - 工作项 `claimed_at`（口径见模块头注释）。
async fn hours_by_group(
    pool: &PgPool,
    filter: &WorkloadFilter,
) -> Result<BTreeMap<String, (i64, f64)>, DbError> {
    let g = filter.group_by.fragments("r.author_fk", "v.signed_at");
    let sql = format!(
        "SELECT {select},
                count(*)::bigint AS duration_count,
                AVG(EXTRACT(EPOCH FROM (v.signed_at - w.claimed_at)) / 3600.0)::float8
                    AS avg_hours
         FROM diagnostic_report_versions v
         JOIN diagnostic_reports r ON r.id = v.report_fk
         JOIN diagnostic_report_series rs ON rs.report_fk = v.report_fk
         JOIN diagnostic_work_items w ON w.series_fk = rs.series_fk {join}
         WHERE r.institution_id = $1 AND v.signed_at >= $2 AND v.signed_at < $3
           AND w.claimed_at IS NOT NULL AND w.claimed_at < v.signed_at
           AND ($4::bigint IS NULL OR r.author_fk = $4)
           AND ($5::bigint IS NULL OR r.institution_id = $5)
         GROUP BY {group_by}",
        select = g.select,
        join = g.join,
        group_by = g.group_by,
    );
    let rows: Vec<(String, i64, f64)> = sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(filter.institution_id)
        .bind(filter.from)
        .bind(filter.to)
        .bind(filter.user_id)
        .bind(filter.institution)
        .fetch_all(pool)
        .await?;
    Ok(rows.into_iter().map(|(key, c, a)| (key, (c, a))).collect())
}

/// 通用单列计数（written/signed）查询。
async fn fetch_counts(
    pool: &PgPool,
    sql: &str,
    filter: &WorkloadFilter,
) -> Result<BTreeMap<String, i64>, DbError> {
    let rows: Vec<(String, i64)> = sqlx::query_as(sqlx::AssertSqlSafe(sql))
        .bind(filter.institution_id)
        .bind(filter.from)
        .bind(filter.to)
        .bind(filter.user_id)
        .bind(filter.institution)
        .fetch_all(pool)
        .await?;
    Ok(rows.into_iter().collect())
}

/// 分组键 → 展示标签。
async fn resolve_labels(
    pool: &PgPool,
    group_by: WorkloadGroupBy,
    keys: &BTreeSet<String>,
) -> Result<BTreeMap<String, String>, DbError> {
    match group_by {
        WorkloadGroupBy::Day => Ok(keys.iter().map(|key| (key.clone(), key.clone())).collect()),
        WorkloadGroupBy::Doctor => {
            let ids: Vec<i64> = keys.iter().filter_map(|key| key.parse().ok()).collect();
            if ids.is_empty() {
                return Ok(BTreeMap::new());
            }
            let rows: Vec<(i64, Option<String>, String)> =
                sqlx::query_as("SELECT id, display_name, username FROM users WHERE id = ANY($1)")
                    .bind(&ids)
                    .fetch_all(pool)
                    .await?;
            Ok(rows
                .into_iter()
                .map(|(id, display, username)| (id.to_string(), display.unwrap_or(username)))
                .collect())
        }
        WorkloadGroupBy::Institution => {
            let ids: Vec<i64> = keys.iter().filter_map(|key| key.parse().ok()).collect();
            if ids.is_empty() {
                return Ok(BTreeMap::new());
            }
            let rows: Vec<(i64, String)> =
                sqlx::query_as("SELECT id, name FROM institutions WHERE id = ANY($1)")
                    .bind(&ids)
                    .fetch_all(pool)
                    .await?;
            Ok(rows
                .into_iter()
                .map(|(id, name)| (id.to_string(), name))
                .collect())
        }
    }
}

/// 退回率 = rejected / (approved+rejected)；无决策时 null。
fn reject_rate(approved: i64, rejected: i64) -> Option<f64> {
    let total = approved + rejected;
    (total > 0).then(|| rejected as f64 / total as f64)
}
