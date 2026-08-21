//! Device grants, single-doctor claiming and immutable report versions.

use dicom::core::{DataElement, VR};
use dicom::dictionary_std::tags;
use pacs_core::extract_metadata;
use pacs_core::fixture::{ct_instance, unique_uid};
use pacs_db::{ApproveDevice, StorageRecord};
use sqlx::migrate::MigrateDatabase;
use sqlx::{PgPool, Postgres};
use uuid::Uuid;

async fn pool() -> Option<PgPool> {
    dotenvy::dotenv().ok();
    let Ok(url) = std::env::var("PACS_TEST_DATABASE_URL") else {
        return None;
    };
    if !Postgres::database_exists(&url).await.unwrap_or(false) {
        let _ = Postgres::create_database(&url).await;
    }
    let pool = pacs_db::connect(&url).await.unwrap();
    pacs_db::migrate(&pool).await.unwrap();
    Some(pool)
}

#[tokio::test]
async fn device_scope_claim_and_signed_report_are_enforced() {
    let Some(pool) = pool().await else { return };
    let suffix = Uuid::new_v4();
    let admin: i64 = sqlx::query_scalar(
        "INSERT INTO users(institution_id,username,password_hash,role) VALUES(1,$1,'x','admin') RETURNING id",
    ).bind(format!("admin-{suffix}")).fetch_one(&pool).await.unwrap();
    let doctor: i64 = sqlx::query_scalar(
        "INSERT INTO users(institution_id,username,password_hash,role) VALUES(1,$1,'x','radiologist') RETURNING id",
    ).bind(format!("doctor-{suffix}")).fetch_one(&pool).await.unwrap();
    let outsider: i64 = sqlx::query_scalar(
        "INSERT INTO users(institution_id,username,password_hash,role) VALUES(1,$1,'x','radiologist') RETURNING id",
    ).bind(format!("outsider-{suffix}")).fetch_one(&pool).await.unwrap();
    let reviewer: i64 = sqlx::query_scalar(
        "INSERT INTO users(institution_id,username,password_hash,role) VALUES(1,$1,'x','radiologist') RETURNING id",
    ).bind(format!("reviewer-{suffix}")).fetch_one(&pool).await.unwrap();
    let technician: i64 = sqlx::query_scalar(
        "INSERT INTO users(institution_id,username,password_hash,role) VALUES(1,$1,'x','technician') RETURNING id",
    ).bind(format!("technician-{suffix}")).fetch_one(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO user_permission_grants(user_fk,permission,granted_by)\
         VALUES($1,'review_report',$2)",
    )
    .bind(reviewer)
    .bind(admin)
    .execute(&pool)
    .await
    .unwrap();

    let study = unique_uid();
    let series = unique_uid();
    let sop = unique_uid();
    let mut object = ct_instance(&study, &series, &sop);
    object.put(DataElement::new(
        tags::PATIENT_ID,
        VR::LO,
        format!("CLINICAL-{suffix}"),
    ));
    let metadata = extract_metadata(&object).unwrap();
    pacs_db::ingest_instance(
        &pool,
        &metadata,
        StorageRecord {
            relative_path: "clinical/test.dcm",
            size: 100,
            sha256: &[7; 32],
        },
    )
    .await
    .unwrap();
    pacs_db::record_dimse_origin(&pool, 1, &sop, "CT1", "10.0.0.1")
        .await
        .unwrap();
    let pending = pacs_db::list_devices(&pool, 1, None).await.unwrap();
    let device = pending
        .into_iter()
        .find(|d| d.calling_ae_title == "CT1" && d.source_ip == "10.0.0.1")
        .unwrap();
    assert!(device.linked_series_count >= 1);
    pacs_db::approve_device(
        &pool,
        1,
        device.id,
        ApproveDevice {
            name: "CT 1",
            modality_hint: Some("CT"),
        },
        admin,
    )
    .await
    .unwrap();
    pacs_db::replace_user_device_grants(&pool, 1, doctor, &[device.id], admin)
        .await
        .unwrap();

    assert!(
        pacs_db::can_access_series(&pool, 1, doctor, false, &series)
            .await
            .unwrap()
    );
    assert!(
        !pacs_db::can_access_series(&pool, 1, outsider, false, &series)
            .await
            .unwrap()
    );
    pacs_db::replace_user_device_grants(&pool, 1, reviewer, &[device.id], admin)
        .await
        .unwrap();
    let pending = pacs_db::get_study_qc(&pool, 1, &study).await.unwrap();
    assert_eq!(pending.status, "qc_pending");
    assert_eq!(pending.revision, 1);
    assert!(
        pending.checked_at.is_none(),
        "自动进入待质控不应伪装成已检查"
    );
    let failed = pacs_db::set_study_qc(
        &pool,
        1,
        &study,
        technician,
        pending.revision,
        "qc_failed",
        Some("missing_series"),
        Some("缺少薄层序列"),
    )
    .await
    .unwrap();
    assert!(
        !pacs_db::can_access_series(&pool, 1, doctor, false, &series)
            .await
            .unwrap(),
        "普通医生不得查看明确异常的 Study"
    );
    assert!(
        !pacs_db::can_diagnose_study(&pool, 1, doctor, false, &study)
            .await
            .unwrap(),
        "异常 Study 不得进入诊断动作"
    );
    sqlx::query(
        "INSERT INTO user_permission_grants(user_fk,permission,granted_by) VALUES($1,'view_abnormal_studies',$2)",
    )
    .bind(doctor)
    .bind(admin)
    .execute(&pool)
    .await
    .unwrap();
    assert!(
        pacs_db::can_access_series(&pool, 1, doctor, false, &series)
            .await
            .unwrap(),
        "显式授权后医生可以查看异常影像"
    );
    assert!(
        !pacs_db::can_diagnose_study(&pool, 1, doctor, false, &study)
            .await
            .unwrap(),
        "异常查看权限不得升级为领取或报告权限"
    );
    let waiting = pacs_db::set_study_qc(
        &pool,
        1,
        &study,
        technician,
        failed.revision,
        "waiting_resend",
        Some("missing_series"),
        Some("已通知设备补传"),
    )
    .await
    .unwrap();
    assert!(
        pacs_db::set_study_qc(
            &pool,
            1,
            &study,
            technician,
            waiting.revision,
            "qc_passed",
            None,
            None,
        )
        .await
        .is_err(),
        "等待补传不能跳过重新质控直接通过"
    );
    let pending = pacs_db::set_study_qc(
        &pool,
        1,
        &study,
        technician,
        waiting.revision,
        "qc_pending",
        None,
        Some("补传已到达，重新质控"),
    )
    .await
    .unwrap();
    let passed = pacs_db::set_study_qc(
        &pool,
        1,
        &study,
        technician,
        pending.revision,
        "qc_passed",
        None,
        Some("影像完整"),
    )
    .await
    .unwrap();
    assert_eq!(passed.status, "qc_passed");

    // 新 SOP 到达时，已通过的 Study 必须在同一入库事务中自动重开；
    // 同一 SOP 的相同内容重传只能幂等，不得再次增加 QC revision。
    let second_sop = unique_uid();
    let second_object = ct_instance(&study, &series, &second_sop);
    let second_metadata = extract_metadata(&second_object).unwrap();
    let second = pacs_db::ingest_instance(
        &pool,
        &second_metadata,
        StorageRecord {
            relative_path: "clinical/second.dcm",
            size: 101,
            sha256: &[8; 32],
        },
    )
    .await
    .unwrap();
    assert!(second.instance_created);
    let reopened = pacs_db::get_study_qc(&pool, 1, &study).await.unwrap();
    assert_eq!(reopened.status, "qc_pending");
    assert_eq!(reopened.revision, passed.revision + 1);
    assert!(reopened.checked_at.is_none(), "补传重开后仍未完成质控");
    let events = pacs_db::list_study_qc_events(&pool, 1, &study)
        .await
        .unwrap();
    let reopen_event = events.last().unwrap();
    assert_eq!(reopen_event.actor_kind, "system");
    assert_eq!(reopen_event.actor_id, None);
    assert_eq!(reopen_event.to_status, "qc_pending");

    let duplicate = pacs_db::ingest_instance(
        &pool,
        &second_metadata,
        StorageRecord {
            relative_path: "clinical/second.dcm",
            size: 101,
            sha256: &[8; 32],
        },
    )
    .await
    .unwrap();
    assert!(!duplicate.instance_created);
    let still_pending = pacs_db::get_study_qc(&pool, 1, &study).await.unwrap();
    assert_eq!(still_pending.revision, reopened.revision);
    sqlx::query("UPDATE dicom_devices SET status='disabled' WHERE id=$1")
        .bind(device.id)
        .execute(&pool)
        .await
        .unwrap();
    assert!(
        pacs_db::set_study_qc(
            &pool,
            1,
            &study,
            technician,
            still_pending.revision,
            "qc_passed",
            None,
            Some("停用设备不应通过")
        )
        .await
        .is_err(),
        "停用来源设备不能质控通过"
    );
    sqlx::query("UPDATE dicom_devices SET status='active' WHERE id=$1")
        .bind(device.id)
        .execute(&pool)
        .await
        .unwrap();
    let passed = pacs_db::set_study_qc(
        &pool,
        1,
        &study,
        technician,
        still_pending.revision,
        "qc_passed",
        None,
        Some("补传影像完整"),
    )
    .await
    .unwrap();
    assert_eq!(passed.status, "qc_passed");
    assert!(
        pacs_db::set_study_qc(
            &pool,
            1,
            &study,
            technician,
            pending.revision,
            "qc_failed",
            Some("stale_update"),
            Some("过期版本不应写入"),
        )
        .await
        .is_err(),
        "过期 revision 必须产生并发冲突"
    );
    let queue = pacs_db::list_clinical_work(
        &pool,
        1,
        doctor,
        false,
        pacs_db::institution_today(&pool, 1).await.unwrap(),
        None,
    )
    .await
    .unwrap();
    let item = queue
        .into_iter()
        .find(|item| item.series_uid == series)
        .unwrap();
    pacs_db::claim_work_item(&pool, 1, item.id, doctor, item.revision)
        .await
        .unwrap();
    assert!(
        pacs_db::claim_work_item(&pool, 1, item.id, outsider, item.revision)
            .await
            .is_err()
    );

    let report = pacs_db::create_report(
        &pool,
        1,
        doctor,
        &study,
        std::slice::from_ref(&series),
        None,
        false,
    )
    .await
    .unwrap();
    let request = pacs_db::create_exam_request(
        &pool,
        1,
        technician,
        pacs_db::ExamRequestInput {
            patient_id: &format!("CLINICAL-{suffix}"),
            patient_name: "临床测试患者",
            patient_birth_date: None,
            patient_sex: Some("M"),
            modality: "CT",
            body_part: "胸部",
            request_type: "平扫",
            clinical_indication: "咳嗽两周，排除肺部感染",
            scheduled_at: None,
        },
    )
    .await
    .unwrap();
    let request = pacs_db::bind_exam_request(&pool, 1, request.id, &study, request.revision)
        .await
        .unwrap();
    assert_eq!(request.status, "executed");
    let report = pacs_db::update_report_draft(
        &pool,
        1,
        report.id,
        doctor,
        report.revision,
        "双肺纹理清晰",
        "未见明确异常",
        None,
        None,
        false,
        false,
    )
    .await
    .unwrap();
    let request_after_draft = pacs_db::exam_request_for_study(&pool, 1, &study)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        request_after_draft.status, "executed",
        "仅保存草稿不得提前完成申请单"
    );
    assert!(
        pacs_db::sign_report(&pool, 1, report.id, doctor, report.revision)
            .await
            .is_err(),
        "作者直签必须被数据层拒绝"
    );
    pacs_db::submit_report(&pool, 1, report.id, doctor, report.revision)
        .await
        .unwrap();
    pacs_db::start_report_review(&pool, 1, report.id, reviewer, report.revision + 1)
        .await
        .unwrap();
    pacs_db::return_report(
        &pool,
        1,
        report.id,
        reviewer,
        report.revision + 2,
        "请补充右肺上叶结节描述",
    )
    .await
    .unwrap();
    assert!(
        pacs_db::release_work_item(&pool, 1, item.id, doctor, false, item.revision + 1)
            .await
            .is_err(),
        "报告退回作者编辑期间不得释放工作项"
    );
    let returned = pacs_db::list_reports(&pool, 1, doctor, false, &study)
        .await
        .unwrap()
        .into_iter()
        .next()
        .unwrap();
    assert_eq!(returned.status, "returned");
    assert_eq!(
        returned.review_comment.as_deref(),
        Some("请补充右肺上叶结节描述")
    );
    assert!(
        pacs_db::submit_report(&pool, 1, report.id, doctor, returned.revision)
            .await
            .is_err(),
        "退回后必须由作者先修改才能重新提交"
    );
    assert!(
        pacs_db::update_report_draft(
            &pool,
            1,
            report.id,
            outsider,
            returned.revision,
            "越权修改",
            "不应成功",
            None,
            None,
            false,
            false,
        )
        .await
        .is_err(),
        "退回后仍仅允许原作者修改"
    );
    let returned = pacs_db::update_report_draft(
        &pool,
        1,
        report.id,
        doctor,
        returned.revision,
        "双肺纹理清晰，右肺上叶未见明确结节",
        "未见明确异常",
        None,
        None,
        false,
        false,
    )
    .await
    .unwrap();
    pacs_db::submit_report(&pool, 1, report.id, doctor, returned.revision)
        .await
        .unwrap();
    pacs_db::start_report_review(&pool, 1, report.id, reviewer, returned.revision + 1)
        .await
        .unwrap();
    pacs_db::approve_report(
        &pool,
        1,
        report.id,
        reviewer,
        returned.revision + 2,
        false,
        None,
        None,
        None,
        Some("审核通过"),
    )
    .await
    .unwrap();
    let request = pacs_db::exam_request_for_study(&pool, 1, &study)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(request.status, "completed", "审核签发应自动闭环申请单");
    assert!(
        pacs_db::update_exam_request(
            &pool,
            1,
            request.id,
            request.revision,
            pacs_db::ExamRequestInput {
                patient_id: &request.patient_id,
                patient_name: &request.patient_name,
                patient_birth_date: request.patient_birth_date,
                patient_sex: request.patient_sex.as_deref(),
                modality: &request.modality,
                body_part: &request.body_part,
                request_type: &request.request_type,
                clinical_indication: "完成后不得编辑",
                scheduled_at: request.scheduled_at,
            },
        )
        .await
        .is_err(),
        "已完成申请单不得编辑"
    );
    let versions = pacs_db::list_report_versions(&pool, 1, report.id, doctor, false)
        .await
        .unwrap();
    assert_eq!(versions.len(), 1);
    assert_eq!(versions[0].findings, "双肺纹理清晰，右肺上叶未见明确结节");
    let events = pacs_db::list_report_review_events(&pool, 1, report.id, doctor, false)
        .await
        .unwrap();
    assert!(events.iter().any(|event| event.action == "returned"));
    assert_eq!(
        events
            .iter()
            .filter(|event| event.action == "submitted")
            .count(),
        2,
        "退回修改后必须重新提交审核"
    );
    let audited: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM audit_log WHERE user_fk=$1 AND action='report_signed' AND detail->>'report_id'=$2)",
    )
    .bind(reviewer)
    .bind(report.id.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(audited, "签发和审计必须在同一事务内完成");
}
