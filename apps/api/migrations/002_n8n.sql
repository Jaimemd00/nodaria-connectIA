-- Nodaria Connect IA · cambio de enfoque: intermediario de n8n.
-- Se retira el motor de flujos propio (lo hace n8n) y se añaden instancias, workflows y ejecuciones sincronizados.

DROP TABLE IF EXISTS run_steps, runs, workflow_versions, workflows CASCADE;

CREATE TABLE n8n_instances (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name            text NOT NULL,
  client          text NOT NULL,
  base_url        text NOT NULL,
  api_key_secret  text NOT NULL,
  status          text NOT NULL DEFAULT 'unknown' CHECK (status IN ('online','offline','unauthorized','unknown')),
  latency_ms      integer,
  last_error      text,
  last_sync_at    timestamptz,
  workflows_synced_at timestamptz,
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, base_url)
);

-- Copia de solo lectura de cada workflow: estructura para dibujarlo, sin parámetros sensibles.
CREATE TABLE n8n_workflows (
  instance_id     uuid NOT NULL REFERENCES n8n_instances(id) ON DELETE CASCADE,
  workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  n8n_id          text NOT NULL,
  name            text NOT NULL,
  active          boolean NOT NULL DEFAULT false,
  archived        boolean NOT NULL DEFAULT false,
  tags            text[] NOT NULL DEFAULT '{}',
  triggers        text[] NOT NULL DEFAULT '{}',
  graph           jsonb NOT NULL,
  agents          jsonb NOT NULL DEFAULT '[]'::jsonb,
  mcp             jsonb NOT NULL DEFAULT '{}'::jsonb,
  n8n_updated_at  timestamptz,
  synced_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (instance_id, n8n_id)
);

-- Resumen de ejecuciones: estado y tiempos. El contenido de los datos se queda en n8n.
CREATE TABLE n8n_executions (
  instance_id     uuid NOT NULL REFERENCES n8n_instances(id) ON DELETE CASCADE,
  workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  n8n_id          text NOT NULL,
  workflow_n8n_id text NOT NULL,
  status          text NOT NULL,
  mode            text,
  started_at      timestamptz,
  stopped_at      timestamptz,
  ms              integer,
  retry_of        text,
  synced_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (instance_id, n8n_id)
);
CREATE INDEX n8n_executions_recent ON n8n_executions (workspace_id, started_at DESC);
CREATE INDEX n8n_executions_wf ON n8n_executions (instance_id, workflow_n8n_id, started_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['n8n_instances','n8n_workflows','n8n_executions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (workspace_id = NULLIF(current_setting(''app.workspace_id'', true), '''')::uuid) '
      'WITH CHECK (workspace_id = NULLIF(current_setting(''app.workspace_id'', true), '''')::uuid)', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO connect_app', t);
  END LOOP;
END $$;
