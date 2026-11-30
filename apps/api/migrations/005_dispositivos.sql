-- Dispositivos de confianza: «mantener la sesión iniciada» (sobre todo en el móvil / app instalada).
-- El token del dispositivo se guarda como SHA-256 y cambia cada vez que se usa.
CREATE TABLE device_sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  token_hash    text NOT NULL UNIQUE,
  name          text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL
);
CREATE INDEX device_sessions_user ON device_sessions (user_id);
