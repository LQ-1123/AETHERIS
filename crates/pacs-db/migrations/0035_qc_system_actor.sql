-- v0.5 Phase 1：影像入库触发的 QC 系统事件。
--
-- 入库通常没有登录用户，不能把自动动作伪装成管理员或技师。系统 actor
-- 与 users 分离，但仍按机构隔离并进入同一条不可变 QC 事件链。

CREATE TABLE workflow_system_actors (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    institution_id  BIGINT NOT NULL REFERENCES institutions(id),
    actor_key       TEXT NOT NULL,
    display_name    TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (institution_id, actor_key),
    UNIQUE (institution_id, id),
    CONSTRAINT workflow_system_actor_key_not_blank CHECK (length(btrim(actor_key)) > 0),
    CONSTRAINT workflow_system_actor_name_not_blank CHECK (length(btrim(display_name)) > 0)
);

ALTER TABLE study_qc_events
    ALTER COLUMN actor_fk DROP NOT NULL,
    ADD COLUMN actor_kind TEXT NOT NULL DEFAULT 'user',
    ADD COLUMN system_actor_fk BIGINT,
    ADD CONSTRAINT study_qc_events_actor_kind_known
        CHECK (actor_kind IN ('user', 'system')),
    ADD CONSTRAINT study_qc_events_actor_shape
        CHECK (
            (actor_kind = 'user' AND actor_fk IS NOT NULL AND system_actor_fk IS NULL)
            OR
            (actor_kind = 'system' AND actor_fk IS NULL AND system_actor_fk IS NOT NULL)
        ),
    ADD CONSTRAINT study_qc_events_system_actor_same_institution_fk
        FOREIGN KEY (institution_id, system_actor_fk)
        REFERENCES workflow_system_actors(institution_id, id);

CREATE INDEX workflow_system_actors_institution_idx
    ON workflow_system_actors (institution_id, actor_key);
