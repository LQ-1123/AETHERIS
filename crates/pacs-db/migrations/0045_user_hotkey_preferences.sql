CREATE TABLE user_hotkey_preferences (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_fk BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    platform TEXT NOT NULL CHECK (platform IN ('windows', 'macos')),
    schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version > 0),
    overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_fk, platform)
);
CREATE INDEX user_hotkey_preferences_user_idx ON user_hotkey_preferences(user_fk);
