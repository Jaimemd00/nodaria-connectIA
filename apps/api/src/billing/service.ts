/**
 * Cobro de mantenimientos. Stripe es la fuente de la verdad: cada aviso solo dice «mira esto otra vez»
 * y aquí se vuelve a leer, así da igual que los avisos lleguen repetidos o desordenados.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { Config } from '../config.js';
import { withWorkspace, type Db } from '../db.js';
import type { PushService } from '../ops/push.js';
import { useSecret } from '../ops/secret-use.js';
import type { ShieldClient } from '../shield.js';
import { invoiceSubscription, isLive, keyMode, readSubscription, StripeApi, StripeError, trialEnd, verifySignature, type PlanStatus, type StripeObject } from './stripe.js';

export const KEY_SECRET = 'STRIPE_SECRET_KEY';
export const WEBHOOK_SECRET = 'STRIPE_WEBHOOK_SECRET';

export interface Plan {
  id: string;
  workspace_id: string;
  client: string;
  contact_email: string | null;
  name: string;
  amount_cents: number;
  currency: string;
  starts_on: string | null;
  return_url: string;
  token_hint: string | null;
  status: PlanStatus;
  livemode: boolean | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  stripe_session_id: string | null;
  next_charge_at: Date | null;
  ends_at: Date | null;
  payment_method: string | null;
  dispute_id: string | null;
  dispute_open: boolean;
}

export const PLAN_SQL = `SELECT p.id, p.workspace_id, c.name AS client, c.contact_email, p.name, p.amount_cents, p.currency, p.starts_on::text AS starts_on, p.return_url,
  p.token_hint, p.status, p.livemode, p.stripe_customer_id, p.stripe_subscription_id, p.stripe_session_id, p.next_charge_at, p.ends_at, p.payment_method,
  p.dispute_id, p.dispute_open
  FROM maintenance_plans p JOIN clients c ON c.id = p.client_id`;

export const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const euros = (cents: number, currency: string) => (cents / 100).toLocaleString('es-ES', { style: 'currency', currency });

export class BillingService {
  private modes = new Map<string, { live: boolean | null; at: number }>();
  private queue = new Map<string, Promise<unknown>>();

  constructor(
    private db: Db,
    private shield: ShieldClient,
    private push: PushService,
    private config: Config,
    private log: FastifyBaseLogger,
  ) {}

  webhookUrl = (ws: string) => `${this.config.PUBLIC_URL.replace(/\/$/, '')}/v1/billing/webhook/${ws}`;

  /** Una operación cada vez por plan: dos clics seguidos no abren dos suscripciones. */
  private serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.queue.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
    const tail = run.catch(() => {});
    this.queue.set(key, tail);
    void tail.then(() => {
      if (this.queue.get(key) === tail) this.queue.delete(key);
    });
    return run;
  }

  private async hasSecret(ws: string, name: string) {
    return Boolean((await withWorkspace(this.db, ws, (tx) => tx.query('SELECT 1 FROM secrets WHERE name = $1', [name]))).rowCount);
  }

  private async stripe(ws: string) {
    if (!(await this.hasSecret(ws, KEY_SECRET))) throw fail(409, `Falta la clave de Stripe: guárdala en Secretos como ${KEY_SECRET}`);
    const key = await useSecret(this.db, this.shield, ws, KEY_SECRET, 'billing.stripe', {});
    const live = keyMode(key);
    if (live === null) throw fail(409, `${KEY_SECRET} no es una clave secreta de Stripe (empieza por sk_test_, sk_live_, rk_test_ o rk_live_)`);
    this.modes.set(ws, { live, at: Date.now() });
    return { api: new StripeApi(key, this.config.STRIPE_BASE_URL), live };
  }

  /** Modo de la clave guardada: true = real, false = pruebas, null = sin configurar. */
  async mode(ws: string): Promise<boolean | null> {
    const hit = this.modes.get(ws);
    if (hit && Date.now() - hit.at < 30_000) return hit.live;
    try {
      return (await this.stripe(ws)).live;
    } catch (err) {
      if ((err as { statusCode?: number }).statusCode !== 409) throw err;
      this.modes.set(ws, { live: null, at: Date.now() });
      return null;
    }
  }

  async settings(ws: string) {
    this.modes.delete(ws); // el panel siempre enseña el modo de la clave que hay ahora mismo
    const [key, webhook] = await Promise.all([this.hasSecret(ws, KEY_SECRET), this.hasSecret(ws, WEBHOOK_SECRET)]);
    return { key, webhook, live: key ? await this.mode(ws) : null, webhook_url: this.webhookUrl(ws) };
  }

  async test(ws: string) {
    const { api, live } = await this.stripe(ws);
    await api.call('GET', '/subscriptions', { limit: 1 });
    return { ok: true, live };
  }

  async plan(ws: string, id: string): Promise<Plan | null> {
    return (await withWorkspace(this.db, ws, (tx) => tx.query<Plan>(`${PLAN_SQL} WHERE p.id = $1`, [id]))).rows[0] ?? null;
  }

  /** Un plan activado con la clave de pruebas vuelve a estar «sin activar» al pasar a cobrar de verdad. */
  effective(p: Plan, live: boolean | null): Plan {
    if (live === null || p.livemode === null || p.livemode === live) return p;
    return { ...p, status: 'pending', next_charge_at: null, ends_at: null, payment_method: null, stripe_customer_id: null, stripe_subscription_id: null, stripe_session_id: null, dispute_open: false };
  }

  /** Página de pago de Stripe. Si ya había una abierta para esta tienda, se reutiliza. */
  activate(ws: string, id: string): Promise<{ url: string } | { already: true }> {
    return this.serial(id, async () => {
      const { api, live } = await this.stripe(ws);
      const raw = await this.plan(ws, id);
      if (!raw) throw fail(404, 'No existe ese plan');
      const p = this.effective(raw, live);
      if (p.stripe_subscription_id && isLive(p.status)) return { already: true as const };

      if (p.stripe_session_id) {
        const s = await api.call('GET', `/checkout/sessions/${encodeURIComponent(p.stripe_session_id)}`);
        if (s.status === 'complete' && s.subscription) {
          // Pagó, pero el aviso de Stripe aún no ha llegado.
          const st = await this.syncSubscription(ws, api, typeof s.subscription === 'string' ? s.subscription : s.subscription.id);
          if (st && isLive(st)) return { already: true as const };
        } else if (s.status === 'open' && s.url) {
          if (s.metadata?.amount === String(p.amount_cents) && s.metadata?.starts_on === (p.starts_on ?? '') && s.metadata?.return_url === p.return_url.slice(0, 500)) return { url: String(s.url) };
          await api.call('POST', `/checkout/sessions/${encodeURIComponent(p.stripe_session_id)}/expire`);
        }
      }

      const back = (r: string) => {
        const u = new URL(p.return_url);
        u.searchParams.set('mantenimiento', r);
        return u.toString();
      };
      const session = await api.call('POST', '/checkout/sessions', {
        mode: 'subscription',
        locale: 'es',
        client_reference_id: p.id,
        ...(p.stripe_customer_id ? { customer: p.stripe_customer_id } : p.contact_email ? { customer_email: p.contact_email } : {}),
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: p.currency.toLowerCase(),
              unit_amount: p.amount_cents,
              recurring: { interval: 'month' },
              product_data: { name: `${p.name} · ${p.client}` },
            },
          },
        ],
        subscription_data: { metadata: { connect_plan_id: p.id }, trial_end: trialEnd(p.starts_on) },
        metadata: { connect_plan_id: p.id, amount: p.amount_cents, starts_on: p.starts_on ?? '', return_url: p.return_url.slice(0, 500) },
        success_url: back('activado'),
        cancel_url: back('cancelado'),
      });
      await withWorkspace(this.db, ws, (tx) =>
        tx.query(
          // Si cambia el modo (pruebas → real), se olvida todo lo de la suscripción anterior.
          `UPDATE maintenance_plans SET stripe_session_id = $2, livemode = $3, status = CASE WHEN livemode IS DISTINCT FROM $3 THEN 'pending' ELSE status END,
                  stripe_customer_id = $4, stripe_subscription_id = $5, dispute_open = CASE WHEN livemode IS DISTINCT FROM $3 THEN false ELSE dispute_open END,
                  payment_method = $6, next_charge_at = $7, ends_at = $8 WHERE id = $1`,
          [id, session.id, live, p.stripe_customer_id, p.stripe_subscription_id, p.payment_method, p.next_charge_at, p.ends_at],
        ),
      );
      return { url: String(session.url) };
    });
  }

  /** Portal de Stripe: cambiar tarjeta o cuenta, y ver recibos. */
  async portal(ws: string, id: string): Promise<{ url: string }> {
    const { api, live } = await this.stripe(ws);
    const raw = await this.plan(ws, id);
    const p = raw && this.effective(raw, live);
    if (!p?.stripe_customer_id) throw fail(409, 'El mantenimiento aún no está activado');
    const s = await api.call('POST', '/billing_portal/sessions', { customer: p.stripe_customer_id, return_url: p.return_url, locale: 'es' });
    return { url: String(s.url) };
  }

  /** Vuelve a leer la suscripción (botón «Actualizar» del panel). */
  async refresh(ws: string, id: string) {
    const { api, live } = await this.stripe(ws);
    const raw = await this.plan(ws, id);
    const p = raw && this.effective(raw, live);
    if (!p) throw fail(404, 'No existe ese plan');
    if (p.stripe_subscription_id) await this.syncSubscription(ws, api, p.stripe_subscription_id);
    else if (p.stripe_session_id) {
      const s = await api.call('GET', `/checkout/sessions/${encodeURIComponent(p.stripe_session_id)}`);
      if (s.subscription) await this.syncSubscription(ws, api, String(s.subscription));
    }
    return { ok: true };
  }

  // ---------- avisos de Stripe ----------
  async verify(ws: string, raw: Buffer, header: string | undefined): Promise<boolean> {
    if (!(await this.hasSecret(ws, WEBHOOK_SECRET))) return false;
    const secret = await useSecret(this.db, this.shield, ws, WEBHOOK_SECRET, 'billing.webhook', {});
    return verifySignature(raw, header, secret);
  }

  async handle(ws: string, event: StripeObject): Promise<void> {
    const type = String(event.type);
    const obj = (event.data?.object ?? {}) as StripeObject;
    if (!/^(checkout\.session\.completed|customer\.subscription\.|invoice\.(paid|payment_failed|voided|marked_uncollectible)|charge\.dispute\.created)/.test(type)) return;
    const { api, live } = await this.stripe(ws);
    if ((event.livemode === true) !== live) return; // aviso del otro modo (pruebas/real)

    if (type === 'checkout.session.completed') {
      const sub = typeof obj.subscription === 'string' ? obj.subscription : obj.subscription?.id;
      if (sub) await this.syncSubscription(ws, api, sub);
    } else if (type.startsWith('customer.subscription.')) {
      await this.syncSubscription(ws, api, String(obj.id));
    } else if (type.startsWith('invoice.')) {
      await this.syncInvoice(ws, api, String(obj.id), type === 'invoice.payment_failed');
    } else {
      await this.dispute(ws, api, obj);
    }
  }

  private async syncSubscription(ws: string, api: StripeApi, subId: string): Promise<PlanStatus | null> {
    const sub = await api.call('GET', `/subscriptions/${encodeURIComponent(subId)}`, { expand: ['default_payment_method'] });
    const planId = String(sub.metadata?.connect_plan_id ?? '');
    if (!/^[0-9a-f-]{36}$/.test(planId)) return null; // otra venta de la misma cuenta de Stripe
    const s = readSubscription(sub);
    const r = await withWorkspace(this.db, ws, async (tx) => {
      const { rows } = await tx.query<Plan>(`${PLAN_SQL} WHERE p.id = $1 FOR UPDATE OF p`, [planId]);
      const p = rows[0];
      if (!p) return null;
      const other = p.livemode === s.livemode && p.stripe_subscription_id && p.stripe_subscription_id !== s.id && isLive(p.status);
      if (other) return { p, duplicate: isLive(s.status) };
      await tx.query(
        `UPDATE maintenance_plans SET stripe_subscription_id = $2, stripe_customer_id = $3, livemode = $4, status = $5, amount_cents = coalesce($6, amount_cents),
                next_charge_at = $7, ends_at = $8, payment_method = coalesce($9, payment_method), stripe_session_id = NULL, synced_at = now() WHERE id = $1`,
        [planId, s.id, s.customer, s.livemode, s.status, s.amount, s.nextChargeAt, s.endsAt, s.method],
      );
      return { p, duplicate: false };
    });
    if (!r) return null;
    if (r.duplicate) {
      this.log.warn({ plan: planId, subscription: s.id }, 'cobros: segunda suscripción para el mismo plan');
      await this.notify(ws, `${r.p.client}: hay dos suscripciones`, 'Cancela la que sobra en Stripe para no cobrar dos veces.', planId);
      return r.p.status;
    }
    if (!isLive(r.p.status) && isLive(s.status)) await this.notify(ws, `${r.p.client} ha activado su mantenimiento`, `${euros(s.amount ?? r.p.amount_cents, r.p.currency)} al mes`, planId);
    if (isLive(r.p.status) && r.p.stripe_subscription_id === s.id && s.status === 'canceled') await this.notify(ws, `${r.p.client}: mantenimiento cancelado`, 'Ya no se le cobrará.', planId);
    return s.status;
  }

  private async syncInvoice(ws: string, api: StripeApi, invoiceId: string, failed: boolean) {
    const inv = await api.call('GET', `/invoices/${encodeURIComponent(invoiceId)}`);
    const subId = invoiceSubscription(inv);
    if (!subId) return;
    await this.syncSubscription(ws, api, subId);
    const amount = Number(inv.total ?? inv.amount_due ?? 0);
    if (amount <= 0) return; // la factura a 0 € de los meses gratis
    const status = inv.status === 'paid' ? 'paid' : inv.status === 'void' || inv.status === 'uncollectible' ? 'void' : failed ? 'failed' : 'pending';
    const at = new Date(Number(inv.status_transitions?.paid_at ?? inv.created) * 1000);
    const r = await withWorkspace(this.db, ws, async (tx) => {
      const p = (await tx.query<Plan>(`${PLAN_SQL} WHERE p.stripe_subscription_id = $1 FOR UPDATE OF p`, [subId])).rows[0];
      if (!p) return null;
      const before = (await tx.query<{ status: string }>('SELECT status FROM maintenance_payments WHERE stripe_invoice_id = $1', [invoiceId])).rows[0]?.status;
      await tx.query(
        `INSERT INTO maintenance_payments (stripe_invoice_id, workspace_id, plan_id, livemode, amount_cents, currency, status, at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (stripe_invoice_id) DO UPDATE SET status = excluded.status, amount_cents = excluded.amount_cents, at = excluded.at`,
        [invoiceId, ws, p.id, inv.livemode === true, amount, String(inv.currency ?? 'eur').toUpperCase(), status, at],
      );
      return { p, changed: before !== status };
    });
    if (r?.changed && status === 'failed') await this.notify(ws, `Cobro fallido · ${r.p.client}`, `${euros(amount, r.p.currency)}. Stripe lo volverá a intentar; la tienda sigue funcionando.`, r.p.id);
  }

  /** Recibo devuelto por el banco o cargo reclamado por el cliente. */
  private async dispute(ws: string, api: StripeApi, d: StripeObject) {
    const chargeId = typeof d.charge === 'string' ? d.charge : d.charge?.id;
    if (!chargeId) return;
    const ch = await api.call('GET', `/charges/${encodeURIComponent(chargeId)}`);
    const customer = typeof ch.customer === 'string' ? ch.customer : ch.customer?.id;
    if (!customer) return;
    const { rows } = await withWorkspace(this.db, ws, (tx) =>
      tx.query<{ id: string }>('UPDATE maintenance_plans SET dispute_id = $2, dispute_open = true WHERE stripe_customer_id = $1 AND dispute_id IS DISTINCT FROM $2 RETURNING id', [customer, String(d.id)]),
    );
    if (!rows[0]) return;
    const p = await this.plan(ws, rows[0].id);
    await this.notify(ws, `Recibo devuelto · ${p!.client}`, `${euros(Number(d.amount ?? 0), p!.currency)}. Revísalo en Stripe y habla con el cliente.`, p!.id);
  }

  private async notify(ws: string, title: string, body: string, planId: string) {
    try {
      const { rows } = await this.db.query<{ user_id: string }>("SELECT user_id FROM memberships WHERE workspace_id = $1 AND role IN ('owner','admin')", [ws]);
      await this.push.send(ws, { title, body, url: `${this.config.PUBLIC_URL.replace(/\/$/, '')}/#/cobros`, tag: `billing-${planId}` }, rows.map((r) => r.user_id));
    } catch (err) {
      this.log.warn({ err }, 'cobros: aviso no enviado');
    }
  }
}

export { StripeError };
