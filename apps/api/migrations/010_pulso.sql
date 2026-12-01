-- Pulso (G1–G7): la nota mensual de cada negocio, servidores VPS, escáner gratuito y sello.
-- Agente Connect (G8): el agente de IA dentro de la tienda del cliente.

-- ---------- webs analizadas por Pulso ----------
CREATE TABLE sites (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  client              text NOT NULL,
  name                text NOT NULL,
  url                 text NOT NULL,
  -- El cliente autorizó por contrato las comprobaciones de seguridad (ficheros expuestos, rastreo completo).
  authorized          boolean NOT NULL DEFAULT false,
  authorized_at       timestamptz,
  authorized_by       text,
  is_shop             boolean NOT NULL DEFAULT false,
  brand_names         text[] NOT NULL DEFAULT '{}',
  competitors         text[] NOT NULL DEFAULT '{}',
  city                text,
  verifactu_ready     boolean,                 -- lo marca Nodaria tras revisar su facturación
  seal_enabled        boolean NOT NULL DEFAULT false,
  seal_token          text UNIQUE,
  scan_interval_days  integer NOT NULL DEFAULT 7,
  fix_prices          jsonb,                   -- precios propios de arreglo (si no, los orientativos)
  score               integer,
  pillars             jsonb,
  last_scan_at        timestamptz,
  next_scan_at        timestamptz NOT NULL DEFAULT now(),
  domain_expires_at   timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, url)
);

CREATE TABLE pulso_scans (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  site_id      uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  status       text NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','failed')),
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  score        integer,
  pillars      jsonb,
  counts       jsonb,                          -- {"critica":1,"alta":2,…}
  unchecked    jsonb NOT NULL DEFAULT '[]',    -- lo que no se pudo comprobar, y por qué
  metrics      jsonb NOT NULL DEFAULT '{}',    -- tiempos, pesos, páginas rastreadas…
  pages        integer NOT NULL DEFAULT 0,
  error        text
);
CREATE INDEX pulso_scans_site ON pulso_scans (site_id, started_at DESC);

CREATE TABLE pulso_findings (
  id           bigserial PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  scan_id      uuid NOT NULL REFERENCES pulso_scans(id) ON DELETE CASCADE,
  site_id      uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  pillar       text NOT NULL,
  key          text NOT NULL,
  severity     text NOT NULL CHECK (severity IN ('critica','alta','media','leve','ok')),
  title        text NOT NULL,
  risk         text NOT NULL,
  fix          text NOT NULL,
  evidence     text,
  impact       smallint,
  effort       smallint
);
CREATE INDEX pulso_findings_scan ON pulso_findings (scan_id);

-- Visibilidad en IA: preguntas locales y lo que respondió cada asistente.
CREATE TABLE pulso_ai_questions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  site_id      uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  question     text NOT NULL,
  enabled      boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE pulso_ai_runs (
  id           bigserial PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  site_id      uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  question_id  uuid NOT NULL REFERENCES pulso_ai_questions(id) ON DELETE CASCADE,
  provider     text NOT NULL,
  model        text,
  mentioned    boolean NOT NULL,
  position     integer,
  competitors  jsonb NOT NULL DEFAULT '{}',    -- {"Competidor": true}
  excerpt      text,                           -- primeras líneas de la respuesta (texto público del asistente)
  cost         numeric(10,6),
  error        text,
  at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pulso_ai_runs_site ON pulso_ai_runs (site_id, at DESC);

-- «¿Lo arregla Nodaria?»
CREATE TABLE pulso_fix_requests (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  site_id      uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  finding_key  text NOT NULL,
  title        text NOT NULL,
  price        numeric(10,2),
  via          text NOT NULL DEFAULT 'panel' CHECK (via IN ('panel','portal')),
  status       text NOT NULL DEFAULT 'new' CHECK (status IN ('new','accepted','done','rejected')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX pulso_fix_open ON pulso_fix_requests (site_id, finding_key) WHERE status IN ('new','accepted');

-- Contactos que llegan por el escáner gratuito de nodariatech.es.
CREATE TABLE scanner_leads (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  url          text NOT NULL,
  email        text,
  consent      boolean NOT NULL DEFAULT false,
  score        integer,
  pillars      jsonb,
  top          jsonb NOT NULL DEFAULT '[]',
  ip_hash      text NOT NULL,
  status       text NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','client','discarded')),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX scanner_leads_ip ON scanner_leads (ip_hash, created_at DESC);

-- ---------- servidores VPS (disco, memoria, carga) ----------
CREATE TABLE hosts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  client         text NOT NULL,
  name           text NOT NULL,
  token_hash     text NOT NULL UNIQUE,
  token_hint     text NOT NULL,
  hostname       text,
  os             text,
  cpus           integer,
  disk_pct       numeric(5,2),
  disk_free_gb   numeric(10,2),
  mem_pct        numeric(5,2),
  load1          numeric(8,2),
  uptime_s       bigint,
  last_report_at timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE host_reports (
  host_id      uuid NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  at           timestamptz NOT NULL DEFAULT now(),
  disk_pct     numeric(5,2),
  mem_pct      numeric(5,2),
  load1        numeric(8,2)
);
CREATE INDEX host_reports_host ON host_reports (host_id, at DESC);

-- ---------- Agente Connect ----------
CREATE TABLE shop_agents (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  client            text NOT NULL,
  name              text NOT NULL,
  public_key        text NOT NULL UNIQUE,      -- va en el código de la web: no da acceso a nada privado
  allowed_origins   text[] NOT NULL DEFAULT '{}',
  greeting          text NOT NULL,
  knowledge         text NOT NULL DEFAULT '',  -- horario, envíos, devoluciones, dirección…
  handoff_text      text NOT NULL DEFAULT '',
  provider          text NOT NULL DEFAULT 'basic' CHECK (provider IN ('basic','anthropic','openai')),
  model             text,
  secret_name       text,                      -- clave del proveedor de IA, cifrada en Shield
  catalog_url       text,
  order_webhook_url text,                      -- n8n del cliente que responde al estado de un pedido
  color             text NOT NULL DEFAULT '#2c47e8',
  enabled           boolean NOT NULL DEFAULT true,
  retention_days    integer NOT NULL DEFAULT 30 CHECK (retention_days BETWEEN 1 AND 365),
  monthly_cap_eur   numeric(8,2) NOT NULL DEFAULT 30,
  catalog_synced_at timestamptz,
  catalog_count     integer NOT NULL DEFAULT 0,
  catalog_error     text,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE shop_agent_products (
  agent_id     uuid NOT NULL REFERENCES shop_agents(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  sku          text NOT NULL,
  name         text NOT NULL,
  price        numeric(10,2),
  currency     text NOT NULL DEFAULT 'EUR',
  url          text,
  image        text,
  sizes        text[] NOT NULL DEFAULT '{}',
  available    boolean NOT NULL DEFAULT true,
  stock        integer,
  description  text,
  search       text NOT NULL,                  -- nombre + descripción sin acentos, para buscar
  PRIMARY KEY (agent_id, sku)
);
CREATE TABLE shop_agent_conversations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  agent_id     uuid NOT NULL REFERENCES shop_agents(id) ON DELETE CASCADE,
  token_hash   text NOT NULL,                  -- solo el navegador que la empezó puede continuarla
  visitor_hash text NOT NULL,
  page         text,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','handoff')),
  messages     integer NOT NULL DEFAULT 0,
  products_shown integer NOT NULL DEFAULT 0,
  tokens_in    integer NOT NULL DEFAULT 0,
  tokens_out   integer NOT NULL DEFAULT 0,
  ai_cost      numeric(12,6) NOT NULL DEFAULT 0,
  started_at   timestamptz NOT NULL DEFAULT now(),
  last_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX shop_conv_agent ON shop_agent_conversations (agent_id, last_at DESC);
CREATE TABLE shop_agent_messages (
  id              bigserial PRIMARY KEY,
  workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES shop_agent_conversations(id) ON DELETE CASCADE,
  role            text NOT NULL CHECK (role IN ('visitor','agent','system','owner')),
  content         text NOT NULL,
  at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX shop_msgs_conv ON shop_agent_messages (conversation_id, id);

-- Las aprobaciones también sirven para lo que pide el agente de la tienda (descuentos, devoluciones…).
ALTER TABLE approvals ALTER COLUMN instance_id DROP NOT NULL;
ALTER TABLE approvals ADD COLUMN conversation_id uuid REFERENCES shop_agent_conversations(id) ON DELETE CASCADE;
ALTER TABLE approvals ADD COLUMN client text;
ALTER TABLE approvals DROP CONSTRAINT IF EXISTS approvals_via_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_via_check CHECK (via IN ('panel','mcp','agent'));
UPDATE approvals a SET client = i.client FROM n8n_instances i WHERE i.id = a.instance_id;

-- Agente de guardia: diagnóstico automático de cada incidencia.
ALTER TABLE incidents ADD COLUMN diagnosis jsonb;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sites','pulso_scans','pulso_findings','pulso_ai_questions','pulso_ai_runs','pulso_fix_requests',
                           'scanner_leads','hosts','host_reports','shop_agents','shop_agent_products',
                           'shop_agent_conversations','shop_agent_messages'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (workspace_id = NULLIF(current_setting(''app.workspace_id'', true), '''')::uuid) '
      'WITH CHECK (workspace_id = NULLIF(current_setting(''app.workspace_id'', true), '''')::uuid)', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO connect_app', t);
  END LOOP;
END $$;
GRANT USAGE, SELECT ON SEQUENCE pulso_findings_id_seq, pulso_ai_runs_id_seq, shop_agent_messages_id_seq TO connect_app;

-- Las fichas de cliente se crean solas también desde Pulso, servidores y agentes.
CREATE TRIGGER sites_ensure_client AFTER INSERT ON sites FOR EACH ROW EXECUTE FUNCTION ensure_client();
CREATE TRIGGER hosts_ensure_client AFTER INSERT ON hosts FOR EACH ROW EXECUTE FUNCTION ensure_client();
CREATE TRIGGER shop_agents_ensure_client AFTER INSERT ON shop_agents FOR EACH ROW EXECUTE FUNCTION ensure_client();
