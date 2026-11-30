-- F4 · Valor de las automatizaciones, coste de IA por ejecución, clientes e informes.

ALTER TABLE n8n_executions
  ADD COLUMN error_summary  text,            -- "Nodo: motivo" (una línea, sin datos del cliente)
  ADD COLUMN tokens_in      integer,
  ADD COLUMN tokens_out     integer,
  ADD COLUMN ai_model       text,
  ADD COLUMN ai_cost        numeric(12,6),
  ADD COLUMN enriched       boolean NOT NULL DEFAULT false;

ALTER TABLE workspaces
  ADD COLUMN timezone   text NOT NULL DEFAULT 'Europe/Madrid',
  ADD COLUMN ai_prices  jsonb;               -- null = precios orientativos por defecto

-- Cuánto trabajo ahorra cada ejecución correcta de un workflow, y cómo se llama lo que produce.
CREATE TABLE workflow_value (
  instance_id      uuid NOT NULL REFERENCES n8n_instances(id) ON DELETE CASCADE,
  workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  workflow_id      text NOT NULL,
  minutes_per_run  numeric(8,2) NOT NULL DEFAULT 0,
  unit             text,                     -- "leads clasificados", "pedidos avisados"…
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (instance_id, workflow_id)
);

-- Ficha de cada cliente (el resto de tablas lo referencian por nombre).
CREATE TABLE clients (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id       uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name               text NOT NULL,
  contact_name       text,
  contact_email      text,
  monthly_fee        numeric(10,2),          -- cuota de mantenimiento, para comparar con el valor generado
  notes              text,
  portal_token_hash  text UNIQUE,            -- portal del cliente (F6)
  portal_hint        text,
  portal_created_at  timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, name)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['workflow_value','clients'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (workspace_id = NULLIF(current_setting(''app.workspace_id'', true), '''')::uuid) '
      'WITH CHECK (workspace_id = NULLIF(current_setting(''app.workspace_id'', true), '''')::uuid)', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO connect_app', t);
  END LOOP;
END $$;

-- Los clientes que ya existen (por sus n8n, webs o señales) tienen ficha desde el principio.
INSERT INTO clients (workspace_id, name)
SELECT DISTINCT workspace_id, client FROM (
  SELECT workspace_id, client FROM n8n_instances
  UNION SELECT workspace_id, client FROM monitors
  UNION SELECT workspace_id, client FROM signal_sources
) c ON CONFLICT DO NOTHING;

-- Estadísticas diarias por workflow. Sobreviven aunque las ejecuciones antiguas se borren
-- (solo se guardan las últimas 1000 por instancia), así los informes mensuales cuadran.
CREATE TABLE n8n_daily_stats (
  instance_id   uuid NOT NULL REFERENCES n8n_instances(id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  workflow_id   text NOT NULL,
  day           date NOT NULL,
  runs          integer NOT NULL DEFAULT 0,
  ok            integer NOT NULL DEFAULT 0,
  errors        integer NOT NULL DEFAULT 0,
  ms_sum        bigint NOT NULL DEFAULT 0,
  tokens_in     bigint NOT NULL DEFAULT 0,
  tokens_out    bigint NOT NULL DEFAULT 0,
  ai_cost       numeric(14,6) NOT NULL DEFAULT 0,
  PRIMARY KEY (instance_id, workflow_id, day)
);
ALTER TABLE n8n_daily_stats ENABLE ROW LEVEL SECURITY;
ALTER TABLE n8n_daily_stats FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON n8n_daily_stats
  USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON n8n_daily_stats TO connect_app;

-- Lo que ya hay en n8n_executions cuenta desde el primer día.
INSERT INTO n8n_daily_stats (instance_id, workspace_id, workflow_id, day, runs, ok, errors, ms_sum)
SELECT e.instance_id, e.workspace_id, e.workflow_n8n_id, (e.started_at AT TIME ZONE w.timezone)::date,
       count(*), count(*) FILTER (WHERE e.status = 'success'), count(*) FILTER (WHERE e.status IN ('error','crashed')), coalesce(sum(e.ms), 0)
  FROM n8n_executions e JOIN workspaces w ON w.id = e.workspace_id
 WHERE e.status IN ('success','error','crashed','canceled') AND e.started_at IS NOT NULL
 GROUP BY 1,2,3,4;

-- Al conectar un n8n, una web o una fuente de señales, el cliente tiene ficha automáticamente.
CREATE FUNCTION ensure_client() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO clients (workspace_id, name) VALUES (NEW.workspace_id, NEW.client) ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER ensure_client AFTER INSERT ON n8n_instances FOR EACH ROW EXECUTE FUNCTION ensure_client();
CREATE TRIGGER ensure_client AFTER INSERT ON monitors FOR EACH ROW EXECUTE FUNCTION ensure_client();
CREATE TRIGGER ensure_client AFTER INSERT ON signal_sources FOR EACH ROW EXECUTE FUNCTION ensure_client();
