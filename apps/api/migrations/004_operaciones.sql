-- F3 · Monitores de webs/APIs, señales de cualquier plataforma, avisos e incidencias, push.

CREATE TABLE monitors (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  client           text NOT NULL,
  name             text NOT NULL,
  url              text NOT NULL,
  keyword          text,
  expect_status    integer NOT NULL DEFAULT 0,          -- 0 = cualquier 2xx/3xx
  interval_s       integer NOT NULL DEFAULT 60 CHECK (interval_s >= 30),
  paused           boolean NOT NULL DEFAULT false,
  status           text NOT NULL DEFAULT 'unknown' CHECK (status IN ('up','down','degraded','unknown')),
  latency_ms       integer,
  last_error       text,
  last_checked_at  timestamptz,
  last_change_at   timestamptz,
  cert_expires_at  timestamptz,
  cert_issuer      text,
  cert_checked_at  timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE monitor_checks (
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  monitor_id    uuid NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  at            timestamptz NOT NULL DEFAULT now(),
  ok            boolean NOT NULL,
  ms            integer,
  status_code   integer
);
CREATE INDEX monitor_checks_idx ON monitor_checks (monitor_id, at DESC);

-- Fuentes de señales: cada una tiene una URL con token propio (solo se guarda su hash).
CREATE TABLE signal_sources (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  client         text NOT NULL,
  name           text NOT NULL,
  token_hash     text NOT NULL UNIQUE,
  token_hint     text NOT NULL,
  last_event_at  timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE signal_events (
  id            bigserial PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  source_id     uuid NOT NULL REFERENCES signal_sources(id) ON DELETE CASCADE,
  event         text NOT NULL CHECK (event ~ '^[a-z0-9_.-]{1,60}$'),
  value         numeric,
  label         text CHECK (length(label) <= 80),
  at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX signal_events_idx ON signal_events (source_id, event, at DESC);

CREATE TABLE alert_channels (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('push','telegram','webhook')),
  name          text NOT NULL,
  config        jsonb NOT NULL DEFAULT '{}'::jsonb,   -- nada secreto: chat_id, url…
  secret_name   text,                                 -- token del bot o clave de firma, en Secretos
  enabled       boolean NOT NULL DEFAULT true,
  last_error    text,
  last_sent_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE alert_rules (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name          text NOT NULL,
  kind          text NOT NULL,
  scope         jsonb NOT NULL DEFAULT '{}'::jsonb,
  severity      text NOT NULL DEFAULT 'warning' CHECK (severity IN ('info','warning','critical')),
  channels      uuid[] NOT NULL DEFAULT '{}',
  enabled       boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE incidents (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  rule_id          uuid REFERENCES alert_rules(id) ON DELETE SET NULL,
  key              text NOT NULL,                     -- regla + sujeto (para no duplicar)
  subject          text NOT NULL,                     -- qué ha fallado: instancia, workflow, monitor…
  kind             text NOT NULL,
  title            text NOT NULL,
  detail           text,
  client           text,
  link             text,
  severity         text NOT NULL DEFAULT 'warning',
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','resolved')),
  occurrences      integer NOT NULL DEFAULT 1,
  opened_at        timestamptz NOT NULL DEFAULT now(),
  last_seen_at     timestamptz NOT NULL DEFAULT now(),
  acknowledged_by  text,
  acknowledged_at  timestamptz,
  resolved_at      timestamptz
);
CREATE UNIQUE INDEX incidents_open_key ON incidents (workspace_id, key) WHERE status <> 'resolved';
CREATE INDEX incidents_recent ON incidents (workspace_id, opened_at DESC);
CREATE INDEX incidents_subject ON incidents (workspace_id, subject) WHERE status <> 'resolved';

CREATE TABLE push_subscriptions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint      text NOT NULL UNIQUE,
  p256dh        text NOT NULL,
  auth          text NOT NULL,
  device        text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Ajustes globales del servidor (claves VAPID de las notificaciones push).
CREATE TABLE app_settings (
  key    text PRIMARY KEY,
  value  text NOT NULL
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['monitors','monitor_checks','signal_sources','signal_events','alert_channels','alert_rules','incidents','push_subscriptions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (workspace_id = NULLIF(current_setting(''app.workspace_id'', true), '''')::uuid) '
      'WITH CHECK (workspace_id = NULLIF(current_setting(''app.workspace_id'', true), '''')::uuid)', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO connect_app', t);
  END LOOP;
END $$;
GRANT USAGE ON SEQUENCE signal_events_id_seq TO connect_app;
