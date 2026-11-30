-- Nodaria Connect IA · esquema inicial (F0)
-- Todas las tablas de datos de cliente llevan workspace_id y Row Level Security forzada.
-- La API trabaja con el rol connect_app (sin privilegios de propietario), así que RLS se aplica siempre.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'connect_app') THEN
    CREATE ROLE connect_app NOLOGIN;
  END IF;
END $$;
GRANT connect_app TO CURRENT_USER;

-- ---------- identidad (globales, sin RLS) ----------
CREATE TABLE workspaces (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  slug        text NOT NULL UNIQUE,
  plan        text NOT NULL DEFAULT 'internal',
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          text NOT NULL UNIQUE CHECK (email = lower(email)),
  name           text NOT NULL,
  password_hash  text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_login_at  timestamptz
);

CREATE TABLE memberships (
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  role          text NOT NULL CHECK (role IN ('owner','admin','editor','operator','viewer')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, workspace_id)
);

-- ---------- datos por workspace (con RLS) ----------
CREATE TABLE secrets (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name          text NOT NULL CHECK (name ~ '^[A-Za-z0-9_.-]{1,80}$'),
  ciphertext    text NOT NULL,
  created_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz,
  UNIQUE (workspace_id, name)
);

CREATE TABLE mcp_servers (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name              text NOT NULL,
  transport         text NOT NULL DEFAULT 'http' CHECK (transport IN ('http','stdio')),
  url               text,
  auth_secret       text,
  status            text NOT NULL DEFAULT 'unknown' CHECK (status IN ('online','offline','unknown')),
  latency_ms        integer,
  server_info       jsonb,
  last_checked_at   timestamptz,
  last_discovered_at timestamptz,
  created_by        uuid REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tools (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  server_id     uuid NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
  name          text NOT NULL,
  description   text,
  input_schema  jsonb NOT NULL DEFAULT '{}'::jsonb,
  annotations   jsonb NOT NULL DEFAULT '{}'::jsonb,
  risk          text NOT NULL DEFAULT 'unknown' CHECK (risk IN ('read','write','destructive','unknown')),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (server_id, name)
);

CREATE TABLE workflows (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name             text NOT NULL,
  description      text NOT NULL DEFAULT '',
  current_version  integer NOT NULL DEFAULT 0,
  created_by       uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE workflow_versions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  workflow_id   uuid NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  version       integer NOT NULL,
  graph         jsonb NOT NULL,
  created_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workflow_id, version)
);

CREATE TABLE runs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  workflow_id   uuid NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  version       integer NOT NULL,
  status        text NOT NULL CHECK (status IN ('running','ok','error','paused')),
  input         text NOT NULL DEFAULT '',
  output        text,
  error         text,
  context       jsonb,
  started_by    uuid REFERENCES users(id),
  started_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz
);
CREATE INDEX runs_workflow_idx ON runs (workflow_id, started_at DESC);

CREATE TABLE run_steps (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  run_id        uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  node_id       text NOT NULL,
  node_type     text NOT NULL,
  status        text NOT NULL CHECK (status IN ('queued','running','ok','error','waiting','skipped')),
  input         jsonb,
  output        jsonb,
  error         text,
  ms            integer,
  started_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz
);
CREATE INDEX run_steps_run_idx ON run_steps (run_id, started_at);

-- ---------- Row Level Security ----------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['secrets','mcp_servers','tools','workflows','workflow_versions','runs','run_steps'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (workspace_id = NULLIF(current_setting(''app.workspace_id'', true), '''')::uuid) '
      'WITH CHECK (workspace_id = NULLIF(current_setting(''app.workspace_id'', true), '''')::uuid)', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO connect_app', t);
  END LOOP;
END $$;

-- connect_app puede leer (no escribir) las tablas de identidad que necesita para comprobar referencias.
GRANT USAGE ON SCHEMA public TO connect_app;
GRANT SELECT ON workspaces, users, memberships TO connect_app;
