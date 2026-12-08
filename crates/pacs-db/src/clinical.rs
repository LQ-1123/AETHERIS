//! Device-scoped clinical access, diagnostic work queue and reports.

use std::collections::HashMap;

use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{PgPool, Postgres, Row, Transaction};
use uuid::Uuid;

use crate::DbError;

pub async fn institution_today(pool: &PgPool, institution_id: i64) -> Result<NaiveDate, DbError> {
    sqlx::query_scalar("SELECT (now() AT TIME ZONE timezone)::date FROM institutions WHERE id=$1")
        .bind(institution_id)
        .fetch_optional(pool)
        .await?
        .ok_or(DbError::NotFound)
}

pub async fn can_access_series(
    pool: &PgPool,
    institution_id: i64,
    user_id: i64,
    is_admin: bool,
    series_uid: &str,
) -> Result<bool, DbError> {
    Ok(sqlx::query_scalar(
        r#"SELECT EXISTS(
             SELECT 1 FROM series se JOIN studies st ON st.id=se.study_fk
             LEFT JOIN dicom_devices d ON d.id=se.source_device_fk AND d.status='active'
             WHERE st.institution_id=$1 AND se.series_instance_uid=$3
               AND ($4 OR (se.source_status='trusted' AND EXISTS(
                   SELECT 1 FROM user_device_grants g
                   WHERE g.device_fk=d.id AND g.user_fk=$2)))
               AND (NOT EXISTS(
                   SELECT 1 FROM study_qc q WHERE q.institution_id=st.institution_id
                     AND q.study_fk=st.id
                     AND q.status IN ('qc_failed','waiting_resend','needs_manual_review')
               ) OR $4 OR EXISTS(
                   SELECT 1 FROM users vu WHERE vu.id=$2 AND vu.institution_id=$1 AND vu.is_active
                     AND (vu.role='technician' OR (vu.role='radiologist' AND EXISTS(
                       SELECT 1 FROM user_permission_grants pg
                       WHERE pg.user_fk=vu.id AND pg.permission='view_abnormal_studies')))
               )))"#,
    )
    .bind(institution_id)
    .bind(user_id)
    .bind(series_uid)
    .bind(is_admin)
    .fetch_one(pool)
    .await?)
}

pub async fn can_access_study(
    pool: &PgPool,
    institution_id: i64,
    user_id: i64,
    is_admin: bool,
    study_uid: &str,
) -> Result<bool, DbError> {
    Ok(sqlx::query_scalar(
        r#"SELECT EXISTS(
             SELECT 1 FROM studies st JOIN series se ON se.study_fk=st.id
             LEFT JOIN dicom_devices d ON d.id=se.source_device_fk AND d.status='active'
             WHERE st.institution_id=$1 AND st.study_instance_uid=$3
               AND ($4 OR (se.source_status='trusted' AND EXISTS(
                   SELECT 1 FROM user_device_grants g
                   WHERE g.device_fk=d.id AND g.user_fk=$2)))
               AND (NOT EXISTS(
                   SELECT 1 FROM study_qc q WHERE q.institution_id=st.institution_id
                     AND q.study_fk=st.id
                     AND q.status IN ('qc_failed','waiting_resend','needs_manual_review')
               ) OR $4 OR EXISTS(
                   SELECT 1 FROM users vu WHERE vu.id=$2 AND vu.institution_id=$1 AND vu.is_active
                     AND (vu.role='technician' OR (vu.role='radiologist' AND EXISTS(
                       SELECT 1 FROM user_permission_grants pg
                       WHERE pg.user_fk=vu.id AND pg.permission='view_abnormal_studies')))
               )))"#,
    )
    .bind(institution_id)
    .bind(user_id)
    .bind(study_uid)
    .bind(is_admin)
    .fetch_one(pool)
    .await?)
}

pub async fn can_access_report(
    pool: &PgPool,
    institution_id: i64,
    user_id: i64,
    is_admin: bool,
    report_id: Uuid,
) -> Result<bool, DbError> {
    Ok(sqlx::query_scalar(
        r#"SELECT EXISTS(
             SELECT 1 FROM diagnostic_reports r JOIN studies st ON st.id=r.study_fk
             WHERE r.id=$1 AND r.institution_id=$2 AND st.institution_id=$2
               AND ($4 OR (
                 EXISTS(SELECT 1 FROM diagnostic_report_series rs WHERE rs.report_fk=r.id)
                 AND NOT EXISTS(
                   SELECT 1 FROM diagnostic_report_series rs
                   JOIN series se ON se.id=rs.series_fk
                   LEFT JOIN dicom_devices d ON d.id=se.source_device_fk
                     AND d.institution_id=$2 AND d.status='active'
                   LEFT JOIN user_device_grants g ON g.device_fk=d.id AND g.user_fk=$3
                   WHERE rs.report_fk=r.id
                     AND (se.study_fk<>r.study_fk OR se.source_status<>'trusted'
                          OR d.id IS NULL OR g.user_fk IS NULL))
                 AND (NOT EXISTS(
                   SELECT 1 FROM study_qc q WHERE q.institution_id=$2 AND q.study_fk=r.study_fk
                     AND q.status IN ('qc_failed','waiting_resend','needs_manual_review')
                 ) OR EXISTS(
                   SELECT 1 FROM users u WHERE u.id=$3 AND u.institution_id=$2 AND u.is_active
                     AND (u.role='technician' OR (u.role='radiologist' AND EXISTS(
                       SELECT 1 FROM user_permission_grants pg WHERE pg.user_fk=u.id
                         AND pg.permission='view_abnormal_studies')))))
               ) OR (r.author_fk=$3 AND NOT EXISTS(
                 SELECT 1 FROM diagnostic_report_series rs WHERE rs.report_fk=r.id))))"#,
    )
    .bind(report_id)
    .bind(institution_id)
    .bind(user_id)
    .bind(is_admin)
    .fetch_one(pool)
    .await?)
}

/// 诊断动作的准入与“查看异常影像”刻意分离：显式异常查看权不能领取、写作或签发。
pub async fn can_diagnose_study(
    pool: &PgPool,
    institution_id: i64,
    user_id: i64,
    is_admin: bool,
    study_uid: &str,
) -> Result<bool, DbError> {
    if is_admin {
        return Ok(false);
    }
    Ok(sqlx::query_scalar(
        r#"SELECT EXISTS(
             SELECT 1 FROM studies st JOIN series se ON se.study_fk=st.id
             JOIN dicom_devices d ON d.id=se.source_device_fk AND d.status='active'
             JOIN user_device_grants g ON g.device_fk=d.id AND g.user_fk=$2
             WHERE st.institution_id=$1 AND st.study_instance_uid=$3
               AND se.source_status='trusted'
               AND EXISTS(SELECT 1 FROM users du WHERE du.id=$2 AND du.institution_id=$1
                            AND du.role='radiologist' AND du.is_active)
               AND NOT EXISTS(
                 SELECT 1 FROM study_qc q WHERE q.institution_id=st.institution_id
                   AND q.study_fk=st.id
                   AND q.status IN ('qc_failed','waiting_resend','needs_manual_review')
               ))"#,
    )
    .bind(institution_id)
    .bind(user_id)
    .bind(study_uid)
    .fetch_one(pool)
    .await?)
}

pub async fn can_diagnose_report(
    pool: &PgPool,
    institution_id: i64,
    user_id: i64,
    is_admin: bool,
    report_id: Uuid,
) -> Result<bool, DbError> {
    if is_admin {
        return Ok(false);
    }
    Ok(sqlx::query_scalar(
        r#"SELECT EXISTS(
             SELECT 1 FROM diagnostic_reports r JOIN studies st ON st.id=r.study_fk
             JOIN users u ON u.id=$3 AND u.institution_id=$2 AND u.role='radiologist' AND u.is_active
             WHERE r.id=$1 AND r.institution_id=$2 AND st.institution_id=$2
               AND EXISTS(SELECT 1 FROM diagnostic_report_series rs WHERE rs.report_fk=r.id)
               AND NOT EXISTS(
                 SELECT 1 FROM diagnostic_report_series rs
                 JOIN series se ON se.id=rs.series_fk
                 LEFT JOIN dicom_devices d ON d.id=se.source_device_fk
                   AND d.institution_id=$2 AND d.status='active'
                 LEFT JOIN user_device_grants g ON g.device_fk=d.id AND g.user_fk=$3
                 WHERE rs.report_fk=r.id
                   AND (se.study_fk<>r.study_fk OR se.source_status<>'trusted'
                        OR d.id IS NULL OR g.user_fk IS NULL))
               AND NOT EXISTS(
                 SELECT 1 FROM study_qc q WHERE q.institution_id=$2 AND q.study_fk=r.study_fk
                   AND q.status IN ('qc_failed','waiting_resend','needs_manual_review')))"#,
    )
    .bind(report_id)
    .bind(institution_id)
    .bind(user_id)
    .fetch_one(pool)
    .await?)
}

async fn ensure_report_admission(
    tx: &mut Transaction<'_, Postgres>,
    institution_id: i64,
    user_id: i64,
    report_id: Uuid,
    require_normal_qc: bool,
    require_review_grant: bool,
) -> Result<(), DbError> {
    let study_id: Option<i64> = sqlx::query_scalar(
        r#"SELECT st.id FROM diagnostic_reports r
           JOIN studies st ON st.id=r.study_fk AND st.institution_id=r.institution_id
           JOIN users u ON u.id=$3 AND u.institution_id=$2
             AND u.role='radiologist' AND u.is_active
           WHERE r.id=$1 AND r.institution_id=$2
             AND (NOT $4 OR EXISTS(
               SELECT 1 FROM user_permission_grants pg
               WHERE pg.user_fk=u.id AND pg.permission='review_report'))
           FOR UPDATE OF r,st,u"#,
    )
    .bind(report_id)
    .bind(institution_id)
    .bind(user_id)
    .bind(require_review_grant)
    .fetch_optional(&mut **tx)
    .await?;
    let Some(study_id) = study_id else {
        return Err(DbError::Conflict("报告当前不可执行诊断动作".to_owned()));
    };
    let allowed: bool = sqlx::query_scalar(
        r#"SELECT EXISTS(
               SELECT 1 FROM diagnostic_report_series rs WHERE rs.report_fk=$1)
             AND NOT EXISTS(
               SELECT 1 FROM diagnostic_report_series rs
               JOIN series se ON se.id=rs.series_fk
               LEFT JOIN dicom_devices d ON d.id=se.source_device_fk
                 AND d.institution_id=$2 AND d.status='active'
               LEFT JOIN user_device_grants g ON g.device_fk=d.id AND g.user_fk=$3
               WHERE rs.report_fk=$1
                 AND (se.study_fk<>$4 OR se.source_status<>'trusted'
                      OR d.id IS NULL OR g.user_fk IS NULL))
             AND (NOT $5 OR NOT EXISTS(
               SELECT 1 FROM study_qc q WHERE q.institution_id=$2 AND q.study_fk=$4
                 AND q.status IN ('qc_failed','waiting_resend','needs_manual_review')))"#,
    )
    .bind(report_id)
    .bind(institution_id)
    .bind(user_id)
    .bind(study_id)
    .bind(require_normal_qc)
    .fetch_one(&mut **tx)
    .await?;
    if allowed {
        Ok(())
    } else {
        Err(DbError::Conflict(
            "报告覆盖序列未全部获权或 Study 当前不可诊断".to_owned(),
        ))
    }
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct DicomDevice {
    pub id: Uuid,
    pub institution_id: i64,
    pub name: String,
    pub calling_ae_title: String,
    pub source_ip: String,
    pub modality_hint: Option<String>,
    pub status: String,
    pub is_retrieval_source: bool,
    pub retrieval_port: Option<i32>,
    pub retrieval_use_tls: bool,
    #[serde(skip_serializing)]
    pub retrieval_ca_pem: Option<String>,
    pub first_seen_at: DateTime<Utc>,
    pub last_seen_at: DateTime<Utc>,
    pub approved_at: Option<DateTime<Utc>>,
    #[sqlx(default)]
    pub linked_series_count: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ApproveDevice<'a> {
    pub name: &'a str,
    pub modality_hint: Option<&'a str>,
}

pub async fn observe_device(
    pool: &PgPool,
    institution_id: i64,
    ae_title: &str,
    source_ip: &str,
) -> Result<DicomDevice, DbError> {
    Ok(sqlx::query_as(
        r#"INSERT INTO dicom_devices
           (id,institution_id,name,calling_ae_title,source_ip)
           VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (institution_id,calling_ae_title,source_ip) DO UPDATE
             SET last_seen_at=now()
           RETURNING id,institution_id,name,calling_ae_title,source_ip,modality_hint,status,
                     is_retrieval_source,retrieval_port,retrieval_use_tls,retrieval_ca_pem,
                     first_seen_at,last_seen_at,approved_at"#,
    )
    .bind(Uuid::new_v4())
    .bind(institution_id)
    .bind(ae_title.trim())
    .bind(ae_title.trim())
    .bind(source_ip)
    .fetch_one(pool)
    .await?)
}

pub async fn list_devices(
    pool: &PgPool,
    institution_id: i64,
    status: Option<&str>,
) -> Result<Vec<DicomDevice>, DbError> {
    Ok(sqlx::query_as(
        r#"SELECT d.id,d.institution_id,d.name,d.calling_ae_title,d.source_ip,d.modality_hint,d.status,
                  d.is_retrieval_source,d.retrieval_port,d.retrieval_use_tls,d.retrieval_ca_pem,
                  d.first_seen_at,d.last_seen_at,d.approved_at,
                  (SELECT count(*) FROM series se WHERE se.source_device_fk=d.id) linked_series_count
           FROM dicom_devices d
           WHERE d.institution_id=$1 AND ($2::TEXT IS NULL OR d.status=$2)
           ORDER BY d.status,d.name,d.calling_ae_title,d.source_ip"#,
    )
    .bind(institution_id)
    .bind(status)
    .fetch_all(pool)
    .await?)
}

/// 手动注册设备（status='pending'，批准后 active 才可归属历史序列）。
/// 设备也可以由 DIMSE 入站观察自动创建；本函数服务于尚未接入或历史数据归属场景。
pub async fn register_device(
    pool: &PgPool,
    institution_id: i64,
    name: &str,
    calling_ae_title: &str,
    source_ip: &str,
    modality_hint: Option<&str>,
) -> Result<DicomDevice, DbError> {
    sqlx::query_as(
        r#"INSERT INTO dicom_devices(id,institution_id,name,calling_ae_title,source_ip,
                   modality_hint)
           VALUES($1,$2,$3,$4,$5,$6)
           RETURNING id,institution_id,name,calling_ae_title,source_ip,modality_hint,status,
                     is_retrieval_source,retrieval_port,retrieval_use_tls,retrieval_ca_pem,
                     first_seen_at,last_seen_at,approved_at"#,
    )
    .bind(Uuid::new_v4())
    .bind(institution_id)
    .bind(name.trim())
    .bind(calling_ae_title.trim())
    .bind(source_ip.trim())
    .bind(modality_hint)
    .fetch_one(pool)
    .await
    .map_err(|error| match error {
        sqlx::Error::Database(db) if db.is_unique_violation() => {
            DbError::Invalid("设备已存在（同 AE Title + 来源 IP）".to_owned())
        }
        other => DbError::from(other),
    })
}

/// 将已登记设备配置为外部 PACS 检索源。只有 active 设备才允许启用，避免
/// 未经批准的自动发现对端获得主动外连能力。
pub async fn configure_retrieval_source(
    pool: &PgPool,
    institution_id: i64,
    device_id: Uuid,
    enabled: bool,
    port: Option<i32>,
    use_tls: bool,
    ca_pem: Option<&str>,
) -> Result<DicomDevice, DbError> {
    if enabled && !matches!(port, Some(1..=65_535)) {
        return Err(DbError::Invalid(
            "启用外部 PACS 检索时必须提供 1-65535 端口".to_owned(),
        ));
    }
    sqlx::query_as(
        r#"UPDATE dicom_devices
           SET is_retrieval_source=$3,
               retrieval_port=CASE WHEN $3 THEN $4 ELSE NULL END,
               retrieval_use_tls=CASE WHEN $3 THEN $5 ELSE false END,
               retrieval_ca_pem=CASE WHEN $3 THEN $6 ELSE NULL END
           WHERE institution_id=$1 AND id=$2 AND (NOT $3 OR status='active')
           RETURNING id,institution_id,name,calling_ae_title,source_ip,modality_hint,status,
                     is_retrieval_source,retrieval_port,retrieval_use_tls,retrieval_ca_pem,
                     first_seen_at,last_seen_at,approved_at"#,
    )
    .bind(institution_id)
    .bind(device_id)
    .bind(enabled)
    .bind(port)
    .bind(use_tls)
    .bind(ca_pem)
    .fetch_optional(pool)
    .await?
    .ok_or(DbError::NotFound)
}

pub async fn list_retrieval_sources(
    pool: &PgPool,
    institution_id: i64,
) -> Result<Vec<DicomDevice>, DbError> {
    Ok(sqlx::query_as(
        r#"SELECT id,institution_id,name,calling_ae_title,source_ip,modality_hint,status,
                  is_retrieval_source,retrieval_port,retrieval_use_tls,retrieval_ca_pem,
                  first_seen_at,last_seen_at,approved_at
           FROM dicom_devices
           WHERE institution_id=$1 AND is_retrieval_source
           ORDER BY name,calling_ae_title,source_ip"#,
    )
    .bind(institution_id)
    .fetch_all(pool)
    .await?)
}

pub async fn retrieval_source(
    pool: &PgPool,
    institution_id: i64,
    device_id: Uuid,
) -> Result<DicomDevice, DbError> {
    sqlx::query_as(
        r#"SELECT id,institution_id,name,calling_ae_title,source_ip,modality_hint,status,
                  is_retrieval_source,retrieval_port,retrieval_use_tls,retrieval_ca_pem,
                  first_seen_at,last_seen_at,approved_at
           FROM dicom_devices
           WHERE institution_id=$1 AND id=$2 AND status='active' AND is_retrieval_source"#,
    )
    .bind(institution_id)
    .bind(device_id)
    .fetch_optional(pool)
    .await?
    .ok_or(DbError::NotFound)
}

/// Resolve a C-MOVE destination only from approved institution devices.
pub async fn move_destination_by_ae(
    pool: &PgPool,
    institution_id: i64,
    ae_title: &str,
) -> Result<Option<DicomDevice>, DbError> {
    Ok(sqlx::query_as(
        r#"SELECT id,institution_id,name,calling_ae_title,source_ip,modality_hint,status,
                  is_retrieval_source,retrieval_port,retrieval_use_tls,retrieval_ca_pem,
                  first_seen_at,last_seen_at,approved_at
           FROM dicom_devices
           WHERE institution_id=$1 AND status='active'
             AND calling_ae_title=$2 AND retrieval_port IS NOT NULL
           ORDER BY last_seen_at DESC LIMIT 1"#,
    )
    .bind(institution_id)
    .bind(ae_title.trim())
    .fetch_optional(pool)
    .await?)
}

pub async fn is_authorized_dimse_peer(
    pool: &PgPool,
    institution_id: i64,
    ae_title: &str,
    source_ip: &str,
) -> Result<bool, DbError> {
    Ok(sqlx::query_scalar(
        r#"SELECT EXISTS(
             SELECT 1 FROM dicom_devices
             WHERE institution_id=$1 AND status='active'
               AND calling_ae_title=$2 AND source_ip=$3)"#,
    )
    .bind(institution_id)
    .bind(ae_title.trim())
    .bind(source_ip)
    .fetch_one(pool)
    .await?)
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct SeriesSourceEntry {
    pub series_uid: String,
    pub study_uid: String,
    pub patient_id: String,
    pub patient_name: Option<String>,
    pub modality: Option<String>,
    pub description: Option<String>,
    pub instance_count: i64,
    pub source_status: String,
    pub device_name: Option<String>,
}

/// 列出序列的来源归属状态。`unattributed=true` 时只返回待归属
/// （needs_review / legacy_unattributed）的序列，供管理员控制台批量归属。
pub async fn list_series_sources(
    pool: &PgPool,
    institution_id: i64,
    unattributed: bool,
    limit: i64,
    offset: i64,
) -> Result<Vec<SeriesSourceEntry>, DbError> {
    Ok(sqlx::query_as(
        r#"SELECT se.series_instance_uid series_uid,st.study_instance_uid study_uid,
                  p.patient_id,p.name patient_name,se.modality,se.description,
                  (SELECT count(*) FROM instances i WHERE i.series_fk=se.id) instance_count,
                  se.source_status,d.name device_name
           FROM series se
           JOIN studies st ON st.id=se.study_fk
           JOIN patients p ON p.id=st.patient_fk
           LEFT JOIN dicom_devices d ON d.id=se.source_device_fk
           WHERE st.institution_id=$1
             AND (NOT $2 OR se.source_status IN ('needs_review','legacy_unattributed'))
           ORDER BY se.id DESC,st.study_date DESC NULLS LAST
           LIMIT $3 OFFSET $4"#,
    )
    .bind(institution_id)
    .bind(unattributed)
    .bind(limit.clamp(1, 500))
    .bind(offset.max(0))
    .fetch_all(pool)
    .await?)
}

pub async fn approve_device(
    pool: &PgPool,
    institution_id: i64,
    id: Uuid,
    input: ApproveDevice<'_>,
    actor_id: i64,
) -> Result<DicomDevice, DbError> {
    let mut tx = pool.begin().await?;
    let device = sqlx::query_as(
        r#"UPDATE dicom_devices SET name=$3,modality_hint=$4,status='active',
                  approved_by=$5,approved_at=COALESCE(approved_at,now())
           WHERE institution_id=$1 AND id=$2
           RETURNING id,institution_id,name,calling_ae_title,source_ip,modality_hint,status,
                     is_retrieval_source,retrieval_port,retrieval_use_tls,retrieval_ca_pem,
                     first_seen_at,last_seen_at,approved_at"#,
    )
    .bind(institution_id)
    .bind(id)
    .bind(input.name.trim())
    .bind(input.modality_hint.map(str::trim))
    .bind(actor_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(DbError::NotFound)?;
    sqlx::query(
        "UPDATE series SET source_status='trusted' WHERE source_device_fk=$1 AND source_status='pending'",
    ).bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(device)
}

pub async fn set_device_status(
    pool: &PgPool,
    institution_id: i64,
    id: Uuid,
    status: &str,
) -> Result<(), DbError> {
    let changed =
        sqlx::query("UPDATE dicom_devices SET status=$3 WHERE institution_id=$1 AND id=$2")
            .bind(institution_id)
            .bind(id)
            .bind(status)
            .execute(pool)
            .await?
            .rows_affected();
    if changed == 0 {
        Err(DbError::NotFound)
    } else {
        Ok(())
    }
}

#[derive(Debug, Clone)]
pub struct UpdateDevice<'a> {
    pub name: &'a str,
    pub calling_ae_title: Option<&'a str>,
    pub source_ip: &'a str,
    pub modality_hint: Option<&'a str>,
}

pub async fn update_device(
    pool: &PgPool,
    institution_id: i64,
    id: Uuid,
    input: UpdateDevice<'_>,
) -> Result<DicomDevice, DbError> {
    let name = input.name.trim();
    let source_ip = input.source_ip.trim();
    let modality_hint = input
        .modality_hint
        .map(str::trim)
        .filter(|value| !value.is_empty());
    if name.is_empty() || source_ip.is_empty() {
        return Err(DbError::Invalid("设备名称与来源 IP 不能为空".to_owned()));
    }
    let mut tx = pool.begin().await?;
    let current = sqlx::query_as::<_, DicomDevice>(
        r#"SELECT d.id,d.institution_id,d.name,d.calling_ae_title,d.source_ip,d.modality_hint,d.status,
                  d.is_retrieval_source,d.retrieval_port,d.retrieval_use_tls,d.retrieval_ca_pem,
                  d.first_seen_at,d.last_seen_at,d.approved_at,
                  (SELECT count(*) FROM series se WHERE se.source_device_fk=d.id) linked_series_count
           FROM dicom_devices d
           WHERE d.institution_id=$1 AND d.id=$2
           FOR UPDATE"#,
    )
    .bind(institution_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(DbError::NotFound)?;

    let next_ae = match input
        .calling_ae_title
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(ae) if ae != current.calling_ae_title => {
            if current.status != "pending" {
                return Err(DbError::Conflict(
                    "已批准或已禁用设备不可修改 AE Title".to_owned(),
                ));
            }
            if ae.chars().count() > 16 {
                return Err(DbError::Invalid("AE Title 不能超过 16 个字符".to_owned()));
            }
            ae.to_owned()
        }
        _ => current.calling_ae_title.clone(),
    };

    let updated = sqlx::query_as::<_, DicomDevice>(
        r#"UPDATE dicom_devices
           SET name=$3, calling_ae_title=$4, source_ip=$5, modality_hint=$6, updated_at=now()
           WHERE institution_id=$1 AND id=$2
           RETURNING id,institution_id,name,calling_ae_title,source_ip,modality_hint,status,
                     is_retrieval_source,retrieval_port,retrieval_use_tls,retrieval_ca_pem,
                     first_seen_at,last_seen_at,approved_at,
                     (SELECT count(*) FROM series se WHERE se.source_device_fk=id) linked_series_count"#,
    )
    .bind(institution_id)
    .bind(id)
    .bind(name)
    .bind(&next_ae)
    .bind(source_ip)
    .bind(modality_hint)
    .fetch_one(&mut *tx)
    .await
    .map_err(|error| match error {
        sqlx::Error::Database(db) if db.is_unique_violation() => {
            DbError::Conflict("设备已存在（同 AE Title + 来源 IP）".to_owned())
        }
        other => DbError::from(other),
    })?;
    tx.commit().await?;
    Ok(updated)
}

pub async fn delete_device(
    pool: &PgPool,
    institution_id: i64,
    id: Uuid,
) -> Result<DicomDevice, DbError> {
    let mut tx = pool.begin().await?;
    let device = sqlx::query_as::<_, DicomDevice>(
        r#"SELECT d.id,d.institution_id,d.name,d.calling_ae_title,d.source_ip,d.modality_hint,d.status,
                  d.is_retrieval_source,d.retrieval_port,d.retrieval_use_tls,d.retrieval_ca_pem,
                  d.first_seen_at,d.last_seen_at,d.approved_at,
                  (SELECT count(*) FROM series se WHERE se.source_device_fk=d.id) linked_series_count
           FROM dicom_devices d
           WHERE d.institution_id=$1 AND d.id=$2
           FOR UPDATE"#,
    )
    .bind(institution_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(DbError::NotFound)?;

    if device.is_retrieval_source {
        return Err(DbError::Conflict(
            "该设备已启用外部 PACS 检索源，请先停用检索源后再删除".to_owned(),
        ));
    }
    if device.linked_series_count > 0 {
        return Err(DbError::Conflict(format!(
            "该设备已关联 {} 个影像序列，禁止删除（可使用禁用功能）",
            device.linked_series_count
        )));
    }
    let route_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM dicom_route_destinations WHERE institution_id=$1 AND device_fk=$2",
    )
    .bind(institution_id)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if route_count > 0 {
        return Err(DbError::Conflict(format!(
            "该设备仍被 {route_count} 个 Router 目的地引用，请先解除关联后再删除"
        )));
    }
    sqlx::query("DELETE FROM user_device_grants WHERE device_fk=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM dicom_devices WHERE institution_id=$1 AND id=$2")
        .bind(institution_id)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(device)
}

pub async fn list_all_user_device_grants(
    pool: &PgPool,
    institution_id: i64,
) -> Result<HashMap<i64, Vec<Uuid>>, DbError> {
    let rows = sqlx::query(
        r#"SELECT g.user_fk, g.device_fk
           FROM user_device_grants g
           JOIN users u ON u.id=g.user_fk
           JOIN dicom_devices d ON d.id=g.device_fk
           WHERE u.institution_id=$1 AND d.institution_id=$1
           ORDER BY g.user_fk, g.device_fk"#,
    )
    .bind(institution_id)
    .fetch_all(pool)
    .await?;
    let mut map: HashMap<i64, Vec<Uuid>> = HashMap::new();
    for row in rows {
        let user_id: i64 = row.try_get("user_fk")?;
        let device_id: Uuid = row.try_get("device_fk")?;
        map.entry(user_id).or_default().push(device_id);
    }
    Ok(map)
}

pub async fn list_all_user_permissions(
    pool: &PgPool,
    institution_id: i64,
) -> Result<HashMap<i64, Vec<String>>, DbError> {
    let rows = sqlx::query(
        r#"SELECT p.user_fk, p.permission
           FROM user_permission_grants p
           JOIN users u ON u.id=p.user_fk
           WHERE u.institution_id=$1
           ORDER BY p.user_fk, p.permission"#,
    )
    .bind(institution_id)
    .fetch_all(pool)
    .await?;
    let mut map: HashMap<i64, Vec<String>> = HashMap::new();
    for row in rows {
        let user_id: i64 = row.try_get("user_fk")?;
        let permission: String = row.try_get("permission")?;
        map.entry(user_id).or_default().push(permission);
    }
    Ok(map)
}

pub async fn user_device_grants(
    pool: &PgPool,
    institution_id: i64,
    user_id: i64,
) -> Result<Vec<Uuid>, DbError> {
    Ok(sqlx::query_scalar(
        r#"SELECT g.device_fk FROM user_device_grants g
           JOIN users u ON u.id=g.user_fk
           JOIN dicom_devices d ON d.id=g.device_fk
           WHERE u.id=$1 AND u.institution_id=$2 AND d.institution_id=$2
           ORDER BY g.device_fk"#,
    )
    .bind(user_id)
    .bind(institution_id)
    .fetch_all(pool)
    .await?)
}

pub async fn replace_user_device_grants(
    pool: &PgPool,
    institution_id: i64,
    user_id: i64,
    device_ids: &[Uuid],
    actor_id: i64,
) -> Result<Vec<Uuid>, DbError> {
    let mut tx = pool.begin().await?;
    let owns_user: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM users WHERE id=$1 AND institution_id=$2)")
            .bind(user_id)
            .bind(institution_id)
            .fetch_one(&mut *tx)
            .await?;
    if !owns_user {
        return Err(DbError::NotFound);
    }
    let valid: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM dicom_devices WHERE institution_id=$1 AND id=ANY($2)",
    )
    .bind(institution_id)
    .bind(device_ids)
    .fetch_one(&mut *tx)
    .await?;
    if valid != device_ids.len() as i64 {
        return Err(DbError::Invalid("设备不属于当前机构".to_owned()));
    }
    sqlx::query("DELETE FROM user_device_grants WHERE user_fk=$1")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    for device_id in device_ids {
        sqlx::query(
            "INSERT INTO user_device_grants(user_fk,device_fk,granted_by) VALUES($1,$2,$3)",
        )
        .bind(user_id)
        .bind(device_id)
        .bind(actor_id)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(device_ids.to_vec())
}

/// Attach the immutable first origin and initialize the Series work item.
pub async fn record_dimse_origin(
    pool: &PgPool,
    institution_id: i64,
    sop_uid: &str,
    ae_title: &str,
    source_ip: &str,
) -> Result<(), DbError> {
    let device = observe_device(pool, institution_id, ae_title, source_ip).await?;
    let mut tx = pool.begin().await?;
    let row = sqlx::query(
        r#"SELECT i.id instance_id,se.id series_id,se.source_device_fk,se.source_status
           FROM instances i JOIN series se ON se.id=i.series_fk
           JOIN studies st ON st.id=se.study_fk
           WHERE i.sop_instance_uid=$1 AND st.institution_id=$2"#,
    )
    .bind(sop_uid)
    .bind(institution_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(DbError::NotFound)?;
    let instance_id: i64 = row.try_get("instance_id")?;
    let series_id: i64 = row.try_get("series_id")?;
    let prior: Option<Uuid> = row.try_get("source_device_fk")?;
    sqlx::query(
        r#"INSERT INTO dicom_instance_origins
           (instance_fk,device_fk,calling_ae_title,source_ip,ingress_kind)
           VALUES($1,$2,$3,$4,'dimse') ON CONFLICT(instance_fk) DO NOTHING"#,
    )
    .bind(instance_id)
    .bind(device.id)
    .bind(ae_title)
    .bind(source_ip)
    .execute(&mut *tx)
    .await?;
    let source_status = if device.status == "active" {
        "trusted"
    } else {
        "pending"
    };
    if let Some(prior) = prior {
        if prior != device.id {
            sqlx::query("UPDATE series SET source_status='needs_review' WHERE id=$1")
                .bind(series_id)
                .execute(&mut *tx)
                .await?;
        }
    } else {
        sqlx::query("UPDATE series SET source_device_fk=$2,source_status=$3 WHERE id=$1")
            .bind(series_id)
            .bind(device.id)
            .bind(source_status)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query(
        r#"INSERT INTO diagnostic_work_items(id,institution_id,series_fk)
           VALUES($1,$2,$3) ON CONFLICT(institution_id,series_fk) DO NOTHING"#,
    )
    .bind(Uuid::new_v4())
    .bind(institution_id)
    .bind(series_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

pub async fn resolve_series_source(
    pool: &PgPool,
    institution_id: i64,
    series_uid: &str,
    device_id: Uuid,
) -> Result<(), DbError> {
    let changed = sqlx::query(
        r#"UPDATE series se SET source_device_fk=$3,source_status='trusted'
           FROM studies st,dicom_devices d
           WHERE se.study_fk=st.id AND st.institution_id=$1 AND se.series_instance_uid=$2
             AND d.id=$3 AND d.institution_id=$1 AND d.status='active'"#,
    )
    .bind(institution_id)
    .bind(series_uid)
    .bind(device_id)
    .execute(pool)
    .await?
    .rows_affected();
    if changed == 0 {
        Err(DbError::NotFound)
    } else {
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ClinicalWorkItem {
    pub id: Uuid,
    pub series_uid: String,
    pub study_uid: String,
    pub patient_id: String,
    pub patient_name: Option<String>,
    pub modality: Option<String>,
    pub series_description: Option<String>,
    pub device_id: Uuid,
    pub device_name: String,
    pub received_date: NaiveDate,
    pub status: String,
    pub assignee_id: Option<i64>,
    pub assignee_name: Option<String>,
    pub revision: i32,
}

pub async fn list_clinical_work(
    pool: &PgPool,
    institution_id: i64,
    user_id: i64,
    is_admin: bool,
    date: NaiveDate,
    status: Option<&str>,
) -> Result<Vec<ClinicalWorkItem>, DbError> {
    Ok(sqlx::query_as(
        r#"SELECT w.id,se.series_instance_uid series_uid,st.study_instance_uid study_uid,
                  p.patient_id,p.name patient_name,se.modality,se.description series_description,
                  d.id device_id,d.name device_name,(MIN(i.received_at) AT TIME ZONE ins.timezone)::date received_date,
                  w.status,w.assignee_fk assignee_id,u.display_name assignee_name,w.revision
           FROM diagnostic_work_items w JOIN series se ON se.id=w.series_fk
           JOIN studies st ON st.id=se.study_fk JOIN patients p ON p.id=st.patient_fk
           JOIN institutions ins ON ins.id=w.institution_id
           JOIN dicom_devices d ON d.id=se.source_device_fk AND d.status='active'
           JOIN instances i ON i.series_fk=se.id LEFT JOIN users u ON u.id=w.assignee_fk
           WHERE w.institution_id=$1 AND se.source_status='trusted'
             AND ($3 OR EXISTS(SELECT 1 FROM user_device_grants g
                               WHERE g.user_fk=$2 AND g.device_fk=d.id))
             AND NOT EXISTS(
                    SELECT 1 FROM study_qc q WHERE q.institution_id=st.institution_id
                      AND q.study_fk=st.id
                      AND q.status IN ('qc_failed','waiting_resend','needs_manual_review')
                  )
             AND ($5::TEXT IS NULL OR w.status=$5)
           GROUP BY w.id,se.id,st.id,p.id,d.id,u.id,ins.timezone
           HAVING (MIN(i.received_at) AT TIME ZONE ins.timezone)::date=$4
           ORDER BY MIN(i.received_at),w.id"#,
    ).bind(institution_id).bind(user_id).bind(is_admin).bind(date).bind(status)
      .fetch_all(pool).await?)
}

/// 按序列查工作项（供报告面板显示领取状态，不按日期过滤——历史数据也要能领）。
/// 可见性与工作列表一致：来源可信 + 设备已批准 + 用户有该设备授权（管理员除外）。
pub async fn work_item_for_series(
    pool: &PgPool,
    institution_id: i64,
    user_id: i64,
    is_admin: bool,
    series_uid: &str,
) -> Result<Option<ClinicalWorkItem>, DbError> {
    Ok(sqlx::query_as(
        r#"SELECT w.id,se.series_instance_uid series_uid,st.study_instance_uid study_uid,
                  p.patient_id,p.name patient_name,se.modality,se.description series_description,
                  d.id device_id,d.name device_name,(MIN(i.received_at) AT TIME ZONE ins.timezone)::date received_date,
                  w.status,w.assignee_fk assignee_id,u.display_name assignee_name,w.revision
           FROM diagnostic_work_items w JOIN series se ON se.id=w.series_fk
           JOIN studies st ON st.id=se.study_fk JOIN patients p ON p.id=st.patient_fk
           JOIN institutions ins ON ins.id=w.institution_id
           JOIN dicom_devices d ON d.id=se.source_device_fk AND d.status='active'
           JOIN instances i ON i.series_fk=se.id LEFT JOIN users u ON u.id=w.assignee_fk
           WHERE w.institution_id=$1 AND se.series_instance_uid=$2 AND se.source_status='trusted'
             AND ($4 OR EXISTS(SELECT 1 FROM user_device_grants g
                               WHERE g.user_fk=$3 AND g.device_fk=d.id))
             AND NOT EXISTS(
                    SELECT 1 FROM study_qc q WHERE q.institution_id=st.institution_id
                      AND q.study_fk=st.id
                      AND q.status IN ('qc_failed','waiting_resend','needs_manual_review')
                  )
           GROUP BY w.id,se.id,st.id,p.id,d.id,u.id,ins.timezone
           ORDER BY w.id"#,
    )
    .bind(institution_id)
    .bind(series_uid)
    .bind(user_id)
    .bind(is_admin)
    .fetch_optional(pool)
    .await?)
}

/// 列出某检查（Study）下所有序列的工作项（报告按检查一份，领取也按检查）。
/// 可见性与按序列版本一致：来源可信 + 设备已批准 + 用户有该设备授权（管理员除外）。
pub async fn study_work_items(
    pool: &PgPool,
    institution_id: i64,
    user_id: i64,
    is_admin: bool,
    study_uid: &str,
) -> Result<Vec<ClinicalWorkItem>, DbError> {
    Ok(sqlx::query_as(
        r#"SELECT w.id,se.series_instance_uid series_uid,st.study_instance_uid study_uid,
                  p.patient_id,p.name patient_name,se.modality,se.description series_description,
                  d.id device_id,d.name device_name,(MIN(i.received_at) AT TIME ZONE ins.timezone)::date received_date,
                  w.status,w.assignee_fk assignee_id,u.display_name assignee_name,w.revision
           FROM diagnostic_work_items w JOIN series se ON se.id=w.series_fk
           JOIN studies st ON st.id=se.study_fk JOIN patients p ON p.id=st.patient_fk
           JOIN institutions ins ON ins.id=w.institution_id
           JOIN dicom_devices d ON d.id=se.source_device_fk AND d.status='active'
           JOIN instances i ON i.series_fk=se.id LEFT JOIN users u ON u.id=w.assignee_fk
           WHERE w.institution_id=$1 AND st.study_instance_uid=$2 AND se.source_status='trusted'
             AND ($4 OR EXISTS(SELECT 1 FROM user_device_grants g
                               WHERE g.user_fk=$3 AND g.device_fk=d.id))
             AND NOT EXISTS(
                    SELECT 1 FROM study_qc q WHERE q.institution_id=st.institution_id
                      AND q.study_fk=st.id
                      AND q.status IN ('qc_failed','waiting_resend','needs_manual_review')
                  )
           GROUP BY w.id,se.id,st.id,p.id,d.id,u.id,ins.timezone
           ORDER BY se.id"#,
    )
    .bind(institution_id)
    .bind(study_uid)
    .bind(user_id)
    .bind(is_admin)
    .fetch_all(pool)
    .await?)
}

/// 领取检查下所有 pending 工作项（报告按检查，领取一次性覆盖全部序列）。
/// 返回成功领取的数量。
pub async fn claim_study(
    pool: &PgPool,
    institution_id: i64,
    study_uid: &str,
    user_id: i64,
) -> Result<usize, DbError> {
    let changed = sqlx::query(
        r#"UPDATE diagnostic_work_items w SET status='claimed',assignee_fk=$3,
                  claimed_at=now(),revision=revision+1
           FROM series se,studies st,dicom_devices d
           WHERE w.institution_id=$1 AND w.series_fk=se.id AND se.study_fk=st.id
             AND st.study_instance_uid=$2 AND se.source_device_fk=d.id
             AND se.source_status='trusted' AND d.status='active'
             AND w.status='pending'
             AND EXISTS(SELECT 1 FROM user_device_grants g
                        WHERE g.user_fk=$3 AND g.device_fk=d.id)
             AND NOT EXISTS(
                    SELECT 1 FROM study_qc q WHERE q.institution_id=st.institution_id
                      AND q.study_fk=st.id
                      AND q.status IN ('qc_failed','waiting_resend','needs_manual_review')
                  )"#,
    )
    .bind(institution_id)
    .bind(study_uid)
    .bind(user_id)
    .execute(pool)
    .await?
    .rows_affected();
    Ok(changed as usize)
}

/// 释放检查下所有由当前用户领取的工作项（存在草稿/修订中报告时整体拒绝）。
pub async fn release_study(
    pool: &PgPool,
    institution_id: i64,
    study_uid: &str,
    actor_id: i64,
) -> Result<(), DbError> {
    let changed = sqlx::query(
        r#"UPDATE diagnostic_work_items w SET status='pending',assignee_fk=NULL,claimed_at=NULL,
                  revision=revision+1
           FROM series se,studies st
           WHERE w.institution_id=$1 AND w.series_fk=se.id AND se.study_fk=st.id
             AND st.study_instance_uid=$2
             AND w.status IN ('claimed','reporting') AND w.assignee_fk=$3
             AND NOT EXISTS(SELECT 1 FROM diagnostic_reports r
                            WHERE r.study_fk=st.id AND r.status IN ('draft','returned','amending'))"#,
    )
    .bind(institution_id)
    .bind(study_uid)
    .bind(actor_id)
    .execute(pool)
    .await?
    .rows_affected();
    if changed == 0 {
        Err(DbError::Conflict(
            "无可释放的工作项，或存在草稿/修订中报告".to_owned(),
        ))
    } else {
        Ok(())
    }
}

pub async fn claim_work_item(
    pool: &PgPool,
    institution_id: i64,
    work_id: Uuid,
    user_id: i64,
    expected_revision: i32,
) -> Result<(), DbError> {
    let changed = sqlx::query(
        r#"UPDATE diagnostic_work_items w SET status='claimed',assignee_fk=$3,
                  claimed_at=now(),revision=revision+1
           FROM series se,studies st,dicom_devices d
           WHERE w.id=$2 AND w.institution_id=$1 AND w.series_fk=se.id AND se.study_fk=st.id
             AND se.source_device_fk=d.id AND se.source_status='trusted' AND d.status='active'
             AND w.status='pending' AND w.revision=$4
             AND EXISTS(SELECT 1 FROM user_device_grants g
                        WHERE g.user_fk=$3 AND g.device_fk=d.id)
             AND NOT EXISTS(
                    SELECT 1 FROM study_qc q WHERE q.institution_id=st.institution_id
                      AND q.study_fk=st.id
                      AND q.status IN ('qc_failed','waiting_resend','needs_manual_review')
                  )"#,
    )
    .bind(institution_id)
    .bind(work_id)
    .bind(user_id)
    .bind(expected_revision)
    .execute(pool)
    .await?
    .rows_affected();
    if changed == 0 {
        Err(DbError::Conflict("工作项已被领取或版本已变化".to_owned()))
    } else {
        Ok(())
    }
}

pub async fn release_work_item(
    pool: &PgPool,
    institution_id: i64,
    work_id: Uuid,
    actor_id: i64,
    is_admin: bool,
    expected_revision: i32,
) -> Result<(), DbError> {
    let changed = sqlx::query(
        r#"UPDATE diagnostic_work_items SET status='pending',assignee_fk=NULL,claimed_at=NULL,
                  revision=revision+1
           WHERE id=$1 AND institution_id=$2 AND revision=$3
             AND status IN ('claimed','reporting') AND ($5 OR assignee_fk=$4)
             AND NOT EXISTS(SELECT 1 FROM diagnostic_reports r
                            JOIN diagnostic_report_series rs ON rs.report_fk=r.id
                            WHERE rs.series_fk=diagnostic_work_items.series_fk
                              AND r.status IN ('draft','returned','amending'))"#,
    )
    .bind(work_id)
    .bind(institution_id)
    .bind(expected_revision)
    .bind(actor_id)
    .bind(is_admin)
    .execute(pool)
    .await?
    .rows_affected();
    if changed == 0 {
        Err(DbError::Conflict(
            "工作项不可释放、存在草稿或版本已变化".to_owned(),
        ))
    } else {
        Ok(())
    }
}

pub async fn assign_work_item(
    pool: &PgPool,
    institution_id: i64,
    work_id: Uuid,
    doctor_id: i64,
    expected_revision: i32,
) -> Result<(), DbError> {
    let changed = sqlx::query(
        r#"UPDATE diagnostic_work_items w SET status='claimed',assignee_fk=$3,claimed_at=now(),
                  revision=revision+1
           FROM series se,studies st,dicom_devices d,users u
           WHERE w.id=$1 AND w.institution_id=$2 AND w.revision=$4 AND w.series_fk=se.id
             AND se.study_fk=st.id AND st.institution_id=$2
             AND se.source_device_fk=d.id AND se.source_status='trusted' AND d.status='active'
             AND u.id=$3 AND u.institution_id=$2 AND u.role='radiologist' AND u.is_active
             AND EXISTS(SELECT 1 FROM user_device_grants g WHERE g.user_fk=u.id AND g.device_fk=d.id)
             AND NOT EXISTS(
                 SELECT 1 FROM study_qc q WHERE q.institution_id=st.institution_id
                   AND q.study_fk=st.id
                   AND q.status IN ('qc_failed','waiting_resend','needs_manual_review'))
             AND NOT EXISTS(SELECT 1 FROM diagnostic_reports r
                 JOIN diagnostic_report_series rs ON rs.report_fk=r.id
                 WHERE rs.series_fk=se.id AND r.status IN ('draft','returned','amending'))"#,
    ).bind(work_id).bind(institution_id).bind(doctor_id).bind(expected_revision)
      .execute(pool).await?.rows_affected();
    if changed == 0 {
        Err(DbError::Conflict("无法转派给该医生或版本已变化".to_owned()))
    } else {
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct DiagnosticReport {
    pub id: Uuid,
    pub study_uid: String,
    pub author_id: i64,
    pub author_name: String,
    pub reviewer_id: Option<i64>,
    pub reviewer_name: Option<String>,
    pub status: String,
    pub findings: String,
    pub impression: String,
    pub recommendation: Option<String>,
    pub revision: i32,
    pub access_incomplete: bool,
    pub is_positive: bool,
    pub template_payload: Option<Value>,
    pub submitted_at: Option<DateTime<Utc>>,
    pub reviewed_at: Option<DateTime<Utc>>,
    pub review_comment: Option<String>,
    pub reviewer_modified: bool,
    pub review_required: bool,
    pub can_review: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// 一次 LLM 起草调用的不可变追踪摘要。候选正文受报告访问权限保护，
/// 不把原始 prompt 或 provider 响应写入普通日志。
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ReportAiRun {
    pub id: Uuid,
    pub report_id: Uuid,
    pub requested_by: i64,
    pub template_id: Uuid,
    pub template_version: i32,
    pub idempotency_key: String,
    pub provider: String,
    pub model_version: String,
    pub prompt_version: String,
    pub input_schema_hash: String,
    pub input_content_hash: String,
    pub output_content_hash: Option<String>,
    pub output_payload: Option<Value>,
    pub status: String,
    pub error_code: Option<String>,
    pub latency_ms: Option<i32>,
    pub applied_by: Option<i64>,
    pub applied_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub completed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone)]
pub struct ReportAiContext {
    pub report_id: Uuid,
    pub study_uid: String,
    pub revision: i32,
    pub author_id: i64,
    pub template_id: Uuid,
    pub template_version: i32,
    pub template_payload: Value,
}

pub struct PrepareReportAiRunParams<'a> {
    pub institution_id: i64,
    pub report_id: Uuid,
    pub author_id: i64,
    pub revision: i32,
    pub idempotency_key: &'a str,
    pub provider: &'a str,
    pub model_version: &'a str,
    pub prompt_version: &'a str,
    pub input_schema_hash: &'a str,
    pub input_content_hash: &'a str,
}

/// 锁定作者当前草稿并创建一次 running AI 记录。
/// 同一幂等键若已经成功，直接返回历史结果，避免重复向 provider 发送临床文本。
pub async fn prepare_report_ai_run(
    pool: &PgPool,
    params: PrepareReportAiRunParams<'_>,
) -> Result<(ReportAiContext, ReportAiRun), DbError> {
    let PrepareReportAiRunParams {
        institution_id,
        report_id,
        author_id,
        revision,
        idempotency_key,
        provider,
        model_version,
        prompt_version,
        input_schema_hash,
        input_content_hash,
    } = params;
    if idempotency_key.trim().is_empty() || idempotency_key.chars().count() > 128 {
        return Err(DbError::Invalid("AI 幂等键无效".to_owned()));
    }
    let mut tx = pool.begin().await?;
    let row = sqlx::query(
        r#"SELECT r.id,r.revision,r.author_fk,r.status,st.study_instance_uid,
                  r.template_payload
           FROM diagnostic_reports r
           JOIN studies st ON st.id=r.study_fk AND st.institution_id=r.institution_id
           WHERE r.id=$1 AND r.institution_id=$2 AND r.author_fk=$3
           FOR UPDATE OF r"#,
    )
    .bind(report_id)
    .bind(institution_id)
    .bind(author_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(DbError::NotFound)?;
    let current_revision: i32 = row.try_get("revision")?;
    let status: String = row.try_get("status")?;
    if current_revision != revision || !matches!(status.as_str(), "draft" | "returned" | "amending")
    {
        return Err(DbError::Conflict(
            "报告版本已变化或当前不可生成 AI 草稿".to_owned(),
        ));
    }
    let template_payload: Value = row
        .try_get::<Option<Value>, _>("template_payload")?
        .ok_or_else(|| DbError::Invalid("AI 起草要求先选择结构化模板".to_owned()))?;
    let template_id = template_payload
        .get("template_id")
        .and_then(Value::as_str)
        .and_then(|value| Uuid::parse_str(value).ok())
        .ok_or_else(|| DbError::Invalid("结构化报告缺少有效模板 ID".to_owned()))?;
    let template_version = template_payload
        .get("template_version")
        .and_then(Value::as_i64)
        .filter(|value| *value > 0 && *value <= i32::MAX as i64)
        .map(|value| value as i32)
        .ok_or_else(|| DbError::Invalid("结构化报告缺少有效模板版本".to_owned()))?;

    let existing: Option<ReportAiRun> = sqlx::query_as(
        r#"SELECT id,report_fk report_id,requested_by,template_id,template_version,
                  idempotency_key,provider,model_version,prompt_version,
                  input_schema_hash,input_content_hash,output_content_hash,
                  output_payload,status,error_code,latency_ms,applied_by,applied_at,
                  created_at,completed_at
           FROM report_ai_runs
           WHERE institution_id=$1 AND report_fk=$2 AND idempotency_key=$3"#,
    )
    .bind(institution_id)
    .bind(report_id)
    .bind(idempotency_key)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(run) = existing {
        if run.status == "succeeded" {
            tx.commit().await?;
            let context = ReportAiContext {
                report_id,
                study_uid: row.try_get("study_instance_uid")?,
                revision,
                author_id,
                template_id,
                template_version,
                template_payload,
            };
            return Ok((context, run));
        }
        return Err(DbError::Conflict("该 AI 幂等键已有进行中的调用".to_owned()));
    }

    let run: ReportAiRun = sqlx::query_as(
        r#"INSERT INTO report_ai_runs(
             institution_id,report_fk,requested_by,template_id,template_version,
             idempotency_key,provider,model_version,prompt_version,
             input_schema_hash,input_content_hash,status)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'running')
           RETURNING id,report_fk report_id,requested_by,template_id,template_version,
                     idempotency_key,provider,model_version,prompt_version,
                     input_schema_hash,input_content_hash,output_content_hash,
                     output_payload,status,error_code,latency_ms,applied_by,applied_at,
                     created_at,completed_at"#,
    )
    .bind(institution_id)
    .bind(report_id)
    .bind(author_id)
    .bind(template_id)
    .bind(template_version)
    .bind(idempotency_key)
    .bind(provider)
    .bind(model_version)
    .bind(prompt_version)
    .bind(input_schema_hash)
    .bind(input_content_hash)
    .fetch_one(&mut *tx)
    .await
    .map_err(|error| match error {
        sqlx::Error::Database(db) if db.is_unique_violation() => {
            DbError::Conflict("该 AI 幂等键已有进行中的调用".to_owned())
        }
        other => DbError::from(other),
    })?;
    let context = ReportAiContext {
        report_id,
        study_uid: row.try_get("study_instance_uid")?,
        revision,
        author_id,
        template_id,
        template_version,
        template_payload,
    };
    tx.commit().await?;
    Ok((context, run))
}

pub async fn complete_report_ai_run(
    pool: &PgPool,
    params: CompleteReportAiRunParams<'_>,
) -> Result<(), DbError> {
    let CompleteReportAiRunParams {
        institution_id,
        run_id,
        output_payload,
        output_content_hash,
        status,
        error_code,
        latency_ms,
    } = params;
    if !matches!(status, "succeeded" | "failed" | "cancelled") {
        return Err(DbError::Invalid("AI 运行状态无效".to_owned()));
    }
    sqlx::query(
        r#"UPDATE report_ai_runs
           SET status=$3,output_payload=$4,output_content_hash=$5,error_code=$6,
               latency_ms=$7,completed_at=now()
           WHERE id=$1 AND institution_id=$2 AND status='running'"#,
    )
    .bind(run_id)
    .bind(institution_id)
    .bind(status)
    .bind(output_payload)
    .bind(output_content_hash)
    .bind(error_code)
    .bind(latency_ms)
    .execute(pool)
    .await?;
    Ok(())
}

pub struct CompleteReportAiRunParams<'a> {
    pub institution_id: i64,
    pub run_id: Uuid,
    pub output_payload: Option<&'a Value>,
    pub output_content_hash: Option<&'a str>,
    pub status: &'a str,
    pub error_code: Option<&'a str>,
    pub latency_ms: i32,
}

pub async fn mark_report_ai_applied(
    pool: &PgPool,
    institution_id: i64,
    report_id: Uuid,
    run_id: Uuid,
    user_id: i64,
) -> Result<(), DbError> {
    let updated = sqlx::query(
        r#"UPDATE report_ai_runs
           SET applied_by=$5,applied_at=now()
           WHERE id=$1 AND institution_id=$2 AND report_fk=$3
             AND requested_by=$4 AND status='succeeded'"#,
    )
    .bind(run_id)
    .bind(institution_id)
    .bind(report_id)
    .bind(user_id)
    .bind(user_id)
    .execute(pool)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(DbError::Conflict("AI 候选不存在或已失效".to_owned()));
    }
    Ok(())
}

pub async fn create_report(
    pool: &PgPool,
    institution_id: i64,
    author_id: i64,
    study_uid: &str,
    series_uids: &[String],
    template_payload: Option<Value>,
    is_positive: bool,
) -> Result<DiagnosticReport, DbError> {
    if series_uids.is_empty() {
        return Err(DbError::Invalid("报告至少覆盖一个序列".to_owned()));
    }
    let mut tx = pool.begin().await?;
    let study_id: i64 = sqlx::query_scalar(
        "SELECT id FROM studies WHERE institution_id=$1 AND study_instance_uid=$2 FOR UPDATE",
    )
    .bind(institution_id)
    .bind(study_uid)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(DbError::NotFound)?;
    // 授权校验：覆盖的序列必须来源可信 + 设备已批准 + 医生有设备授权（不再要求领取）。
    let rows = sqlx::query(
        r#"SELECT se.id FROM series se
           JOIN dicom_devices d ON d.id=se.source_device_fk AND d.status='active'
           JOIN user_device_grants g ON g.device_fk=d.id AND g.user_fk=$3
           JOIN users u ON u.id=$3 AND u.institution_id=$1 AND u.role='radiologist' AND u.is_active
           WHERE se.study_fk=$2 AND se.series_instance_uid=ANY($4)
             AND se.source_status='trusted'
             AND NOT EXISTS(
                    SELECT 1 FROM study_qc q WHERE q.institution_id=$1 AND q.study_fk=$2
                      AND q.status IN ('qc_failed','waiting_resend','needs_manual_review')
                  )"#,
    )
    .bind(institution_id)
    .bind(study_id)
    .bind(author_id)
    .bind(series_uids)
    .fetch_all(&mut *tx)
    .await?;
    if rows.len() != series_uids.len() {
        return Err(DbError::Invalid("序列未全部获权".to_owned()));
    }
    let total: i64 = sqlx::query_scalar("SELECT count(*) FROM series WHERE study_fk=$1")
        .bind(study_id)
        .fetch_one(&mut *tx)
        .await?;
    let id = Uuid::new_v4();
    let report: DiagnosticReport = sqlx::query_as(
        r#"INSERT INTO diagnostic_reports(id,institution_id,study_fk,author_fk,access_incomplete,
                   template_payload,is_positive)
           VALUES($1,$2,$3,$4,$5,$6,$7)
           RETURNING id,$8::TEXT study_uid,author_fk author_id,
                     (SELECT COALESCE(display_name,username) FROM users WHERE id=author_fk) author_name,
                     reviewer_fk reviewer_id,NULL::TEXT reviewer_name,status,findings,impression,
                     recommendation,revision,access_incomplete,is_positive,template_payload,
                     submitted_at,reviewed_at,review_comment,false reviewer_modified,
                     (SELECT review_required FROM institutions WHERE id=$2) review_required,
                     false can_review,
                     created_at,updated_at"#,
    )
    .bind(id)
    .bind(institution_id)
    .bind(study_id)
    .bind(author_id)
    .bind(total != series_uids.len() as i64)
    .bind(&template_payload)
    .bind(is_positive)
    .bind(study_uid)
    .fetch_one(&mut *tx)
    .await
    .map_err(|error| match error {
        sqlx::Error::Database(db) if db.is_unique_violation() => {
            DbError::Conflict("该检查已有报告".to_owned())
        }
        other => DbError::from(other),
    })?;
    for row in rows {
        let series_id: i64 = row.try_get("id")?;
        sqlx::query("INSERT INTO diagnostic_report_series(report_fk,series_fk) VALUES($1,$2)")
            .bind(id)
            .bind(series_id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(report)
}

pub async fn list_reports(
    pool: &PgPool,
    institution_id: i64,
    user_id: i64,
    is_admin: bool,
    study_uid: &str,
) -> Result<Vec<DiagnosticReport>, DbError> {
    Ok(sqlx::query_as(
        r#"SELECT r.id,st.study_instance_uid study_uid,r.author_fk author_id,
                  COALESCE(au.display_name,au.username) author_name,
                  r.reviewer_fk reviewer_id,COALESCE(ru.display_name,ru.username) reviewer_name,r.status,
                  r.findings,r.impression,r.recommendation,r.revision,r.access_incomplete,
                  r.is_positive,r.template_payload,r.submitted_at,r.reviewed_at,r.review_comment,
                  EXISTS(SELECT 1 FROM report_review_events e
                         WHERE e.report_fk=r.id AND e.action='reviewer_modified') reviewer_modified,
                  inst.review_required,
                  (EXISTS(SELECT 1 FROM users admin_reviewer WHERE admin_reviewer.id=$3
                            AND admin_reviewer.institution_id=$1 AND admin_reviewer.role='admin'
                            AND admin_reviewer.is_active)
                   OR EXISTS(SELECT 1 FROM user_permission_grants pg JOIN users reviewer ON reviewer.id=pg.user_fk
                             WHERE pg.user_fk=$3 AND pg.permission='review_report'
                               AND reviewer.institution_id=$1 AND reviewer.role='radiologist'
                               AND reviewer.is_active)) can_review,
                  r.created_at,r.updated_at
           FROM diagnostic_reports r JOIN studies st ON st.id=r.study_fk
           JOIN institutions inst ON inst.id=r.institution_id
           JOIN users au ON au.id=r.author_fk LEFT JOIN users ru ON ru.id=r.reviewer_fk
           WHERE r.institution_id=$1 AND st.study_instance_uid=$2
             AND (NOT EXISTS(
                    SELECT 1 FROM study_qc q WHERE q.institution_id=st.institution_id
                      AND q.study_fk=st.id
                      AND q.status IN ('qc_failed','waiting_resend','needs_manual_review')
                  ) OR $4 OR EXISTS(
                    SELECT 1 FROM users vu WHERE vu.id=$3 AND vu.institution_id=st.institution_id
                      AND vu.is_active
                      AND (vu.role='technician' OR (vu.role='radiologist' AND EXISTS(
                        SELECT 1 FROM user_permission_grants pg
                        WHERE pg.user_fk=vu.id AND pg.permission='view_abnormal_studies')))
                  ))
             AND ($4 OR (EXISTS(
               SELECT 1 FROM diagnostic_report_series rs WHERE rs.report_fk=r.id)
               AND NOT EXISTS(
                 SELECT 1 FROM diagnostic_report_series rs JOIN series se ON se.id=rs.series_fk
                 LEFT JOIN dicom_devices d ON d.id=se.source_device_fk
                   AND d.institution_id=$1 AND d.status='active'
                 LEFT JOIN user_device_grants g ON g.device_fk=d.id AND g.user_fk=$3
                 WHERE rs.report_fk=r.id
                   AND (se.study_fk<>r.study_fk OR se.source_status<>'trusted'
                        OR d.id IS NULL OR g.user_fk IS NULL)))
               OR (r.author_fk=$3 AND NOT EXISTS(
                 SELECT 1 FROM diagnostic_report_series rs WHERE rs.report_fk=r.id)))
           ORDER BY r.updated_at DESC,r.id"#,
    )
    .bind(institution_id)
    .bind(study_uid)
    .bind(user_id)
    .bind(is_admin)
    .fetch_all(pool)
    .await?)
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ReportVersion {
    pub id: Uuid,
    pub report_id: Uuid,
    pub version_number: i32,
    pub findings: String,
    pub impression: String,
    pub recommendation: Option<String>,
    pub covered_series_uids: Vec<String>,
    pub access_incomplete: bool,
    pub is_positive: bool,
    pub amendment_reason: Option<String>,
    pub signed_by: i64,
    pub signed_at: DateTime<Utc>,
    pub reviewed_by: Option<i64>,
    pub reviewed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ReportReviewEvent {
    pub id: i64,
    pub report_id: Uuid,
    pub actor_id: i64,
    pub actor_name: String,
    pub action: String,
    pub comment: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ReportTemplate {
    pub id: Uuid,
    pub name: String,
    pub modality: String,
    pub body_part: Option<String>,
    pub version: i32,
    pub structure: Value,
    pub builtin: bool,
    pub status: String,
    pub active_version: i32,
    pub revision: i32,
    pub source: Value,
    pub draft_exists: bool,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ReportTemplateVersion {
    pub id: Uuid,
    pub template_id: Uuid,
    pub version: i32,
    pub name: String,
    pub modality: String,
    pub body_part: Option<String>,
    pub structure: Value,
    pub source: Value,
    pub created_by: Option<i64>,
    pub created_at: DateTime<Utc>,
}

/// 列出机构内的报告模板；`modality` 为 None 时返回全部。
/// 仅供「新建报告时选模板」，历史报告的渲染不依赖本表（设计不变量 I1）。
pub async fn list_report_templates(
    pool: &PgPool,
    institution_id: i64,
    modality: Option<&str>,
) -> Result<Vec<ReportTemplate>, DbError> {
    Ok(sqlx::query_as(
        r#"SELECT t.id,t.name,t.modality,t.body_part,t.version,t.structure,t.builtin,
                  t.status,t.active_version,t.revision,t.source,
                  false AS draft_exists
           FROM report_templates t
           WHERE t.institution_id=$1 AND t.status='active'
             AND ($2::text IS NULL OR t.modality=$2)
           ORDER BY t.modality,t.name"#,
    )
    .bind(institution_id)
    .bind(modality)
    .fetch_all(pool)
    .await?)
}

/// 管理员工作台使用的模板清单，包含生命周期和来源信息。
pub async fn list_report_templates_admin(
    pool: &PgPool,
    institution_id: i64,
    actor_id: i64,
    modality: Option<&str>,
) -> Result<Vec<ReportTemplate>, DbError> {
    Ok(sqlx::query_as(
        r#"SELECT t.id,COALESCE(d.name,t.name) AS name,
                  COALESCE(d.modality,t.modality) AS modality,
                  COALESCE(d.body_part,t.body_part) AS body_part,
                  t.version,COALESCE(d.structure,t.structure) AS structure,t.builtin,
                  t.status,t.active_version,t.revision,COALESCE(d.source,t.source) AS source,
                  (d.id IS NOT NULL) AS draft_exists
           FROM report_templates t
           LEFT JOIN report_template_drafts d
             ON d.template_fk=t.id AND d.created_by=$2
           WHERE t.institution_id=$1 AND ($3::text IS NULL OR t.modality=$3)
           ORDER BY t.status,t.modality,t.name"#,
    )
    .bind(institution_id)
    .bind(actor_id)
    .bind(modality)
    .fetch_all(pool)
    .await?)
}

pub async fn list_report_template_versions(
    pool: &PgPool,
    institution_id: i64,
    template_id: Uuid,
) -> Result<Vec<ReportTemplateVersion>, DbError> {
    Ok(sqlx::query_as(
        r#"SELECT v.id,v.template_fk AS template_id,v.version,v.name,v.modality,v.body_part,
                  v.structure,v.source,v.created_by,v.created_at
           FROM report_template_versions v
           JOIN report_templates t ON t.id=v.template_fk
           WHERE t.id=$1 AND t.institution_id=$2
           ORDER BY v.version DESC"#,
    )
    .bind(template_id)
    .bind(institution_id)
    .fetch_all(pool)
    .await?)
}

pub async fn save_report_template_draft(
    pool: &PgPool,
    params: SaveReportTemplateDraftParams<'_>,
) -> Result<ReportTemplate, DbError> {
    let SaveReportTemplateDraftParams {
        institution_id,
        template_id,
        actor_id,
        name,
        body_part,
        structure,
        source,
    } = params;
    let mut tx = pool.begin().await?;
    let template = sqlx::query_as::<_, ReportTemplate>(
        r#"SELECT t.id,t.name,t.modality,t.body_part,t.version,t.structure,t.builtin,
                  t.status,t.active_version,t.revision,t.source,
                  false AS draft_exists
           FROM report_templates t
           WHERE t.id=$1 AND t.institution_id=$2
           FOR UPDATE"#,
    )
    .bind(template_id)
    .bind(institution_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(DbError::NotFound)?;
    if template.status == "archived" {
        return Err(DbError::Conflict("归档模板不能编辑".into()));
    }
    sqlx::query(
        r#"INSERT INTO report_template_drafts
             (template_fk,base_version,name,modality,body_part,structure,source,created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT (template_fk,created_by) DO UPDATE SET
             base_version=EXCLUDED.base_version,name=EXCLUDED.name,modality=EXCLUDED.modality,
             body_part=EXCLUDED.body_part,structure=EXCLUDED.structure,source=EXCLUDED.source,
             updated_at=now()"#,
    )
    .bind(template_id)
    .bind(template.active_version)
    .bind(name)
    .bind(&template.modality)
    .bind(body_part)
    .bind(structure)
    .bind(source)
    .bind(actor_id)
    .execute(&mut *tx)
    .await?;
    let result = sqlx::query_as::<_, ReportTemplate>(
        r#"SELECT t.id,t.name,t.modality,t.body_part,t.version,t.structure,t.builtin,
                  t.status,t.active_version,t.revision,t.source,
                  true AS draft_exists
           FROM report_templates t WHERE t.id=$1"#,
    )
    .bind(template_id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(result)
}

pub struct SaveReportTemplateDraftParams<'a> {
    pub institution_id: i64,
    pub template_id: Uuid,
    pub actor_id: i64,
    pub name: &'a str,
    pub body_part: Option<&'a str>,
    pub structure: &'a Value,
    pub source: &'a Value,
}

pub struct CreateReportTemplateParams<'a> {
    pub institution_id: i64,
    pub actor_id: i64,
    pub name: &'a str,
    pub modality: &'a str,
    pub body_part: Option<&'a str>,
    pub structure: &'a Value,
    pub source: &'a Value,
}

pub async fn create_report_template(
    pool: &PgPool,
    params: CreateReportTemplateParams<'_>,
) -> Result<ReportTemplate, DbError> {
    let CreateReportTemplateParams {
        institution_id,
        actor_id,
        name,
        modality,
        body_part,
        structure,
        source,
    } = params;
    let id = Uuid::new_v4();
    let mut tx = pool.begin().await?;
    sqlx::query(
        r#"INSERT INTO report_templates
             (id,institution_id,name,modality,body_part,version,structure,builtin,status,active_version,revision,source)
           VALUES ($1,$2,$3,$4,$5,1,$6,false,'draft',1,1,$7)"#,
    )
    .bind(id)
    .bind(institution_id)
    .bind(name)
    .bind(modality)
    .bind(body_part)
    .bind(structure)
    .bind(source)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        r#"INSERT INTO report_template_drafts
             (template_fk,base_version,name,modality,body_part,structure,source,created_by)
           VALUES ($1,1,$2,$3,$4,$5,$6,$7)"#,
    )
    .bind(id)
    .bind(name)
    .bind(modality)
    .bind(body_part)
    .bind(structure)
    .bind(source)
    .bind(actor_id)
    .execute(&mut *tx)
    .await?;
    let created = sqlx::query_as::<_, ReportTemplate>(
        r#"SELECT t.id,t.name,t.modality,t.body_part,t.version,t.structure,t.builtin,
                  t.status,t.active_version,t.revision,t.source,true AS draft_exists
           FROM report_templates t WHERE t.id=$1 AND t.institution_id=$2"#,
    )
    .bind(id)
    .bind(institution_id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(created)
}

pub async fn publish_report_template(
    pool: &PgPool,
    institution_id: i64,
    template_id: Uuid,
    actor_id: i64,
) -> Result<ReportTemplate, DbError> {
    let mut tx = pool.begin().await?;
    let draft = sqlx::query_as::<_, (Uuid, i32, String, String, Option<String>, Value, Value, i32)>(
        r#"SELECT d.id,d.base_version,d.name,d.modality,d.body_part,d.structure,d.source,t.active_version
           FROM report_template_drafts d JOIN report_templates t ON t.id=d.template_fk
           WHERE d.template_fk=$1 AND t.institution_id=$2 AND d.created_by=$3
             AND t.status <> 'archived'
           FOR UPDATE OF d"#,
    )
    .bind(template_id)
    .bind(institution_id)
    .bind(actor_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(DbError::NotFound)?;
    if draft.1 != draft.7 {
        return Err(DbError::Conflict(
            "草稿基于旧模板版本，请重新加载并保存后再发布".into(),
        ));
    }
    let next_version: i32 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(version),0)+1 FROM report_template_versions WHERE template_fk=$1",
    )
    .bind(template_id)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        r#"INSERT INTO report_template_versions
             (template_fk,version,name,modality,body_part,structure,source,created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)"#,
    )
    .bind(template_id)
    .bind(next_version)
    .bind(&draft.2)
    .bind(&draft.3)
    .bind(&draft.4)
    .bind(&draft.5)
    .bind(&draft.6)
    .bind(actor_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        r#"UPDATE report_templates SET name=$2,modality=$3,body_part=$4,structure=$5,
                  source=$6,version=$7,active_version=$7,status='active',revision=revision+1
           WHERE id=$1 AND institution_id=$8"#,
    )
    .bind(template_id)
    .bind(&draft.2)
    .bind(&draft.3)
    .bind(&draft.4)
    .bind(&draft.5)
    .bind(&draft.6)
    .bind(next_version)
    .bind(institution_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM report_template_drafts WHERE id=$1")
        .bind(draft.0)
        .execute(&mut *tx)
        .await?;
    let result = sqlx::query_as::<_, ReportTemplate>(
        r#"SELECT t.id,t.name,t.modality,t.body_part,t.version,t.structure,t.builtin,
                  t.status,t.active_version,t.revision,t.source,false AS draft_exists
           FROM report_templates t WHERE t.id=$1 AND t.institution_id=$2"#,
    )
    .bind(template_id)
    .bind(institution_id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(result)
}

pub async fn archive_report_template(
    pool: &PgPool,
    institution_id: i64,
    template_id: Uuid,
) -> Result<(), DbError> {
    let result = sqlx::query(
        "UPDATE report_templates SET status='archived',revision=revision+1 WHERE id=$1 AND institution_id=$2",
    )
    .bind(template_id)
    .bind(institution_id)
    .execute(pool)
    .await?;
    if result.rows_affected() == 0 {
        return Err(DbError::NotFound);
    }
    Ok(())
}

pub async fn list_report_versions(
    pool: &PgPool,
    institution_id: i64,
    report_id: Uuid,
    user_id: i64,
    is_admin: bool,
) -> Result<Vec<ReportVersion>, DbError> {
    Ok(sqlx::query_as(
        r#"SELECT v.id,v.report_fk report_id,v.version_number,v.findings,v.impression,
                  v.recommendation,v.covered_series_uids,v.access_incomplete,v.is_positive,
                  v.amendment_reason,v.signed_by,v.signed_at,v.reviewed_by,v.reviewed_at
           FROM diagnostic_report_versions v JOIN diagnostic_reports r ON r.id=v.report_fk
           WHERE v.report_fk=$1 AND r.institution_id=$2 AND ($4 OR r.author_fk=$3 OR EXISTS(
             SELECT 1 FROM diagnostic_report_series rs JOIN series se ON se.id=rs.series_fk
             JOIN dicom_devices d ON d.id=se.source_device_fk AND d.status='active'
             JOIN user_device_grants g ON g.device_fk=d.id AND g.user_fk=$3
             WHERE rs.report_fk=r.id)) ORDER BY v.version_number"#,
    )
    .bind(report_id)
    .bind(institution_id)
    .bind(user_id)
    .bind(is_admin)
    .fetch_all(pool)
    .await?)
}

pub async fn list_report_review_events(
    pool: &PgPool,
    institution_id: i64,
    report_id: Uuid,
    user_id: i64,
    is_admin: bool,
) -> Result<Vec<ReportReviewEvent>, DbError> {
    Ok(sqlx::query_as(
        r#"SELECT e.id,e.report_fk report_id,e.actor_fk actor_id,
                  COALESCE(u.display_name,u.username) actor_name,e.action,e.comment,e.created_at
           FROM report_review_events e
           JOIN diagnostic_reports r ON r.id=e.report_fk
           JOIN users u ON u.id=e.actor_fk
           WHERE e.report_fk=$1 AND r.institution_id=$2 AND ($4 OR r.author_fk=$3
             OR r.reviewer_fk=$3 OR EXISTS(
               SELECT 1 FROM diagnostic_report_series rs JOIN series se ON se.id=rs.series_fk
               JOIN dicom_devices d ON d.id=se.source_device_fk AND d.status='active'
               JOIN user_device_grants g ON g.device_fk=d.id AND g.user_fk=$3
               WHERE rs.report_fk=r.id))
           ORDER BY e.created_at,e.id"#,
    )
    .bind(report_id)
    .bind(institution_id)
    .bind(user_id)
    .bind(is_admin)
    .fetch_all(pool)
    .await?)
}

pub async fn begin_report_amendment(
    pool: &PgPool,
    institution_id: i64,
    report_id: Uuid,
    author_id: i64,
    reason: &str,
) -> Result<DiagnosticReport, DbError> {
    if reason.trim().is_empty() {
        return Err(DbError::Invalid("修订原因不能为空".to_owned()));
    }
    sqlx::query_as(
        r#"UPDATE diagnostic_reports r SET status='amending',author_fk=$3,
                  pending_amendment_reason=$4,revision=revision+1
           FROM studies st WHERE r.id=$1 AND r.institution_id=$2 AND r.status='signed'
             AND st.id=r.study_fk
             AND NOT EXISTS(
               SELECT 1 FROM diagnostic_report_series rs JOIN series se ON se.id=rs.series_fk
               JOIN dicom_devices d ON d.id=se.source_device_fk
               WHERE rs.report_fk=r.id AND (se.source_status<>'trusted' OR d.status<>'active'
                 OR NOT EXISTS(SELECT 1 FROM user_device_grants g
                               WHERE g.user_fk=$3 AND g.device_fk=d.id)))
           RETURNING r.id,st.study_instance_uid study_uid,r.author_fk author_id,
                     (SELECT COALESCE(display_name,username) FROM users WHERE id=r.author_fk) author_name,
                     r.reviewer_fk reviewer_id,
                     (SELECT COALESCE(display_name,username) FROM users WHERE id=r.reviewer_fk) reviewer_name,
                     r.status,
                     r.findings,r.impression,r.recommendation,r.revision,r.access_incomplete,
                     r.is_positive,r.template_payload,r.submitted_at,r.reviewed_at,r.review_comment,
                     EXISTS(SELECT 1 FROM report_review_events e
                            WHERE e.report_fk=r.id AND e.action='reviewer_modified') reviewer_modified,
                     (SELECT review_required FROM institutions WHERE id=$2) review_required,
                     false can_review,r.created_at,r.updated_at"#,
    )
    .bind(report_id)
    .bind(institution_id)
    .bind(author_id)
    .bind(reason.trim())
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| DbError::Conflict("报告当前不可修订".to_owned()))
}

#[allow(clippy::too_many_arguments)]
pub async fn update_report_draft(
    pool: &PgPool,
    institution_id: i64,
    report_id: Uuid,
    author_id: i64,
    revision: i32,
    findings: &str,
    impression: &str,
    recommendation: Option<&str>,
    template_payload: Option<Value>,
    is_positive: bool,
    clear_template_payload: bool,
) -> Result<DiagnosticReport, DbError> {
    // I2 派生缓存单向：结构化报告（payload 非空）的草稿更新必须携带 payload，
    // 文本列不得绕过 payload 被独立修改。
    let has_payload: bool = sqlx::query_scalar(
        "SELECT template_payload IS NOT NULL FROM diagnostic_reports WHERE id=$1 AND institution_id=$2",
    )
    .bind(report_id)
    .bind(institution_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| DbError::Conflict("报告版本已变化或不可编辑".to_owned()))?;
    if has_payload && template_payload.is_none() && !clear_template_payload {
        return Err(DbError::Invalid(
            "结构化报告必须携带 template_payload".to_owned(),
        ));
    }
    sqlx::query_as(
        r#"UPDATE diagnostic_reports r SET findings=$5,impression=$6,recommendation=$7,
                  template_payload=CASE WHEN $10 THEN NULL ELSE COALESCE($8, r.template_payload) END,
                  is_positive=$9,
                  revision=revision+1
           FROM studies st WHERE r.id=$2 AND r.institution_id=$1 AND r.author_fk=$3
             AND r.revision=$4 AND r.status IN ('draft','returned','amending') AND st.id=r.study_fk
           RETURNING r.id,st.study_instance_uid study_uid,r.author_fk author_id,
                     (SELECT COALESCE(display_name,username) FROM users WHERE id=r.author_fk) author_name,
                     r.reviewer_fk reviewer_id,
                     (SELECT COALESCE(display_name,username) FROM users WHERE id=r.reviewer_fk) reviewer_name,
                     r.status,
                     r.findings,r.impression,r.recommendation,r.revision,r.access_incomplete,
                     r.is_positive,r.template_payload,r.submitted_at,r.reviewed_at,r.review_comment,
                     EXISTS(SELECT 1 FROM report_review_events e
                            WHERE e.report_fk=r.id AND e.action='reviewer_modified') reviewer_modified,
                     (SELECT review_required FROM institutions WHERE id=$1) review_required,
                     false can_review,r.created_at,r.updated_at"#,
    )
    .bind(institution_id)
    .bind(report_id)
    .bind(author_id)
    .bind(revision)
    .bind(findings)
    .bind(impression)
    .bind(recommendation)
    .bind(&template_payload)
    .bind(is_positive)
    .bind(clear_template_payload)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| DbError::Conflict("报告版本已变化或不可编辑".to_owned()))
}

/// 作者提交报告进入审核队列。提交与事件留痕必须同事务提交。
pub async fn submit_report(
    pool: &PgPool,
    institution_id: i64,
    report_id: Uuid,
    author_id: i64,
    revision: i32,
) -> Result<(), DbError> {
    let mut tx = pool.begin().await?;
    ensure_report_admission(&mut tx, institution_id, author_id, report_id, true, false).await?;
    let updated = sqlx::query(
        r#"UPDATE diagnostic_reports r
           SET status='submitted',submitted_at=now(),reviewer_fk=NULL,reviewed_at=NULL,
               review_comment=NULL,revision=revision+1
           WHERE r.id=$1 AND r.institution_id=$2 AND r.author_fk=$3 AND r.revision=$4
             AND r.status IN ('draft','returned','amending')
             AND (r.status<>'returned' OR r.updated_at>r.reviewed_at)
             AND btrim(r.findings)<>'' AND btrim(r.impression)<>''"#,
    )
    .bind(report_id)
    .bind(institution_id)
    .bind(author_id)
    .bind(revision)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() != 1 {
        return Err(DbError::Conflict(
            "报告版本已变化、内容不完整或不可提交审核".to_owned(),
        ));
    }
    sqlx::query(
        "INSERT INTO report_review_events(report_fk,actor_fk,action) VALUES($1,$2,'submitted')",
    )
    .bind(report_id)
    .bind(author_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

/// 审核人领取一份待审核报告。数据库再次硬校验审核人不能是作者。
pub async fn start_report_review(
    pool: &PgPool,
    institution_id: i64,
    report_id: Uuid,
    reviewer_id: i64,
    revision: i32,
) -> Result<(), DbError> {
    let mut tx = pool.begin().await?;
    ensure_report_admission(&mut tx, institution_id, reviewer_id, report_id, true, true).await?;
    let updated = sqlx::query(
        r#"UPDATE diagnostic_reports
           SET status='under_review',reviewer_fk=$3,revision=revision+1
           WHERE id=$1 AND institution_id=$2 AND revision=$4 AND status='submitted'
             AND author_fk<>$3"#,
    )
    .bind(report_id)
    .bind(institution_id)
    .bind(reviewer_id)
    .bind(revision)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() != 1 {
        return Err(DbError::Conflict(
            "报告已被领取、版本已变化或审核人与作者相同".to_owned(),
        ));
    }
    sqlx::query(
        r#"INSERT INTO report_review_events(report_fk,actor_fk,action)
           VALUES($1,$2,'review_started')"#,
    )
    .bind(report_id)
    .bind(reviewer_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

/// 当前审核人把报告退回原作者修改。原因、状态变化、审核事件和审计原子提交。
pub async fn return_report(
    pool: &PgPool,
    institution_id: i64,
    report_id: Uuid,
    reviewer_id: i64,
    revision: i32,
    reason: &str,
) -> Result<(), DbError> {
    let reason = reason.trim();
    if reason.is_empty() {
        return Err(DbError::Invalid("退回原因不能为空".to_owned()));
    }
    if reason.chars().count() > 1024 {
        return Err(DbError::Invalid("退回原因不能超过 1024 个字符".to_owned()));
    }

    let mut tx = pool.begin().await?;
    ensure_report_admission(&mut tx, institution_id, reviewer_id, report_id, false, true).await?;
    let study_uid: Option<String> = sqlx::query_scalar(
        r#"UPDATE diagnostic_reports r
           SET status='returned',reviewed_at=now(),review_comment=$5,revision=revision+1
           FROM studies st
           WHERE r.id=$1 AND r.institution_id=$2 AND r.reviewer_fk=$3 AND r.revision=$4
             AND r.status='under_review' AND r.author_fk<>$3 AND st.id=r.study_fk
           RETURNING st.study_instance_uid"#,
    )
    .bind(report_id)
    .bind(institution_id)
    .bind(reviewer_id)
    .bind(revision)
    .bind(reason)
    .fetch_optional(&mut *tx)
    .await?;
    let study_uid = study_uid.ok_or_else(|| {
        DbError::Conflict("报告版本已变化、未由当前审核人领取或不可退回".to_owned())
    })?;

    sqlx::query(
        r#"INSERT INTO report_review_events(report_fk,actor_fk,action,comment)
           VALUES($1,$2,'returned',$3)"#,
    )
    .bind(report_id)
    .bind(reviewer_id)
    .bind(reason)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        r#"INSERT INTO audit_log(user_fk,username,action,outcome,study_instance_uid,detail)
           SELECT u.id,u.username,'report_returned','success',$3,
                  jsonb_build_object('report_id',$1::TEXT,'reason',$4)
           FROM users u WHERE u.id=$2 AND u.institution_id=$5"#,
    )
    .bind(report_id)
    .bind(reviewer_id)
    .bind(study_uid)
    .bind(reason)
    .bind(institution_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

/// 审核通过并签发。若审核人修改内容，则内容、版本快照、事件与签发状态原子落库。
#[allow(clippy::too_many_arguments)]
pub async fn approve_report(
    pool: &PgPool,
    institution_id: i64,
    report_id: Uuid,
    reviewer_id: i64,
    revision: i32,
    modified: bool,
    findings: Option<&str>,
    impression: Option<&str>,
    recommendation: Option<&str>,
    review_comment: Option<&str>,
) -> Result<(), DbError> {
    if modified
        && (findings.is_none_or(|value| value.trim().is_empty())
            || impression.is_none_or(|value| value.trim().is_empty()))
    {
        return Err(DbError::Invalid(
            "修改后签发必须提供影像所见和诊断意见".to_owned(),
        ));
    }
    let mut tx = pool.begin().await?;
    ensure_report_admission(&mut tx, institution_id, reviewer_id, report_id, true, true).await?;
    let row = sqlx::query(
        r#"SELECT r.author_fk,r.findings,r.impression,r.recommendation,r.access_incomplete,
                  r.is_positive,r.pending_amendment_reason,
                  (SELECT COALESCE(MAX(v.version_number),0)+1
                   FROM diagnostic_report_versions v WHERE v.report_fk=r.id) version_number
           FROM diagnostic_reports r
           WHERE r.id=$1 AND r.institution_id=$2 AND r.reviewer_fk=$3 AND r.revision=$4
             AND r.status='under_review' AND r.author_fk<>$3
           FOR UPDATE OF r"#,
    )
    .bind(report_id)
    .bind(institution_id)
    .bind(reviewer_id)
    .bind(revision)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| DbError::Conflict("报告版本已变化、未由当前审核人领取或不可审核".to_owned()))?;

    let final_findings = if modified {
        findings.unwrap().to_owned()
    } else {
        row.try_get("findings")?
    };
    let final_impression = if modified {
        impression.unwrap().to_owned()
    } else {
        row.try_get("impression")?
    };
    let final_recommendation = if modified {
        recommendation.map(str::to_owned)
    } else {
        row.try_get::<Option<String>, _>("recommendation")?
    };
    if final_findings.trim().is_empty() || final_impression.trim().is_empty() {
        return Err(DbError::Invalid("影像所见和诊断意见不能为空".to_owned()));
    }
    let series_uids: Vec<String> = sqlx::query_scalar(
        r#"SELECT se.series_instance_uid FROM diagnostic_report_series rs
           JOIN series se ON se.id=rs.series_fk WHERE rs.report_fk=$1 ORDER BY se.id"#,
    )
    .bind(report_id)
    .fetch_all(&mut *tx)
    .await?;

    if modified {
        sqlx::query(
            r#"UPDATE diagnostic_reports SET findings=$2,impression=$3,recommendation=$4,
                      template_payload=NULL WHERE id=$1"#,
        )
        .bind(report_id)
        .bind(&final_findings)
        .bind(&final_impression)
        .bind(&final_recommendation)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query(
        r#"INSERT INTO diagnostic_report_versions
           (id,report_fk,version_number,findings,impression,recommendation,
            covered_series_uids,access_incomplete,is_positive,amendment_reason,signed_by,
            reviewed_by,reviewed_at)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,now())"#,
    )
    .bind(Uuid::new_v4())
    .bind(report_id)
    .bind(row.try_get::<i32, _>("version_number")?)
    .bind(&final_findings)
    .bind(&final_impression)
    .bind(&final_recommendation)
    .bind(&series_uids)
    .bind(row.try_get::<bool, _>("access_incomplete")?)
    .bind(row.try_get::<bool, _>("is_positive")?)
    .bind(row.try_get::<Option<String>, _>("pending_amendment_reason")?)
    .bind(reviewer_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"UPDATE diagnostic_reports SET status='signed',reviewed_at=now(),review_comment=$2,
                  pending_amendment_reason=NULL,revision=revision+1 WHERE id=$1"#,
    )
    .bind(report_id)
    .bind(
        review_comment
            .map(str::trim)
            .filter(|value| !value.is_empty()),
    )
    .execute(&mut *tx)
    .await?;
    if modified {
        sqlx::query(
            r#"INSERT INTO report_review_events(report_fk,actor_fk,action,comment)
               VALUES($1,$2,'reviewer_modified',$3)"#,
        )
        .bind(report_id)
        .bind(reviewer_id)
        .bind(review_comment)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query(
        r#"INSERT INTO report_review_events(report_fk,actor_fk,action,comment)
           VALUES($1,$2,'approved',$3)"#,
    )
    .bind(report_id)
    .bind(reviewer_id)
    .bind(review_comment)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        r#"UPDATE diagnostic_work_items SET status='completed',completed_at=now(),revision=revision+1
           WHERE series_fk IN (SELECT series_fk FROM diagnostic_report_series WHERE report_fk=$1)"#,
    )
    .bind(report_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        r#"UPDATE exam_requests SET status='completed',revision=revision+1
           WHERE study_fk=(SELECT study_fk FROM diagnostic_reports WHERE id=$1)
             AND status='executed'"#,
    )
    .bind(report_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        r#"INSERT INTO audit_log(user_fk,username,action,outcome,study_instance_uid,detail)
           SELECT u.id,u.username,'report_signed','success',st.study_instance_uid,
                  jsonb_build_object('report_id',$1::TEXT,'reviewed',true,'modified',$3)
           FROM users u JOIN diagnostic_reports r ON r.id=$1
           JOIN studies st ON st.id=r.study_fk WHERE u.id=$2"#,
    )
    .bind(report_id)
    .bind(reviewer_id)
    .bind(modified)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

pub async fn sign_report(
    _pool: &PgPool,
    _institution_id: i64,
    _report_id: Uuid,
    _author_id: i64,
    _revision: i32,
) -> Result<(), DbError> {
    Err(DbError::Conflict(
        "报告必须提交审核，并由非作者审核人签发".to_owned(),
    ))
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct AuditLogRow {
    pub id: i64,
    pub occurred_at: DateTime<Utc>,
    pub user_id: Option<i64>,
    pub username: Option<String>,
    pub action: String,
    pub outcome: String,
    pub patient_id: Option<String>,
    pub study_instance_uid: Option<String>,
    pub series_instance_uid: Option<String>,
    pub sop_instance_uid: Option<String>,
    pub client_ip: Option<String>,
    pub detail: Value,
}

#[derive(Debug, Clone, Default)]
pub struct AuditLogFilter {
    pub username: Option<String>,
    pub action: Option<String>,
    pub outcome: Option<String>,
    pub patient_id: Option<String>,
    pub date_from: Option<NaiveDate>,
    pub date_to: Option<NaiveDate>,
    pub limit: i64,
    pub offset: i64,
}

pub async fn query_audit_logs(
    pool: &PgPool,
    institution_id: i64,
    filter: &AuditLogFilter,
) -> Result<(Vec<AuditLogRow>, i64), DbError> {
    let username = filter
        .username
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let action = filter
        .action
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let outcome = filter
        .outcome
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let patient_id = filter
        .patient_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let limit = filter.limit.clamp(1, 500);
    let offset = filter.offset.max(0);

    let total: i64 = sqlx::query_scalar(
        r#"SELECT count(*)
           FROM audit_log a
           LEFT JOIN institutions inst ON inst.id = a.institution_id
           WHERE a.institution_id=$1
             AND ($2::TEXT IS NULL OR COALESCE(a.username,'') ILIKE '%' || $2 || '%')
             AND ($3::TEXT IS NULL OR a.action=$3)
             AND ($4::TEXT IS NULL OR a.outcome=$4)
             AND ($5::TEXT IS NULL OR COALESCE(a.patient_id,'') ILIKE '%' || $5 || '%')
             AND ($6::DATE IS NULL OR (a.occurred_at AT TIME ZONE COALESCE(inst.timezone,'UTC'))::date >= $6)
             AND ($7::DATE IS NULL OR (a.occurred_at AT TIME ZONE COALESCE(inst.timezone,'UTC'))::date <= $7)"#,
    )
    .bind(institution_id)
    .bind(username)
    .bind(action)
    .bind(outcome)
    .bind(patient_id)
    .bind(filter.date_from)
    .bind(filter.date_to)
    .fetch_one(pool)
    .await?;

    let rows = sqlx::query_as::<_, AuditLogRow>(
        r#"SELECT a.id, a.occurred_at, a.user_fk AS user_id, a.username, a.action, a.outcome,
                  a.patient_id, a.study_instance_uid, a.series_instance_uid, a.sop_instance_uid,
                  a.client_ip, a.detail
           FROM audit_log a
           LEFT JOIN institutions inst ON inst.id = a.institution_id
           WHERE a.institution_id=$1
             AND ($2::TEXT IS NULL OR COALESCE(a.username,'') ILIKE '%' || $2 || '%')
             AND ($3::TEXT IS NULL OR a.action=$3)
             AND ($4::TEXT IS NULL OR a.outcome=$4)
             AND ($5::TEXT IS NULL OR COALESCE(a.patient_id,'') ILIKE '%' || $5 || '%')
             AND ($6::DATE IS NULL OR (a.occurred_at AT TIME ZONE COALESCE(inst.timezone,'UTC'))::date >= $6)
             AND ($7::DATE IS NULL OR (a.occurred_at AT TIME ZONE COALESCE(inst.timezone,'UTC'))::date <= $7)
           ORDER BY a.occurred_at DESC, a.id DESC
           LIMIT $8 OFFSET $9"#,
    )
    .bind(institution_id)
    .bind(username)
    .bind(action)
    .bind(outcome)
    .bind(patient_id)
    .bind(filter.date_from)
    .bind(filter.date_to)
    .bind(limit)
    .bind(offset)
    .fetch_all(pool)
    .await?;

    Ok((rows, total))
}

#[derive(Debug, Clone, Serialize)]
pub struct AdminOverviewCounts {
    pub pending_devices: i64,
    pub active_devices: i64,
    pub disabled_devices: i64,
    pub retrieval_sources: i64,
    pub total_users: i64,
    pub active_users: i64,
    pub pending_password_resets: i64,
    pub unattributed_series: i64,
    pub today_studies: i64,
    pub pending_routes: i64,
    pub online_routes: i64,
    pub dead_letter_deliveries: i64,
    pub failed_retrieval_jobs: i64,
    pub failed_transform_jobs: i64,
    pub pending_purge_requests: i64,
}

pub async fn admin_overview_counts(
    pool: &PgPool,
    institution_id: i64,
) -> Result<AdminOverviewCounts, DbError> {
    let row = sqlx::query(
        r#"SELECT
             (SELECT count(*) FROM dicom_devices WHERE institution_id=$1 AND status='pending') AS pending_devices,
             (SELECT count(*) FROM dicom_devices WHERE institution_id=$1 AND status='active') AS active_devices,
             (SELECT count(*) FROM dicom_devices WHERE institution_id=$1 AND status='disabled') AS disabled_devices,
             (SELECT count(*) FROM dicom_devices WHERE institution_id=$1 AND status='active' AND is_retrieval_source) AS retrieval_sources,
             (SELECT count(*) FROM users WHERE institution_id=$1) AS total_users,
             (SELECT count(*) FROM users WHERE institution_id=$1 AND is_active) AS active_users,
             (SELECT count(*) FROM password_reset_requests WHERE institution_id=$1 AND status='pending') AS pending_password_resets,
             (SELECT count(*) FROM series se JOIN studies st ON st.id=se.study_fk
              WHERE st.institution_id=$1 AND se.source_status IN ('legacy_unattributed','needs_review')) AS unattributed_series,
             (SELECT count(*) FROM studies st JOIN institutions inst ON inst.id=st.institution_id
              WHERE st.institution_id=$1
                AND (st.created_at AT TIME ZONE inst.timezone)::date = (now() AT TIME ZONE inst.timezone)::date) AS today_studies,
             (SELECT count(*) FROM dicom_route_destinations WHERE institution_id=$1 AND approval_status='pending') AS pending_routes,
             (SELECT count(*) FROM dicom_route_destinations WHERE institution_id=$1 AND approval_status='approved' AND enabled AND status='online') AS online_routes,
             (SELECT count(*) FROM dicom_route_deliveries WHERE institution_id=$1 AND status='dead_letter') AS dead_letter_deliveries,
             (SELECT count(*) FROM background_jobs WHERE institution_id=$1 AND kind='retrieval' AND status='failed') AS failed_retrieval_jobs,
             (SELECT count(*) FROM dicom_transform_jobs WHERE institution_id=$1 AND status='failed') AS failed_transform_jobs,
             (SELECT count(*) FROM dicom_purge_requests WHERE institution_id=$1 AND status='pending') AS pending_purge_requests"#,
    )
    .bind(institution_id)
    .fetch_one(pool)
    .await?;

    Ok(AdminOverviewCounts {
        pending_devices: row.try_get("pending_devices")?,
        active_devices: row.try_get("active_devices")?,
        disabled_devices: row.try_get("disabled_devices")?,
        retrieval_sources: row.try_get("retrieval_sources")?,
        total_users: row.try_get("total_users")?,
        active_users: row.try_get("active_users")?,
        pending_password_resets: row.try_get("pending_password_resets")?,
        unattributed_series: row.try_get("unattributed_series")?,
        today_studies: row.try_get("today_studies")?,
        pending_routes: row.try_get("pending_routes")?,
        online_routes: row.try_get("online_routes")?,
        dead_letter_deliveries: row.try_get("dead_letter_deliveries")?,
        failed_retrieval_jobs: row.try_get("failed_retrieval_jobs")?,
        failed_transform_jobs: row.try_get("failed_transform_jobs")?,
        pending_purge_requests: row.try_get("pending_purge_requests")?,
    })
}
