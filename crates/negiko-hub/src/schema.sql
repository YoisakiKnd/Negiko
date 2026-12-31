CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY NOT NULL,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('admin','member')),
    daily_token_quota INTEGER CHECK(daily_token_quota >= 0),
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS providers (
    id TEXT PRIMARY KEY NOT NULL,
    scope TEXT NOT NULL,
    owner_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    protocol TEXT NOT NULL,
    base_url TEXT NOT NULL,
    encrypted_api_key BLOB NOT NULL,
    extra_headers_json BLOB NOT NULL, -- encrypted JSON, never plaintext
    auth_style TEXT NOT NULL,
    models_json TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    CHECK ((scope='personal' AND owner_user_id IS NOT NULL) OR
           (scope='shared' AND owner_user_id IS NULL))
);
-- Keep existing provider databases readable without destructive migrations.
CREATE TABLE IF NOT EXISTS provider_options (
    provider_id TEXT PRIMARY KEY NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    disabled INTEGER NOT NULL,
    pinned INTEGER NOT NULL,
    timeout_secs INTEGER CHECK (timeout_secs BETWEEN 1 AND 600),
    public_routes TEXT NOT NULL,
    encrypted_routes BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS paired_nodes (
    node_id TEXT PRIMARY KEY NOT NULL,
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL,
    device_token_hash TEXT UNIQUE NOT NULL,
    os_info TEXT,
    last_seen_at INTEGER
);
CREATE INDEX IF NOT EXISTS nodes_by_owner ON paired_nodes(owner_user_id);
CREATE TABLE IF NOT EXISTS studio_sessions (
    id TEXT NOT NULL,
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    summary_json TEXT NOT NULL,
    turns_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(owner_user_id, id)
);
CREATE INDEX IF NOT EXISTS studio_by_owner ON studio_sessions(owner_user_id,updated_at);
CREATE TABLE IF NOT EXISTS threads (
    id TEXT PRIMARY KEY NOT NULL,
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    active_provider_id TEXT,
    active_model TEXT,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS threads_by_owner ON threads(owner_user_id,updated_at);
CREATE TABLE IF NOT EXISTS messages (
    id TEXT NOT NULL,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    blocks_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    model_tag TEXT,
    position INTEGER NOT NULL,
    PRIMARY KEY(thread_id,id),
    UNIQUE(thread_id,position)
);
CREATE TABLE IF NOT EXISTS daily_usage (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day_utc TEXT NOT NULL,
    tokens_used INTEGER NOT NULL DEFAULT 0,
    requests_used INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(user_id,day_utc)
);

CREATE TABLE IF NOT EXISTS bots (
    id TEXT PRIMARY KEY NOT NULL,
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    data_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bots_owner ON bots(owner_user_id,updated_at);
