-- Cobro de los mantenimientos: lo que cada cliente paga a la empresa del espacio (Nodaria), a través de Stripe.
-- Aquí nunca se guardan tarjetas ni IBAN: solo identificadores de Stripe y las últimas cifras para reconocer el método.
CREATE TABLE maintenance_plans (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id           uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  client_id              uuid NOT NULL REFERENCES clients(id),
  name                   text NOT NULL,
  amount_cents           integer NOT NULL CHECK (amount_cents >= 100),   -- lo que se cobra cada mes, IVA incluido
  currency               text NOT NULL DEFAULT 'EUR',
  starts_on              date,                                          -- primer cobro (tras los meses gratis); vacío = al activar
  return_url             text NOT NULL,                                 -- página del panel de la tienda a la que vuelve Stripe
  -- Clave de la tienda: solo sirve para ver y pagar SU mantenimiento (se guarda solo la huella).
  token_hash             text UNIQUE,
  token_hint             text,
  -- Estado, siempre copiado de Stripe.
  status                 text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','trial','active','past_due','paused','canceled')),
  livemode               boolean,
  stripe_customer_id     text,
  stripe_subscription_id text UNIQUE,
  stripe_session_id      text,
  next_charge_at         timestamptz,
  ends_at                timestamptz,                                   -- baja programada
  payment_method         text,                                          -- «Visa ···· 4242», «IBAN ···· 3000»
  dispute_id             text,                                          -- último recibo devuelto
  dispute_open           boolean NOT NULL DEFAULT false,
  synced_at              timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, client_id)
);
CREATE INDEX maintenance_plans_customer ON maintenance_plans (stripe_customer_id);

CREATE TABLE maintenance_payments (
  stripe_invoice_id  text PRIMARY KEY,
  workspace_id       uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  plan_id            uuid NOT NULL REFERENCES maintenance_plans(id) ON DELETE CASCADE,
  livemode           boolean NOT NULL,
  amount_cents       integer NOT NULL,
  currency           text NOT NULL,
  status             text NOT NULL CHECK (status IN ('pending','paid','failed','void')),
  at                 timestamptz NOT NULL
);
CREATE INDEX maintenance_payments_plan ON maintenance_payments (plan_id, at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['maintenance_plans','maintenance_payments'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (workspace_id = NULLIF(current_setting(''app.workspace_id'', true), '''')::uuid) '
      'WITH CHECK (workspace_id = NULLIF(current_setting(''app.workspace_id'', true), '''')::uuid)', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO connect_app', t);
  END LOOP;
END $$;
