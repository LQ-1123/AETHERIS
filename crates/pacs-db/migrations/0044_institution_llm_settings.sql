-- 管理员工作台可配置的机构级 LLM provider。
-- API key 由 pacs-web 使用服务端密钥加密后写入 ciphertext，客户端永远只看到 hint。
ALTER TABLE institutions
    ADD COLUMN llm_enabled BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN llm_provider TEXT NOT NULL DEFAULT 'openai_compatible',
    ADD COLUMN llm_base_url TEXT,
    ADD COLUMN llm_model TEXT,
    ADD COLUMN llm_api_key_ciphertext TEXT,
    ADD COLUMN llm_api_key_hint TEXT,
    ADD COLUMN llm_updated_at TIMESTAMPTZ;

ALTER TABLE institutions
    ADD CONSTRAINT institutions_llm_provider_known
    CHECK (llm_provider IN ('openai_compatible'));
