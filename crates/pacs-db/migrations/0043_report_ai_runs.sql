-- 医生主动触发的 LLM 起草记录。
-- 原始 prompt、患者直接标识和 provider 响应不得写入日志；output_payload
-- 受报告同级权限保护，仅保存候选结果和可追溯摘要。
CREATE TABLE IF NOT EXISTS report_ai_runs (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    institution_id      BIGINT NOT NULL REFERENCES institutions(id) ON DELETE RESTRICT,
    report_fk           UUID NOT NULL REFERENCES diagnostic_reports(id) ON DELETE RESTRICT,
    requested_by        BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    template_id         UUID NOT NULL,
    template_version    INTEGER NOT NULL CHECK (template_version > 0),
    idempotency_key     TEXT NOT NULL,
    provider            TEXT NOT NULL,
    model_version       TEXT NOT NULL,
    prompt_version      TEXT NOT NULL,
    input_schema_hash   TEXT NOT NULL,
    input_content_hash  TEXT NOT NULL,
    output_content_hash TEXT,
    output_payload      JSONB,
    status              TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed','cancelled')),
    error_code          TEXT,
    latency_ms          INTEGER,
    applied_by          BIGINT REFERENCES users(id) ON DELETE SET NULL,
    applied_at          TIMESTAMPTZ,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at        TIMESTAMPTZ,
    UNIQUE (institution_id, report_fk, idempotency_key)
);

CREATE INDEX IF NOT EXISTS report_ai_runs_report_idx
    ON report_ai_runs(institution_id, report_fk, created_at DESC);

CREATE INDEX IF NOT EXISTS report_ai_runs_status_idx
    ON report_ai_runs(institution_id, status, created_at DESC);
