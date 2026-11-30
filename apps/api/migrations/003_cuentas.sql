-- F2 · Perfil, empresa, segundo factor y cierre de sesiones.

ALTER TABLE users
  ADD COLUMN phone                 text,
  ADD COLUMN job_title             text,
  -- Secreto TOTP cifrado por Shield (nunca en claro). pending = aún sin confirmar con un código.
  ADD COLUMN totp_ciphertext       text,
  ADD COLUMN totp_pending          text,
  ADD COLUMN totp_enabled_at       timestamptz,
  -- Códigos de recuperación de un solo uso, guardados como SHA-256.
  ADD COLUMN recovery_codes        text[] NOT NULL DEFAULT '{}',
  -- Las sesiones emitidas antes de esta fecha dejan de valer ("cerrar sesión en todos los dispositivos").
  ADD COLUMN sessions_valid_after  timestamptz NOT NULL DEFAULT '-infinity';

ALTER TABLE workspaces
  ADD COLUMN legal_name     text,
  ADD COLUMN tax_id         text,
  ADD COLUMN website        text,
  ADD COLUMN contact_email  text,
  ADD COLUMN phone          text,
  ADD COLUMN address        text,
  -- Valor de una hora de trabajo, para calcular el ahorro de las automatizaciones (F4).
  ADD COLUMN hourly_rate    numeric(8,2) NOT NULL DEFAULT 30,
  ADD COLUMN currency       text NOT NULL DEFAULT 'EUR';

-- Sesiones cerradas antes de caducar (cerrar sesión en un dispositivo).
CREATE TABLE revoked_sessions (
  jti  text PRIMARY KEY,
  exp  timestamptz NOT NULL
);
CREATE INDEX revoked_sessions_exp ON revoked_sessions (exp);
