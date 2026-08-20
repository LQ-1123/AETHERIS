//! Study 级影像质控队列与状态机。

use chrono::{DateTime, NaiveDate, NaiveTime, Utc};
use serde::Serialize;
use sqlx::{PgPool, Postgres, Row, Transaction};
use uuid::Uuid;

use crate::DbError;

pub const QC_PENDING: &str = "qc_pending";
pub const QC_PASSED: &str = "qc_passed";
pub const QC_FAILED: &str = "qc_failed";
pub const WAITING_RESEND: &str = "waiting_resend";
pub const NEEDS_MANUAL_REVIEW: &str = "needs_manual_review";

const ABNORMAL_STATUSES: &[&str] = &[QC_FAILED, WAITING_RESEND, NEEDS_MANUAL_REVIEW];

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct StudyQcQueueRow {
    pub qc_id: Option<Uuid>,
    pub study_uid: String,
    pub patient_id: String,
    pub issuer_of_patient_id: Option<String>,
    pub patient_name: Option<String>,
    pub study_date: Option<NaiveDate>,
    pub study_time: Option<NaiveTime>,
    pub accession_number: Option<String>,
    pub description: Option<String>,
    pub modalities: Vec<String>,
    pub source_devices: Vec<String>,
    pub source_statuses: Vec<String>,
    pub series_count: i32,
    pub instance_count: i32,
    pub first_received_at: Option<DateTime<Utc>>,
    pub last_received_at: Option<DateTime<Utc>>,
    pub has_exam_request: bool,
    pub status: String,
    pub error_type: Option<String>,
    pub comment: Option<String>,
    pub checked_by: Option<i64>,
    pub checked_by_name: Option<String>,
    pub checked_at: Option<DateTime<Utc>>,
    pub revision: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct StudyQcEvent {
    pub id: i64,
    pub qc_id: Uuid,
    pub actor_id: Option<i64>,
    pub actor_kind: String,
    pub actor_name: String,
    pub from_status: Option<String>,
    pub to_status: String,
    pub new_revision: i32,
    pub error_type: Option<String>,
    pub comment: Option<String>,
    pub created_at: DateTime<Utc>,
}

const INGEST_SYSTEM_ACTOR_KEY: &str = "dicom_ingest";
const INGEST_SYSTEM_ACTOR_NAME: &str = "系统：影像入库";

/// Apply the automatic QC projection after a genuinely new SOP has been committed to the
/// Study's hierarchy. This runs inside the ingest transaction so a durable image and its QC
/// event cannot be observed separately.
pub(crate) async fn apply_ingest_qc(
    tx: &mut Transaction<'_, Postgres>,
    institution_id: i64,
    study_id: i64,
    study_uid: &str,
    instance_created: bool,
) -> Result<(), DbError> {
    if !instance_created {
        return Ok(());
    }

    let existing = sqlx::query(
        "SELECT id,status,revision FROM study_qc WHERE institution_id=$1 AND study_fk=$2 FOR UPDATE",
    )
    .bind(institution_id)
    .bind(study_id)
    .fetch_optional(&mut **tx)
    .await?;

    let system_actor_id = ensure_system_actor(tx, institution_id).await?;
    let (qc_id, from_status, new_revision, changed) = if let Some(row) = existing {
        let qc_id: Uuid = row.try_get("id")?;
        let status: String = row.try_get("status")?;
        let revision: i32 = row.try_get("revision")?;
        if status != QC_PASSED {
            return Ok(());
        }
        let new_revision = revision + 1;
        sqlx::query(
            r#"UPDATE study_qc
               SET status=$3, checked_by=NULL, checked_at=NULL, error_type=NULL,
                   comment='收到新影像，系统自动重新进入质控', revision=$4
               WHERE institution_id=$1 AND id=$2 AND revision=$5"#,
        )
        .bind(institution_id)
        .bind(qc_id)
        .bind(QC_PENDING)
        .bind(new_revision)
        .bind(revision)
        .execute(&mut **tx)
        .await?;
        (qc_id, Some(status), new_revision, true)
    } else {
        let qc_id = Uuid::new_v4();
        sqlx::query(
            r#"INSERT INTO study_qc
               (id,institution_id,study_fk,status,checked_by,checked_at,error_type,comment,revision)
               VALUES($1,$2,$3,$4,NULL,NULL,NULL,'影像入库后系统自动进入质控',1)"#,
        )
        .bind(qc_id)
        .bind(institution_id)
        .bind(study_id)
        .bind(QC_PENDING)
        .execute(&mut **tx)
        .await
        .map_err(|error| match error {
            sqlx::Error::Database(db) if db.is_unique_violation() => {
                DbError::Conflict("质控状态已被其他用户创建".to_owned())
            }
            other => DbError::from(other),
        })?;
        (qc_id, None, 1, true)
    };

    if changed {
        sqlx::query(
            r#"INSERT INTO study_qc_events
               (institution_id,study_qc_fk,actor_fk,actor_kind,system_actor_fk,
                from_status,to_status,new_revision,error_type,comment)
               VALUES($1,$2,NULL,'system',$3,$4,$5,$6,NULL,$7)"#,
        )
        .bind(institution_id)
        .bind(qc_id)
        .bind(system_actor_id)
        .bind(&from_status)
        .bind(QC_PENDING)
        .bind(new_revision)
        .bind(if from_status.is_some() {
            "收到新影像，系统自动重新进入质控"
        } else {
            "影像入库后系统自动进入质控"
        })
        .execute(&mut **tx)
        .await?;

        sqlx::query(
            r#"INSERT INTO audit_log
               (user_fk,username,action,outcome,study_instance_uid,detail)
               VALUES(NULL,$1,'study_qc_auto_changed','success',$2,
                      jsonb_build_object('actor_kind','system','actor_key',$3::TEXT,
                                          'from_status',$4::TEXT,'to_status',$5::TEXT,
                                          'new_revision',$6::INT))"#,
        )
        .bind(INGEST_SYSTEM_ACTOR_KEY)
        .bind(study_uid)
        .bind(INGEST_SYSTEM_ACTOR_KEY)
        .bind(&from_status)
        .bind(QC_PENDING)
        .bind(new_revision)
        .execute(&mut **tx)
        .await?;
    }

    Ok(())
}

async fn ensure_system_actor(
    tx: &mut Transaction<'_, Postgres>,
    institution_id: i64,
) -> Result<i64, DbError> {
    Ok(sqlx::query_scalar(
        r#"INSERT INTO workflow_system_actors(institution_id,actor_key,display_name)
           VALUES($1,$2,$3)
           ON CONFLICT (institution_id,actor_key)
           DO UPDATE SET display_name=EXCLUDED.display_name
           RETURNING id"#,
    )
    .bind(institution_id)
    .bind(INGEST_SYSTEM_ACTOR_KEY)
    .bind(INGEST_SYSTEM_ACTOR_NAME)
    .fetch_one(&mut **tx)
    .await?)
}

pub fn is_known_qc_status(status: &str) -> bool {
    matches!(
        status,
        QC_PENDING | QC_PASSED | QC_FAILED | WAITING_RESEND | NEEDS_MANUAL_REVIEW
    )
}

pub fn is_abnormal_qc_status(status: &str) -> bool {
    ABNORMAL_STATUSES.contains(&status)
}

pub async fn list_study_qc_queue(
    pool: &PgPool,
    institution_id: i64,
    status: Option<&str>,
    limit: i64,
    offset: i64,
) -> Result<Vec<StudyQcQueueRow>, DbError> {
    let status = status.map(str::trim).filter(|value| !value.is_empty());
    if status.is_some_and(|value| value != "received" && !is_known_qc_status(value)) {
        return Err(DbError::Invalid("未知的质控状态".to_owned()));
    }
    Ok(sqlx::query_as(
        r#"SELECT q.id qc_id,st.study_instance_uid study_uid,p.patient_id,p.issuer_of_patient_id,
                  p.name patient_name,
                  st.study_date,st.study_time,st.accession_number,st.description,st.modalities,
                  ARRAY(SELECT DISTINCT d.name FROM series se
                        JOIN dicom_devices d ON d.id=se.source_device_fk
                        WHERE se.study_fk=st.id ORDER BY d.name) source_devices,
                  ARRAY(SELECT DISTINCT se.source_status FROM series se
                        WHERE se.study_fk=st.id ORDER BY se.source_status) source_statuses,
                  st.number_of_series series_count,st.number_of_instances instance_count,
                  (SELECT MIN(i.received_at) FROM series se JOIN instances i ON i.series_fk=se.id
                   WHERE se.study_fk=st.id) first_received_at,
                  (SELECT MAX(i.received_at) FROM series se JOIN instances i ON i.series_fk=se.id
                   WHERE se.study_fk=st.id) last_received_at,
                  EXISTS(SELECT 1 FROM exam_requests er WHERE er.study_fk=st.id
                           AND er.institution_id=st.institution_id) has_exam_request,
                  COALESCE(q.status,'received') status,q.error_type,q.comment,q.checked_by,
                  COALESCE(u.display_name,u.username) checked_by_name,q.checked_at,
                  COALESCE(q.revision,0) revision,COALESCE(q.created_at,st.created_at) created_at,
                  COALESCE(q.updated_at,st.updated_at) updated_at
           FROM studies st JOIN patients p ON p.id=st.patient_fk AND p.institution_id=st.institution_id
           LEFT JOIN study_qc q ON q.study_fk=st.id AND q.institution_id=st.institution_id
           LEFT JOIN users u ON u.id=q.checked_by AND u.institution_id=q.institution_id
           WHERE st.institution_id=$1 AND st.storage_tier<>'quarantine'
             AND ($2::TEXT IS NULL OR COALESCE(q.status,'received')=$2)
           ORDER BY COALESCE(q.updated_at,st.updated_at) DESC,st.id DESC
           LIMIT $3 OFFSET $4"#,
    )
    .bind(institution_id)
    .bind(status)
    .bind(limit)
    .bind(offset)
    .fetch_all(pool)
    .await?)
}

pub async fn get_study_qc(
    pool: &PgPool,
    institution_id: i64,
    study_uid: &str,
) -> Result<StudyQcQueueRow, DbError> {
    sqlx::query_as(
        r#"SELECT q.id qc_id,st.study_instance_uid study_uid,p.patient_id,p.issuer_of_patient_id,
                  p.name patient_name,
                  st.study_date,st.study_time,st.accession_number,st.description,st.modalities,
                  ARRAY(SELECT DISTINCT d.name FROM series se
                        JOIN dicom_devices d ON d.id=se.source_device_fk
                        WHERE se.study_fk=st.id ORDER BY d.name) source_devices,
                  ARRAY(SELECT DISTINCT se.source_status FROM series se
                        WHERE se.study_fk=st.id ORDER BY se.source_status) source_statuses,
                  st.number_of_series series_count,st.number_of_instances instance_count,
                  (SELECT MIN(i.received_at) FROM series se JOIN instances i ON i.series_fk=se.id
                   WHERE se.study_fk=st.id) first_received_at,
                  (SELECT MAX(i.received_at) FROM series se JOIN instances i ON i.series_fk=se.id
                   WHERE se.study_fk=st.id) last_received_at,
                  EXISTS(SELECT 1 FROM exam_requests er WHERE er.study_fk=st.id
                           AND er.institution_id=st.institution_id) has_exam_request,
                  COALESCE(q.status,'received') status,q.error_type,q.comment,q.checked_by,
                  COALESCE(u.display_name,u.username) checked_by_name,q.checked_at,
                  COALESCE(q.revision,0) revision,COALESCE(q.created_at,st.created_at) created_at,
                  COALESCE(q.updated_at,st.updated_at) updated_at
           FROM studies st JOIN patients p ON p.id=st.patient_fk AND p.institution_id=st.institution_id
           LEFT JOIN study_qc q ON q.study_fk=st.id AND q.institution_id=st.institution_id
           LEFT JOIN users u ON u.id=q.checked_by AND u.institution_id=q.institution_id
           WHERE st.institution_id=$1 AND st.study_instance_uid=$2
             AND st.storage_tier<>'quarantine'"#,
    )
    .bind(institution_id)
    .bind(study_uid)
    .fetch_optional(pool)
    .await?
    .ok_or(DbError::NotFound)
}

#[allow(clippy::too_many_arguments)]
pub async fn set_study_qc(
    pool: &PgPool,
    institution_id: i64,
    study_uid: &str,
    actor_id: i64,
    expected_revision: i32,
    status: &str,
    error_type: Option<&str>,
    comment: Option<&str>,
) -> Result<StudyQcQueueRow, DbError> {
    let status = status.trim();
    if !is_known_qc_status(status) {
        return Err(DbError::Invalid("未知的质控状态".to_owned()));
    }
    let error_type = error_type.map(str::trim).filter(|value| !value.is_empty());
    let comment = comment.map(str::trim).filter(|value| !value.is_empty());
    if is_abnormal_qc_status(status) && error_type.is_none() {
        return Err(DbError::Invalid("异常质控状态必须填写异常类型".to_owned()));
    }
    if is_abnormal_qc_status(status) && comment.is_none() {
        return Err(DbError::Invalid("异常质控状态必须填写处理备注".to_owned()));
    }
    let error_type = is_abnormal_qc_status(status)
        .then_some(error_type)
        .flatten();
    if error_type.is_some_and(|value| value.chars().count() > 128) {
        return Err(DbError::Invalid("异常类型不能超过 128 个字符".to_owned()));
    }
    if comment.is_some_and(|value| value.chars().count() > 2048) {
        return Err(DbError::Invalid("质控备注不能超过 2048 个字符".to_owned()));
    }
    if expected_revision < 0 {
        return Err(DbError::Invalid("质控版本无效".to_owned()));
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

    if status == QC_PASSED {
        let invalid_sources: i64 = sqlx::query_scalar(
            r#"SELECT COUNT(*) FROM series se
               LEFT JOIN dicom_devices d ON d.id=se.source_device_fk
                 AND d.institution_id=$1 AND d.status='active'
               WHERE se.study_fk=$2 AND (se.source_status<>'trusted' OR d.id IS NULL)"#,
        )
        .bind(institution_id)
        .bind(study_id)
        .fetch_one(&mut *tx)
        .await?;
        let instance_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM instances i JOIN series se ON se.id=i.series_fk WHERE se.study_fk=$1",
        )
        .bind(study_id)
        .fetch_one(&mut *tx)
        .await?;
        if invalid_sources > 0 || instance_count == 0 {
            return Err(DbError::Conflict(
                "存在未确认来源、停用设备或空 Study，不能质控通过".to_owned(),
            ));
        }
    }

    let existing = sqlx::query(
        "SELECT id,status,revision FROM study_qc WHERE institution_id=$1 AND study_fk=$2 FOR UPDATE",
    )
    .bind(institution_id)
    .bind(study_id)
    .fetch_optional(&mut *tx)
    .await?;

    let from_status = existing.as_ref().map(|row| row.get::<String, _>("status"));
    if !is_allowed_transition(from_status.as_deref(), status, comment.is_some()) {
        return Err(DbError::Conflict(format!(
            "不允许从 {} 转为 {status}",
            from_status.as_deref().unwrap_or("received")
        )));
    }

    let (qc_id, from_status) = if let Some(row) = existing {
        let revision: i32 = row.try_get("revision")?;
        if revision != expected_revision {
            return Err(DbError::Conflict("质控状态已被其他用户更新".to_owned()));
        }
        let qc_id: Uuid = row.try_get("id")?;
        let from_status: String = row.try_get("status")?;
        let updated = sqlx::query(
            r#"UPDATE study_qc SET status=$4,error_type=$5,comment=$6,checked_by=$3,
                      checked_at=now(),revision=revision+1
               WHERE institution_id=$1 AND id=$2 AND revision=$7"#,
        )
        .bind(institution_id)
        .bind(qc_id)
        .bind(actor_id)
        .bind(status)
        .bind(error_type)
        .bind(comment)
        .bind(expected_revision)
        .execute(&mut *tx)
        .await?;
        if updated.rows_affected() != 1 {
            return Err(DbError::Conflict("质控状态已被其他用户更新".to_owned()));
        }
        (qc_id, Some(from_status))
    } else {
        if expected_revision != 0 {
            return Err(DbError::Conflict("质控状态已被其他用户更新".to_owned()));
        }
        let qc_id = Uuid::new_v4();
        sqlx::query(
            r#"INSERT INTO study_qc
               (id,institution_id,study_fk,status,checked_by,checked_at,error_type,comment)
               VALUES($1,$2,$3,$4,$5,now(),$6,$7)"#,
        )
        .bind(qc_id)
        .bind(institution_id)
        .bind(study_id)
        .bind(status)
        .bind(actor_id)
        .bind(error_type)
        .bind(comment)
        .execute(&mut *tx)
        .await
        .map_err(|error| match error {
            sqlx::Error::Database(db) if db.is_unique_violation() => {
                DbError::Conflict("质控状态已被其他用户创建".to_owned())
            }
            other => DbError::from(other),
        })?;
        (qc_id, None)
    };

    let new_revision = if from_status.is_some() {
        expected_revision + 1
    } else {
        1
    };
    sqlx::query(
        r#"INSERT INTO study_qc_events
           (institution_id,study_qc_fk,actor_fk,from_status,to_status,new_revision,error_type,comment)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8)"#,
    )
    .bind(institution_id)
    .bind(qc_id)
    .bind(actor_id)
    .bind(&from_status)
    .bind(status)
    .bind(new_revision)
    .bind(error_type)
    .bind(comment)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"INSERT INTO audit_log(user_fk,username,action,outcome,study_instance_uid,detail)
           SELECT u.id,u.username,'study_qc_changed','success',$4,
                  jsonb_build_object('qc_id',$1::TEXT,'from_status',$5::TEXT,'to_status',$6::TEXT,
                                     'error_type',$7::TEXT,'comment',$8::TEXT)
           FROM users u WHERE u.id=$3 AND u.institution_id=$2"#,
    )
    .bind(qc_id)
    .bind(institution_id)
    .bind(actor_id)
    .bind(study_uid)
    .bind(&from_status)
    .bind(status)
    .bind(error_type)
    .bind(comment)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    get_study_qc(pool, institution_id, study_uid).await
}

fn is_allowed_transition(from: Option<&str>, to: &str, has_comment: bool) -> bool {
    match from.unwrap_or("received") {
        "received" => matches!(to, QC_PENDING | QC_PASSED | QC_FAILED | NEEDS_MANUAL_REVIEW),
        QC_PENDING => matches!(to, QC_PENDING | QC_PASSED | QC_FAILED | NEEDS_MANUAL_REVIEW),
        QC_FAILED => matches!(
            to,
            QC_FAILED | WAITING_RESEND | QC_PENDING | NEEDS_MANUAL_REVIEW
        ),
        WAITING_RESEND => matches!(to, WAITING_RESEND | QC_PENDING | NEEDS_MANUAL_REVIEW),
        NEEDS_MANUAL_REVIEW => is_known_qc_status(to),
        QC_PASSED => to == QC_PASSED || (to == QC_PENDING && has_comment),
        _ => false,
    }
}

pub async fn list_study_qc_events(
    pool: &PgPool,
    institution_id: i64,
    study_uid: &str,
) -> Result<Vec<StudyQcEvent>, DbError> {
    Ok(sqlx::query_as(
        r#"SELECT e.id,e.study_qc_fk qc_id,e.actor_fk actor_id,e.actor_kind,
                  COALESCE(u.display_name,u.username,sa.display_name) actor_name,
                  e.from_status,e.to_status,
                  e.new_revision,e.error_type,e.comment,e.created_at
           FROM study_qc_events e
           JOIN study_qc q ON q.id=e.study_qc_fk AND q.institution_id=e.institution_id
           JOIN studies st ON st.id=q.study_fk AND st.institution_id=q.institution_id
           LEFT JOIN users u ON u.id=e.actor_fk AND u.institution_id=e.institution_id
           LEFT JOIN workflow_system_actors sa
             ON sa.id=e.system_actor_fk AND sa.institution_id=e.institution_id
           WHERE e.institution_id=$1 AND st.study_instance_uid=$2
           ORDER BY e.created_at,e.id"#,
    )
    .bind(institution_id)
    .bind(study_uid)
    .fetch_all(pool)
    .await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn qc_status_sets_are_closed() {
        for status in [
            QC_PENDING,
            QC_PASSED,
            QC_FAILED,
            WAITING_RESEND,
            NEEDS_MANUAL_REVIEW,
        ] {
            assert!(is_known_qc_status(status));
        }
        assert!(!is_known_qc_status("ready_for_reading"));
        assert!(!is_abnormal_qc_status(QC_PENDING));
        assert!(!is_abnormal_qc_status(QC_PASSED));
        assert!(is_abnormal_qc_status(QC_FAILED));
        assert!(is_abnormal_qc_status(WAITING_RESEND));
        assert!(is_abnormal_qc_status(NEEDS_MANUAL_REVIEW));
    }

    #[test]
    fn qc_transition_matrix_rejects_diagnosis_shortcuts() {
        assert!(is_allowed_transition(None, QC_PASSED, false));
        assert!(is_allowed_transition(Some(QC_PENDING), QC_FAILED, false));
        assert!(is_allowed_transition(
            Some(QC_FAILED),
            WAITING_RESEND,
            false
        ));
        assert!(is_allowed_transition(
            Some(WAITING_RESEND),
            QC_PENDING,
            false
        ));
        assert!(!is_allowed_transition(Some(QC_FAILED), QC_PASSED, false));
        assert!(!is_allowed_transition(
            Some(WAITING_RESEND),
            QC_PASSED,
            false
        ));
        assert!(!is_allowed_transition(Some(QC_PASSED), QC_PENDING, false));
        assert!(is_allowed_transition(Some(QC_PASSED), QC_PENDING, true));
    }
}
