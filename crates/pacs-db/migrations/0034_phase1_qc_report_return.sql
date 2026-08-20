-- v0.5 Phase 1：Study 影像质控 + 报告退回作者闭环。
--
-- 历史 Study 没有 study_qc 行。应用层把“无记录”作为兼容状态：继续进入普通队列；
-- 只有明确异常（qc_failed / waiting_resend / needs_manual_review）才默认拦截。

ALTER TABLE diagnostic_reports
    DROP CONSTRAINT diagnostic_reports_status_known,
    ADD CONSTRAINT diagnostic_reports_status_known
        CHECK (status IN (
            'draft', 'submitted', 'under_review', 'returned', 'signed', 'amending'
        ));

ALTER TABLE report_review_events
    DROP CONSTRAINT report_review_events_action_known,
    ADD CONSTRAINT report_review_events_action_known
        CHECK (action IN (
            'submitted', 'review_started', 'approved', 'rejected',
            'reviewer_modified', 'returned'
        ));

ALTER TABLE user_permission_grants
    DROP CONSTRAINT user_permission_grants_permission_known,
    ADD CONSTRAINT user_permission_grants_permission_known
        CHECK (permission IN ('review_report', 'view_abnormal_studies'));

-- 新表使用复合外键保证机构边界，不能仅依赖应用层传 institution_id。
ALTER TABLE studies
    ADD CONSTRAINT studies_institution_id_id_unique UNIQUE (institution_id, id);
ALTER TABLE users
    ADD CONSTRAINT users_institution_id_id_unique UNIQUE (institution_id, id);

CREATE TABLE study_qc (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    institution_id  BIGINT NOT NULL REFERENCES institutions(id),
    study_fk        BIGINT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'qc_pending',
    checked_by      BIGINT,
    checked_at      TIMESTAMPTZ,
    error_type      TEXT,
    comment         TEXT,
    revision        INTEGER NOT NULL DEFAULT 1,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (institution_id, study_fk),
    UNIQUE (institution_id, id),
    CONSTRAINT study_qc_study_same_institution_fk
        FOREIGN KEY (institution_id, study_fk)
        REFERENCES studies(institution_id, id) ON DELETE CASCADE,
    CONSTRAINT study_qc_checker_same_institution_fk
        FOREIGN KEY (institution_id, checked_by)
        REFERENCES users(institution_id, id),
    CONSTRAINT study_qc_status_known CHECK (status IN (
        'qc_pending', 'qc_passed', 'qc_failed',
        'waiting_resend', 'needs_manual_review'
    )),
    CONSTRAINT study_qc_revision_positive CHECK (revision > 0),
    CONSTRAINT study_qc_error_type_length CHECK (char_length(error_type) <= 128),
    CONSTRAINT study_qc_comment_length CHECK (char_length(comment) <= 2048),
    CONSTRAINT study_qc_failure_has_type CHECK (
        status NOT IN ('qc_failed', 'waiting_resend', 'needs_manual_review')
        OR NULLIF(btrim(error_type), '') IS NOT NULL
    ),
    CONSTRAINT study_qc_failure_has_comment CHECK (
        status NOT IN ('qc_failed', 'waiting_resend', 'needs_manual_review')
        OR NULLIF(btrim(comment), '') IS NOT NULL
    ),
    CONSTRAINT study_qc_normal_has_no_error CHECK (
        status IN ('qc_failed', 'waiting_resend', 'needs_manual_review')
        OR error_type IS NULL
    )
);

CREATE TRIGGER study_qc_set_updated_at
    BEFORE UPDATE ON study_qc
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE INDEX study_qc_queue_idx
    ON study_qc (institution_id, status, updated_at DESC);

-- 每次质控状态变化都保留不可变事件，便于并发冲突排查与临床审计。
CREATE TABLE study_qc_events (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    institution_id  BIGINT NOT NULL REFERENCES institutions(id),
    study_qc_fk     UUID NOT NULL,
    actor_fk        BIGINT NOT NULL,
    from_status     TEXT,
    to_status       TEXT NOT NULL,
    new_revision    INTEGER NOT NULL,
    error_type      TEXT,
    comment         TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT study_qc_events_qc_same_institution_fk
        FOREIGN KEY (institution_id, study_qc_fk)
        REFERENCES study_qc(institution_id, id) ON DELETE CASCADE,
    CONSTRAINT study_qc_events_actor_same_institution_fk
        FOREIGN KEY (institution_id, actor_fk)
        REFERENCES users(institution_id, id),
    CONSTRAINT study_qc_event_from_status_known CHECK (
        from_status IS NULL OR from_status IN (
            'qc_pending', 'qc_passed', 'qc_failed',
            'waiting_resend', 'needs_manual_review'
        )
    ),
    CONSTRAINT study_qc_event_to_status_known CHECK (to_status IN (
        'qc_pending', 'qc_passed', 'qc_failed',
        'waiting_resend', 'needs_manual_review'
    )),
    CONSTRAINT study_qc_event_revision_positive CHECK (new_revision > 0),
    CONSTRAINT study_qc_event_error_type_length CHECK (char_length(error_type) <= 128),
    CONSTRAINT study_qc_event_comment_length CHECK (char_length(comment) <= 2048),
    UNIQUE (study_qc_fk, new_revision)
);

CREATE INDEX study_qc_events_qc_idx
    ON study_qc_events (study_qc_fk, created_at, id);
