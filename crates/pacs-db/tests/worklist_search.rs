//! 搜索增强 v1（设计文档 §8.2，模块 D）：/patients 组合筛选 + keyset 分页 + 筛选候选值。
//!
//! 依赖 `PACS_TEST_DATABASE_URL`；未设置时跳过（与既有 integration tests 一致）。
//! 测试数据库跨运行共享，故每个测试在**独立机构**内造数据（institution_id 隔离，
//! 与既有测试用 UUID 后缀隔离数据同理），避免残留数据互相污染。
//! `submitted` 状态属于并行模块 A 的迁移 0026，本克隆内尚未落库——测试在 setup 中
//! 把 diagnostic_reports 的状态 CHECK 扩展为 5 态（模拟合并后 schema），使
//! 0028 的筛选 SQL 在合并后的真实 schema 上可被验证。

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

/// 每个测试一个独立机构，返回 institution_id。
async fn seed_institution(pool: &PgPool) -> i64 {
    let suffix = Uuid::new_v4();
    sqlx::query_scalar("INSERT INTO institutions(code, name) VALUES ($1, $2) RETURNING id")
        .bind(format!("search-{suffix}"))
        .bind("搜索增强测试机构")
        .fetch_one(pool)
        .await
        .unwrap()
}

/// 模拟 0026 合并后的 5 态 CHECK（仅在需要 `submitted` 状态数据的测试内调用）。
async fn ensure_five_state_check(pool: &PgPool) {
    sqlx::query(
        "ALTER TABLE diagnostic_reports
             DROP CONSTRAINT IF EXISTS diagnostic_reports_status_known",
    )
    .execute(pool)
    .await
    .unwrap();
    sqlx::query(
        "ALTER TABLE diagnostic_reports
             ADD CONSTRAINT diagnostic_reports_status_known
             CHECK (status IN ('draft', 'submitted', 'under_review', 'signed', 'amending'))",
    )
    .execute(pool)
    .await
    .unwrap();
}

async fn seed_user(pool: &PgPool, institution_id: i64, role: &str) -> i64 {
    let suffix = Uuid::new_v4();
    sqlx::query_scalar(
        "INSERT INTO users(institution_id, username, password_hash, role)
         VALUES ($1, $2, 'x', $3) RETURNING id",
    )
    .bind(institution_id)
    .bind(format!("u-{role}-{suffix}"))
    .bind(role)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn seed_device(pool: &PgPool, institution_id: i64, name: &str) -> Uuid {
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO dicom_devices(id, institution_id, name, calling_ae_title, source_ip, status)
         VALUES ($1, $2, $3, $3, '10.0.0.1', 'active')",
    )
    .bind(id)
    .bind(institution_id)
    .bind(name)
    .execute(pool)
    .await
    .unwrap();
    id
}

/// 造一个病人 + 一个检查（含一个序列 + 可选报告），返回 (patient_id, study_id)。
/// `author` 为报告作者用户 id（仅在有报告时使用）。
#[allow(clippy::too_many_arguments)]
async fn seed_study(
    pool: &PgPool,
    institution_id: i64,
    patient_id: &str,
    name: &str,
    study_date: Option<chrono::NaiveDate>,
    modalities: &[&str],
    device: Uuid,
    report: Option<(&str, bool)>,
    author: i64,
) -> (i64, i64) {
    let suffix = Uuid::new_v4();
    let patient: i64 = sqlx::query_scalar(
        "INSERT INTO patients(institution_id, patient_id, name, name_normalized)
         VALUES ($1, $2, $3, $3) RETURNING id",
    )
    .bind(institution_id)
    .bind(format!("{patient_id}-{suffix}"))
    .bind(name)
    .fetch_one(pool)
    .await
    .unwrap();
    let study: i64 = sqlx::query_scalar(
        "INSERT INTO studies(patient_fk, institution_id, study_instance_uid, study_date, modalities)
         VALUES ($1, $2, $3, $4, $5) RETURNING id",
    )
    .bind(patient)
    .bind(institution_id)
    .bind(format!("1.2.3.{}", Uuid::new_v4()))
    .bind(study_date)
    .bind(modalities)
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO series(study_fk, series_instance_uid, modality, number_of_instances,
                            source_device_fk, source_status)
         VALUES ($1, $2, $3, 1, $4, 'trusted')",
    )
    .bind(study)
    .bind(format!("1.2.4.{}", Uuid::new_v4()))
    .bind(modalities.first().copied())
    .bind(device)
    .execute(pool)
    .await
    .unwrap();
    if let Some((status, is_positive)) = report {
        sqlx::query(
            "INSERT INTO diagnostic_reports(id, institution_id, study_fk, author_fk, status, is_positive)
             VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(Uuid::new_v4())
        .bind(institution_id)
        .bind(study)
        .bind(author)
        .bind(status)
        .bind(is_positive)
        .execute(pool)
        .await
        .unwrap();
    }
    (patient, study)
}

fn date(y: i32, m: u32, d: u32) -> chrono::NaiveDate {
    chrono::NaiveDate::from_ymd_opt(y, m, d).unwrap()
}

/// 给检查的序列写 body_part_examined（智能搜索部位筛选/候选的数据源）。
async fn set_series_body_part(pool: &PgPool, study_id: i64, body_part: &str) {
    sqlx::query("UPDATE series SET body_part_examined = $1 WHERE study_fk = $2")
        .bind(body_part)
        .bind(study_id)
        .execute(pool)
        .await
        .unwrap();
}

/// 日期范围/设备/模态/报告状态各自生效 + 组合 + 姓名/PatientID 模糊匹配保留。
#[tokio::test]
async fn combined_filters_each_apply_and_compose() {
    let Some(pool) = pool().await else { return };
    ensure_five_state_check(&pool).await;
    let inst = seed_institution(&pool).await;
    let admin = seed_user(&pool, inst, "admin").await;
    let dev_ct = seed_device(&pool, inst, "CT-Scanner-A").await;
    let dev_mr = seed_device(&pool, inst, "MR-Scanner-B").await;

    // 病人 A：CT 2024-01-10，已签发（阴性）。
    let (p_a, _) = seed_study(
        &pool,
        inst,
        "PA",
        "张三",
        Some(date(2024, 1, 10)),
        &["CT"],
        dev_ct,
        Some(("signed", false)),
        admin,
    )
    .await;
    // 病人 B：CT 2024-02-10，draft。
    let (p_b, _) = seed_study(
        &pool,
        inst,
        "PB",
        "李四",
        Some(date(2024, 2, 10)),
        &["CT"],
        dev_ct,
        Some(("draft", false)),
        admin,
    )
    .await;
    // 病人 C：MR 2024-03-10，无报告（pending）。
    let (p_c, _) = seed_study(
        &pool,
        inst,
        "PC",
        "王五",
        Some(date(2024, 3, 10)),
        &["MR"],
        dev_mr,
        None,
        admin,
    )
    .await;
    // 病人 D：CT 2024-04-10，submitted（待审）。
    let (p_d, _) = seed_study(
        &pool,
        inst,
        "PD",
        "赵六",
        Some(date(2024, 4, 10)),
        &["CT"],
        dev_ct,
        Some(("submitted", false)),
        admin,
    )
    .await;
    // 病人 E：CT 2024-05-10，signed + positive。
    let (p_e, _) = seed_study(
        &pool,
        inst,
        "PE",
        "钱七",
        Some(date(2024, 5, 10)),
        &["CT"],
        dev_ct,
        Some(("signed", true)),
        admin,
    )
    .await;

    // 无筛选：全部 5 个病人。
    let page = pacs_db::list_patients(
        &pool, inst, admin, true, "", None, None, None, None, None, None, None, 0, 100,
    )
    .await
    .unwrap();
    let mut ids: Vec<i64> = page.patients.iter().map(|p| p.id).collect();
    ids.sort_unstable();
    assert_eq!(ids, vec![p_a, p_b, p_c, p_d, p_e]);
    // 计数桶：B=我的 draft（writing）、C=无报告（pending）、D=submitted（待审）、A/E=signed。
    let by_id: std::collections::HashMap<i64, &pacs_db::PatientSummary> =
        page.patients.iter().map(|p| (p.id, p)).collect();
    assert_eq!(by_id[&p_b].writing_studies, 1);
    assert_eq!(by_id[&p_c].pending_studies, 1);
    assert_eq!(by_id[&p_d].submitted_studies, 1);
    assert_eq!(by_id[&p_d].under_review_studies, 0);
    assert_eq!(by_id[&p_a].signed_studies, 1);
    assert_eq!(by_id[&p_e].signed_studies, 1);

    // 日期范围：2024-02-01..2024-04-30 → B、C、D。
    let page = pacs_db::list_patients(
        &pool,
        inst,
        admin,
        true,
        "",
        Some(date(2024, 2, 1)),
        Some(date(2024, 4, 30)),
        None,
        None,
        None,
        None,
        None,
        0,
        100,
    )
    .await
    .unwrap();
    let mut ids: Vec<i64> = page.patients.iter().map(|p| p.id).collect();
    ids.sort_unstable();
    assert_eq!(ids, vec![p_b, p_c, p_d]);
    // 单边：from_date 只给下限。
    let page = pacs_db::list_patients(
        &pool,
        inst,
        admin,
        true,
        "",
        Some(date(2024, 4, 1)),
        None,
        None,
        None,
        None,
        None,
        None,
        0,
        100,
    )
    .await
    .unwrap();
    let mut ids: Vec<i64> = page.patients.iter().map(|p| p.id).collect();
    ids.sort_unstable();
    assert_eq!(ids, vec![p_d, p_e]);

    // 设备：MR-Scanner-B → C。
    let page = pacs_db::list_patients(
        &pool,
        inst,
        admin,
        true,
        "",
        None,
        None,
        Some(dev_mr),
        None,
        None,
        None,
        None,
        0,
        100,
    )
    .await
    .unwrap();
    assert_eq!(
        page.patients.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![p_c]
    );
    // 设备 + 日期组合 → 空。
    let page = pacs_db::list_patients(
        &pool,
        inst,
        admin,
        true,
        "",
        Some(date(2024, 1, 1)),
        Some(date(2024, 1, 31)),
        Some(dev_mr),
        None,
        None,
        None,
        None,
        0,
        100,
    )
    .await
    .unwrap();
    assert!(page.patients.is_empty());

    // 模态：MR → C；CT → A、B、D、E。
    let page = pacs_db::list_patients(
        &pool,
        inst,
        admin,
        true,
        "",
        None,
        None,
        None,
        Some("MR"),
        None,
        None,
        None,
        0,
        100,
    )
    .await
    .unwrap();
    assert_eq!(
        page.patients.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![p_c]
    );
    let page = pacs_db::list_patients(
        &pool,
        inst,
        admin,
        true,
        "",
        None,
        None,
        None,
        Some("CT"),
        None,
        None,
        None,
        0,
        100,
    )
    .await
    .unwrap();
    let mut ids: Vec<i64> = page.patients.iter().map(|p| p.id).collect();
    ids.sort_unstable();
    assert_eq!(ids, vec![p_a, p_b, p_d, p_e]);

    // 报告状态：pending（无报告或 draft）→ B、C；submitted → D；signed → A、E；positive → E。
    let page = pacs_db::list_patients(
        &pool,
        inst,
        admin,
        true,
        "",
        None,
        None,
        None,
        None,
        Some(pacs_db::REPORT_STATUS_PENDING),
        None,
        None,
        0,
        100,
    )
    .await
    .unwrap();
    let mut ids: Vec<i64> = page.patients.iter().map(|p| p.id).collect();
    ids.sort_unstable();
    assert_eq!(ids, vec![p_b, p_c]);
    let page = pacs_db::list_patients(
        &pool,
        inst,
        admin,
        true,
        "",
        None,
        None,
        None,
        None,
        Some(pacs_db::REPORT_STATUS_SUBMITTED),
        None,
        None,
        0,
        100,
    )
    .await
    .unwrap();
    assert_eq!(
        page.patients.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![p_d]
    );
    let page = pacs_db::list_patients(
        &pool,
        inst,
        admin,
        true,
        "",
        None,
        None,
        None,
        None,
        Some(pacs_db::REPORT_STATUS_SIGNED),
        None,
        None,
        0,
        100,
    )
    .await
    .unwrap();
    let mut ids: Vec<i64> = page.patients.iter().map(|p| p.id).collect();
    ids.sort_unstable();
    assert_eq!(ids, vec![p_a, p_e]);
    let page = pacs_db::list_patients(
        &pool,
        inst,
        admin,
        true,
        "",
        None,
        None,
        None,
        None,
        Some(pacs_db::REPORT_STATUS_POSITIVE),
        None,
        None,
        0,
        100,
    )
    .await
    .unwrap();
    assert_eq!(
        page.patients.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![p_e]
    );

    // 组合：日期 + 模态 + 报告状态 + 设备 → E。
    let page = pacs_db::list_patients(
        &pool,
        inst,
        admin,
        true,
        "",
        Some(date(2024, 5, 1)),
        Some(date(2024, 5, 31)),
        Some(dev_ct),
        Some("CT"),
        Some(pacs_db::REPORT_STATUS_SIGNED),
        None,
        None,
        0,
        100,
    )
    .await
    .unwrap();
    assert_eq!(
        page.patients.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![p_e]
    );

    // 姓名模糊匹配 + 筛选组合：query="李" + 日期范围 → B。
    let page = pacs_db::list_patients(
        &pool,
        inst,
        admin,
        true,
        "李",
        Some(date(2024, 2, 1)),
        Some(date(2024, 2, 28)),
        None,
        None,
        None,
        None,
        None,
        0,
        100,
    )
    .await
    .unwrap();
    assert_eq!(
        page.patients.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![p_b]
    );
    // PatientID 模糊匹配保留：query 匹配 PA- 前缀的病人（A）。
    let page = pacs_db::list_patients(
        &pool, inst, admin, true, "PA-", None, None, None, None, None, None, None, 0, 100,
    )
    .await
    .unwrap();
    assert_eq!(
        page.patients.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![p_a]
    );
}

/// keyset 分页：(MAX(study_date), id) 游标翻页无重复、无遗漏，has_more 正确。
#[tokio::test]
async fn keyset_pagination_walks_all_pages_without_duplicates() {
    let Some(pool) = pool().await else { return };
    let inst = seed_institution(&pool).await;
    let admin = seed_user(&pool, inst, "admin").await;
    let dev = seed_device(&pool, inst, "CT-Scanner-A").await;

    // 12 个病人：日期跨 10 天，其中 2 个无日期（NULL 排最后）。
    let mut patients = Vec::new();
    for i in 0..10 {
        let (pid, _) = seed_study(
            &pool,
            inst,
            &format!("KP{i:02}"),
            &format!("病人{i:02}"),
            Some(date(2024, 6, 1 + i)),
            &["CT"],
            dev,
            None,
            admin,
        )
        .await;
        patients.push(pid);
    }
    let (null_a, _) = seed_study(
        &pool,
        inst,
        "KPNULLA",
        "病人NULLA",
        None,
        &["CT"],
        dev,
        None,
        admin,
    )
    .await;
    let (null_b, _) = seed_study(
        &pool,
        inst,
        "KPNULLB",
        "病人NULLB",
        None,
        &["CT"],
        dev,
        None,
        admin,
    )
    .await;

    // 期望顺序：日期倒序（2024-06-10 → 2024-06-01），然后 NULL 按 id 升序。
    let mut expected = patients.clone();
    expected.reverse();
    expected.push(null_a);
    expected.push(null_b);

    let mut seen = Vec::new();
    let mut cursor = (None, 0);
    let mut page = pacs_db::list_patients(
        &pool, inst, admin, true, "", None, None, None, None, None, None, cursor.0, cursor.1, 3,
    )
    .await
    .unwrap();
    let mut pages = 0;
    loop {
        pages += 1;
        assert!(page.patients.len() <= 3);
        for p in &page.patients {
            assert!(!seen.contains(&p.id), "病人 {} 重复出现", p.id);
            seen.push(p.id);
        }
        if !page.has_more {
            break;
        }
        let last = page.patients.last().unwrap();
        cursor = (last.latest_study_date, last.id);
        page = pacs_db::list_patients(
            &pool, inst, admin, true, "", None, None, None, None, None, None, cursor.0, cursor.1, 3,
        )
        .await
        .unwrap();
    }
    assert_eq!(pages, 4, "12 个病人按 limit=3 应为 4 页");
    assert_eq!(seen, expected, "keyset 翻页顺序应等于期望全局顺序");
    assert!(!page.has_more, "最后一页 has_more 应为 false");

    // 无 cursor（第一页）等价于直接取前 limit 行。
    let first = pacs_db::list_patients(
        &pool, inst, admin, true, "", None, None, None, None, None, None, None, 0, 3,
    )
    .await
    .unwrap();
    assert_eq!(
        first.patients.iter().map(|p| p.id).collect::<Vec<_>>(),
        expected[..3]
    );
    assert!(first.has_more);

    // 日期范围 + keyset 组合翻页：只取 6 月数据（10 个有日期病人 → ceil(10/4)=3 页）。
    let mut seen_dated = Vec::new();
    let mut cursor = (None, 0);
    let mut page = pacs_db::list_patients(
        &pool,
        inst,
        admin,
        true,
        "",
        Some(date(2024, 6, 1)),
        Some(date(2024, 6, 30)),
        None,
        None,
        None,
        None,
        cursor.0,
        cursor.1,
        4,
    )
    .await
    .unwrap();
    let mut pages = 0;
    loop {
        pages += 1;
        for p in &page.patients {
            assert!(!seen_dated.contains(&p.id));
            seen_dated.push(p.id);
        }
        if !page.has_more {
            break;
        }
        let last = page.patients.last().unwrap();
        cursor = (last.latest_study_date, last.id);
        page = pacs_db::list_patients(
            &pool,
            inst,
            admin,
            true,
            "",
            Some(date(2024, 6, 1)),
            Some(date(2024, 6, 30)),
            None,
            None,
            None,
            None,
            cursor.0,
            cursor.1,
            4,
        )
        .await
        .unwrap();
    }
    assert_eq!(pages, 3, "10 个日期内病人按 limit=4 应为 3 页");
    assert_eq!(seen_dated.len(), 10);
}

/// N-1 回归：submitted / under_review 计入独立计数桶（前端徽标据此区分五态），
/// 且 study 级报告状态原样透出，供展开列表显示 待审核/审核中。
#[tokio::test]
async fn review_states_are_counted_and_surfaced() {
    let Some(pool) = pool().await else { return };
    ensure_five_state_check(&pool).await;
    let inst = seed_institution(&pool).await;
    let admin = seed_user(&pool, inst, "admin").await;
    let dev = seed_device(&pool, inst, "CT-Scanner-A").await;

    let (p_sub, _) = seed_study(
        &pool,
        inst,
        "RS1",
        "审核提交者",
        Some(date(2024, 7, 1)),
        &["CT"],
        dev,
        Some(("submitted", false)),
        admin,
    )
    .await;
    let (p_rev, _) = seed_study(
        &pool,
        inst,
        "RS2",
        "审核中者",
        Some(date(2024, 7, 2)),
        &["CT"],
        dev,
        Some(("under_review", false)),
        admin,
    )
    .await;

    let page = pacs_db::list_patients(
        &pool, inst, admin, true, "", None, None, None, None, None, None, None, 0, 100,
    )
    .await
    .unwrap();
    let by_id: std::collections::HashMap<i64, &pacs_db::PatientSummary> =
        page.patients.iter().map(|p| (p.id, p)).collect();
    let sub = by_id.get(&p_sub).unwrap();
    assert_eq!(sub.submitted_studies, 1);
    assert_eq!(sub.under_review_studies, 0);
    assert_eq!(sub.signed_studies, 0);
    let rev = by_id.get(&p_rev).unwrap();
    assert_eq!(rev.submitted_studies, 0);
    assert_eq!(rev.under_review_studies, 1);
    assert_eq!(rev.signed_studies, 0);

    // study 级状态原样透出。
    let studies = pacs_db::list_patient_studies(&pool, inst, admin, true, p_sub)
        .await
        .unwrap();
    assert_eq!(studies.len(), 1);
    assert_eq!(studies[0].report_status, "submitted");
    let studies = pacs_db::list_patient_studies(&pool, inst, admin, true, p_rev)
        .await
        .unwrap();
    assert_eq!(studies[0].report_status, "under_review");
}

/// 筛选候选值：设备下拉 + 模态下拉（含设备可见性）。
#[tokio::test]
async fn filter_options_list_devices_and_modalities() {
    let Some(pool) = pool().await else { return };
    let inst = seed_institution(&pool).await;
    let admin = seed_user(&pool, inst, "admin").await;
    let dev_ct = seed_device(&pool, inst, "CT-Scanner-A").await;
    let dev_mr = seed_device(&pool, inst, "MR-Scanner-B").await;
    seed_study(
        &pool,
        inst,
        "FO1",
        "病人一",
        Some(date(2024, 1, 1)),
        &["CT"],
        dev_ct,
        None,
        admin,
    )
    .await;
    seed_study(
        &pool,
        inst,
        "FO2",
        "病人二",
        Some(date(2024, 1, 2)),
        &["MR"],
        dev_mr,
        None,
        admin,
    )
    .await;
    seed_study(
        &pool,
        inst,
        "FO3",
        "病人三",
        Some(date(2024, 1, 3)),
        &["CT", "MR"],
        dev_ct,
        None,
        admin,
    )
    .await;

    let options = pacs_db::list_patient_filter_options(&pool, inst, admin, true)
        .await
        .unwrap();
    let mut devices: Vec<String> = options.devices.iter().map(|d| d.name.clone()).collect();
    devices.sort_unstable();
    assert_eq!(
        devices,
        vec!["CT-Scanner-A".to_owned(), "MR-Scanner-B".to_owned()]
    );
    assert_eq!(options.modalities, vec!["CT".to_owned(), "MR".to_owned()]);
}

/// 非管理员：仅返回有可见（已授权 active 设备 + trusted 序列）数据的设备/模态。
#[tokio::test]
async fn filter_options_respect_device_visibility_for_non_admin() {
    let Some(pool) = pool().await else { return };
    let inst = seed_institution(&pool).await;
    let doctor = seed_user(&pool, inst, "radiologist").await;
    let granted = seed_device(&pool, inst, "Granted-Scanner").await;
    let hidden = seed_device(&pool, inst, "Hidden-Scanner").await;
    seed_study(
        &pool,
        inst,
        "VIS1",
        "可见病人",
        Some(date(2024, 1, 1)),
        &["CT"],
        granted,
        None,
        doctor,
    )
    .await;
    seed_study(
        &pool,
        inst,
        "VIS2",
        "隐藏病人",
        Some(date(2024, 1, 2)),
        &["MR"],
        hidden,
        None,
        doctor,
    )
    .await;
    // 授信：granted 设备对本医生可见。
    sqlx::query(
        "INSERT INTO user_device_grants(user_fk, device_fk, granted_by) VALUES ($1, $2, $1)",
    )
    .bind(doctor)
    .bind(granted)
    .execute(&pool)
    .await
    .unwrap();

    let options = pacs_db::list_patient_filter_options(&pool, inst, doctor, false)
        .await
        .unwrap();
    assert_eq!(
        options
            .devices
            .iter()
            .map(|d| d.name.as_str())
            .collect::<Vec<_>>(),
        vec!["Granted-Scanner"]
    );
    assert_eq!(options.modalities, vec!["CT".to_owned()]);
}

/// 智能搜索 v2：body_part 筛选（ILIKE %值% 包含匹配）+ 组合筛选 + 部位候选可见性。
#[tokio::test]
async fn body_part_filter_applies_and_candidates_respect_visibility() {
    let Some(pool) = pool().await else { return };
    let inst = seed_institution(&pool).await;
    let admin = seed_user(&pool, inst, "admin").await;
    let dev_ct = seed_device(&pool, inst, "CT-Scanner-A").await;
    let dev_mr = seed_device(&pool, inst, "MR-Scanner-B").await;

    // 病人 A：CT 胸部；病人 B：CT 头部；病人 C：MR 腹部（MR 设备未授权）；病人 D：CT 无部位。
    let (p_chest_ct, s_chest_ct) = seed_study(
        &pool,
        inst,
        "BP1",
        "张三",
        Some(date(2024, 1, 10)),
        &["CT"],
        dev_ct,
        None,
        admin,
    )
    .await;
    set_series_body_part(&pool, s_chest_ct, "胸部").await;
    let (_p_head_ct, s_head_ct) = seed_study(
        &pool,
        inst,
        "BP2",
        "李四",
        Some(date(2024, 1, 11)),
        &["CT"],
        dev_ct,
        None,
        admin,
    )
    .await;
    set_series_body_part(&pool, s_head_ct, "头部").await;
    let (_p_abdomen_mr, s_abdomen_mr) = seed_study(
        &pool,
        inst,
        "BP3",
        "王五",
        Some(date(2024, 1, 12)),
        &["MR"],
        dev_mr,
        None,
        admin,
    )
    .await;
    set_series_body_part(&pool, s_abdomen_mr, "腹部").await;
    let (p_no_part, _) = seed_study(
        &pool,
        inst,
        "BP4",
        "赵六",
        Some(date(2024, 1, 13)),
        &["CT"],
        dev_ct,
        None,
        admin,
    )
    .await;

    // body_part 单独筛选：胸 → A（ILIKE %胸% 包含匹配）。
    let page = pacs_db::list_patients(
        &pool,
        inst,
        admin,
        true,
        "",
        None,
        None,
        None,
        None,
        None,
        Some("胸"),
        None,
        0,
        100,
    )
    .await
    .unwrap();
    let ids: Vec<i64> = page.patients.iter().map(|p| p.id).collect();
    assert_eq!(ids, vec![p_chest_ct]);

    // body_part + 模态组合：胸 + CT → A。
    let page = pacs_db::list_patients(
        &pool,
        inst,
        admin,
        true,
        "",
        None,
        None,
        None,
        Some("CT"),
        None,
        Some("胸"),
        None,
        0,
        100,
    )
    .await
    .unwrap();
    assert_eq!(
        page.patients.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![p_chest_ct]
    );

    // body_part + 姓名组合：胸 + 张 → A。
    let page = pacs_db::list_patients(
        &pool,
        inst,
        admin,
        true,
        "张",
        None,
        None,
        None,
        None,
        None,
        Some("胸"),
        None,
        0,
        100,
    )
    .await
    .unwrap();
    assert_eq!(
        page.patients.iter().map(|p| p.id).collect::<Vec<_>>(),
        vec![p_chest_ct]
    );

    // 不筛选部位：无部位病人 D 也出现。
    let page = pacs_db::list_patients(
        &pool, inst, admin, true, "", None, None, None, None, None, None, None, 0, 100,
    )
    .await
    .unwrap();
    assert!(page.patients.iter().any(|p| p.id == p_no_part));

    // 候选值：管理员看到全部（去重、非空；排序按库内 collation，测试侧排序后比对）。
    let options = pacs_db::list_patient_filter_options(&pool, inst, admin, true)
        .await
        .unwrap();
    let mut admin_parts = options.body_parts.clone();
    admin_parts.sort_unstable();
    assert_eq!(
        admin_parts,
        vec!["头部".to_owned(), "胸部".to_owned(), "腹部".to_owned()]
    );

    // 非管理员：仅可见已授权设备上的部位（MR-Scanner-B 未授权 → 「腹部」被过滤，
    // 只留 CT 设备的「头部」「胸部」）。
    let doctor = seed_user(&pool, inst, "radiologist").await;
    sqlx::query(
        "INSERT INTO user_device_grants(user_fk, device_fk, granted_by) VALUES ($1, $2, $1)",
    )
    .bind(doctor)
    .bind(dev_ct)
    .execute(&pool)
    .await
    .unwrap();
    let options = pacs_db::list_patient_filter_options(&pool, inst, doctor, false)
        .await
        .unwrap();
    let mut doctor_parts = options.body_parts.clone();
    doctor_parts.sort_unstable();
    assert_eq!(doctor_parts, vec!["头部".to_owned(), "胸部".to_owned()]);
}
