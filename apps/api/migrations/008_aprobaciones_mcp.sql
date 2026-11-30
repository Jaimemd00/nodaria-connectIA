-- F5 · Aprobaciones humanas (también desde el móvil) y tokens de acceso para agentes (Connect IA como servidor MCP).

CREATE TABLE approvals (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  action           text NOT NULL,             -- workflow.activate | workflow.deactivate | execution.retry | execution.stop
  instance_id      uuid NOT NULL REFERENCES n8n_instances(id) ON DELETE CASCADE,
  target           text NOT NULL,             -- id del workflow o de la ejecución en n8n
  summary          text NOT NULL,             -- qué se pide, en una frase
  reason           text,                      -- por qué (lo escribe quien lo pide)
  requested_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  requester_label  text NOT NULL,             -- "operador@…" o "Agente «Claude» de jaime@…"
  via              text NOT NULL DEFAULT 'panel' CHECK (via IN ('panel','mcp')),
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','denied','expired','failed')),
  decided_by       text,
  decided_at       timestamptz,
  result           text,
  decide_hash      text,                      -- enlace firmado de un solo uso para decidir desde la notificación
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL DEFAULT now() + interval '1 hour'
);
CREATE INDEX approvals_pending ON approvals (workspace_id, created_at DESC) WHERE status = 'pending';

-- Tokens de acceso personales (Claude Desktop, Claude Code u otro cliente MCP). Solo se guarda su hash.
CREATE TABLE api_tokens (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          text NOT NULL,
  token_hash    text NOT NULL UNIQUE,
  hint          text NOT NULL,
  can_act       boolean NOT NULL DEFAULT false,  -- además de leer, puede PEDIR acciones (siempre con aprobación)
  last_used_at  timestamptz,
  expires_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE approvals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON approvals
  USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON approvals TO connect_app;
