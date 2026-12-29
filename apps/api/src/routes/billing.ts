/**
 * Cobro de los mantenimientos.
 *  - Panel: planes por cliente, clave de cada tienda y estado de los cobros.
 *  - Tienda (/v1/mantenimiento): su servidor entra con «Authorization: Bearer mnt_…» y solo ve y paga lo suyo.
 *  - Stripe (/v1/billing/webhook/:ws): avisos firmados.
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { authenticate, requireRole } from '../auth.js';
import { fail, PLAN_SQL, type Plan } from '../billing/service.js';
import { isLive, type StripeObject } from '../billing/stripe.js';
import { withWorkspace } from '../db.js';
import type { Deps } from '../deps.js';
import { sha256 } from './account.js';

const Id = z.object({ id: z.string().uuid() });
const Amount = z.coerce.number().min(1, 'El importe mínimo es 1 €').max(10_000).transform((n) => Math.round(n * 100));
const StartsOn = z.iso.date().nullable().or(z.literal('').transform(() => null));

export default async function billingRoutes(app: FastifyInstance, deps: Deps) {
  const { db, verifier, shield, billing, config } = deps;
  const auth = authenticate(verifier);
  const admin = { preHandler: [auth, requireRole('admin')] };

  const ReturnUrl = z.url().max(500).refine((u) => /^https:\/\//.test(u) || (config.ALLOW_PRIVATE_MONITORS && /^http:\/\//.test(u)), 'La página de vuelta debe empezar por https://');
  const Create = z.object({ client_id: z.string().uuid(), name: z.string().trim().min(2).max(80).default('Mantenimiento web'), amount: Amount, starts_on: StartsOn.default(null), return_url: ReturnUrl });
  const Patch = z.object({ name: z.string().trim().min(2).max(80), amount: Amount, starts_on: StartsOn, return_url: ReturnUrl }).partial();

  const must = async (ws: string, id: string) => {
    const p = await billing.plan(ws, id);
    if (!p) throw fail(404, 'No existe ese plan');
    return billing.effective(p, await billing.mode(ws));
  };
  const payments = (ws: string, id: string, live: boolean | null, limit: number) =>
    withWorkspace(db, ws, (tx) =>
      tx.query('SELECT amount_cents / 100.0::float AS amount, currency, status, at FROM maintenance_payments WHERE plan_id = $1 AND ($2::boolean IS NULL OR livemode = $2) ORDER BY at DESC LIMIT $3', [id, live, limit]),
    ).then((r) => r.rows);

  // ================= panel =================
  app.get('/v1/billing', admin, async (req) => {
    const ws = req.user.workspaceId;
    const settings = await billing.settings(ws);
    const { rows } = await withWorkspace(db, ws, (tx) => tx.query<Plan>(`${PLAN_SQL} ORDER BY c.name`));
    const plans = [];
    for (const row of rows) {
      const p = billing.effective(row, settings.live);
      plans.push({
        id: p.id, client: p.client, name: p.name, amount: p.amount_cents / 100, currency: p.currency, starts_on: p.starts_on, return_url: p.return_url, token_hint: p.token_hint,
        status: p.status, next_charge_at: p.next_charge_at, ends_at: p.ends_at, payment_method: p.payment_method, dispute_open: p.dispute_open,
        payments: await payments(ws, p.id, settings.live, 6),
      });
    }
    return { settings, plans };
  });

  app.post('/v1/billing/test', { ...admin, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, (req) => billing.test(req.user.workspaceId));

  app.post('/v1/billing/plans', admin, async (req, reply) => {
    const ws = req.user.workspaceId;
    const b = Create.parse(req.body);
    const id = await withWorkspace(db, ws, async (tx) => {
      if (!(await tx.query('SELECT 1 FROM clients WHERE id = $1', [b.client_id])).rowCount) throw fail(404, 'No existe ese cliente');
      const r = await tx.query<{ id: string }>(
        'INSERT INTO maintenance_plans (workspace_id, client_id, name, amount_cents, starts_on, return_url) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (workspace_id, client_id) DO NOTHING RETURNING id',
        [ws, b.client_id, b.name, b.amount, b.starts_on, b.return_url],
      );
      return r.rows[0]?.id;
    });
    if (!id) return reply.code(409).send({ error: 'Ese cliente ya tiene un plan de mantenimiento' });
    await shield.audit(ws, req.user.id, 'billing.plan_created', `plan:${id}`, { amount_cents: b.amount });
    return { id };
  });

  app.patch('/v1/billing/plans/:id', admin, async (req) => {
    const ws = req.user.workspaceId;
    const { id } = Id.parse(req.params);
    const b = Patch.parse(req.body);
    const p = await must(ws, id);
    if (isLive(p.status) && ((b.amount !== undefined && b.amount !== p.amount_cents) || (b.starts_on !== undefined && b.starts_on !== p.starts_on)))
      throw fail(409, 'El mantenimiento ya está activo: cambia el importe o la fecha en Stripe y aquí se actualizará solo');
    await withWorkspace(db, ws, (tx) =>
      tx.query('UPDATE maintenance_plans SET name = $2, amount_cents = $3, starts_on = $4, return_url = $5 WHERE id = $1', [
        id, b.name ?? p.name, b.amount ?? p.amount_cents, b.starts_on === undefined ? p.starts_on : b.starts_on, b.return_url ?? p.return_url,
      ]),
    );
    await shield.audit(ws, req.user.id, 'billing.plan_updated', `plan:${id}`, { fields: Object.keys(b) });
    return { ok: true };
  });

  app.delete('/v1/billing/plans/:id', admin, async (req) => {
    const ws = req.user.workspaceId;
    const { id } = Id.parse(req.params);
    const p = await must(ws, id);
    if (isLive(p.status)) throw fail(409, 'Este plan se está cobrando: cancela antes la suscripción en Stripe');
    await withWorkspace(db, ws, (tx) => tx.query('DELETE FROM maintenance_plans WHERE id = $1', [id]));
    await shield.audit(ws, req.user.id, 'billing.plan_deleted', `plan:${id}`);
    return { ok: true };
  });

  app.post('/v1/billing/plans/:id/refresh', { ...admin, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, (req) => billing.refresh(req.user.workspaceId, Id.parse(req.params).id));

  app.post('/v1/billing/plans/:id/dispute-reviewed', admin, async (req) => {
    const { id } = Id.parse(req.params);
    await withWorkspace(db, req.user.workspaceId, (tx) => tx.query('UPDATE maintenance_plans SET dispute_open = false WHERE id = $1', [id]));
    return { ok: true };
  });

  /** Clave de la tienda: se enseña una vez. Crear otra invalida la anterior. */
  app.post('/v1/billing/plans/:id/token', admin, async (req) => {
    const ws = req.user.workspaceId;
    const { id } = Id.parse(req.params);
    await must(ws, id);
    const token = `mnt_${randomBytes(24).toString('base64url')}`;
    await withWorkspace(db, ws, (tx) => tx.query('UPDATE maintenance_plans SET token_hash = $2, token_hint = $3 WHERE id = $1', [id, sha256(token), token.slice(-4)]));
    await shield.audit(ws, req.user.id, 'billing.token_created', `plan:${id}`);
    return { token };
  });
  app.delete('/v1/billing/plans/:id/token', admin, async (req) => {
    const ws = req.user.workspaceId;
    const { id } = Id.parse(req.params);
    await withWorkspace(db, ws, (tx) => tx.query('UPDATE maintenance_plans SET token_hash = NULL, token_hint = NULL WHERE id = $1', [id]));
    await shield.audit(ws, req.user.id, 'billing.token_revoked', `plan:${id}`);
    return { ok: true };
  });

  // ================= tienda =================
  const shop = async (authz: string | undefined) => {
    const token = /^Bearer\s+(mnt_[\w-]{20,60})$/.exec(authz ?? '')?.[1];
    if (!token) return null;
    const { rows } = await db.query<{ id: string; workspace_id: string }>('SELECT id, workspace_id FROM maintenance_plans WHERE token_hash = $1', [sha256(token)]);
    return rows[0] ?? null;
  };
  const noAuth = (reply: FastifyReply) => reply.code(401).send({ error: 'Clave de mantenimiento no válida' });
  const limit = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } });
  /** A la tienda no se le enseñan detalles internos: quedan en el registro. */
  const friendly = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      app.log.error({ err }, 'cobros: petición de una tienda');
      throw fail(409, 'Ahora mismo no se puede abrir la página de pago. Inténtalo más tarde o avisa a tu proveedor.');
    }
  };

  app.get('/v1/mantenimiento', limit(60), async (req, reply) => {
    const s = await shop(req.headers.authorization);
    if (!s) return noAuth(reply);
    const live = await billing.mode(s.workspace_id);
    const p = billing.effective((await billing.plan(s.workspace_id, s.id))!, live);
    reply.header('cache-control', 'no-store');
    return {
      client: p.client, plan: p.name, amount: p.amount_cents / 100, currency: p.currency, status: p.status, starts_on: p.starts_on, next_charge_at: p.next_charge_at, ends_at: p.ends_at,
      payment_method: p.payment_method, can_activate: live !== null && !isLive(p.status), test_mode: live === false, payments: await payments(s.workspace_id, s.id, live, 12),
    };
  });

  app.post('/v1/mantenimiento/activar', limit(10), async (req, reply) => {
    const s = await shop(req.headers.authorization);
    if (!s) return noAuth(reply);
    const r = await friendly(() => billing.activate(s.workspace_id, s.id));
    if ('already' in r) return reply.code(409).send({ error: 'El mantenimiento ya está activado' });
    return r;
  });

  app.post('/v1/mantenimiento/portal', limit(10), async (req, reply) => {
    const s = await shop(req.headers.authorization);
    if (!s) return noAuth(reply);
    return friendly(() => billing.portal(s.workspace_id, s.id));
  });

  // ================= avisos de Stripe =================
  await app.register(async (hook) => {
    // La firma se calcula sobre el cuerpo exacto: aquí no se interpreta el JSON antes de comprobarla.
    hook.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    hook.post('/v1/billing/webhook/:id', limit(600), async (req, reply) => {
      const { id: ws } = Id.parse(req.params);
      const raw = req.body as Buffer;
      const sig = req.headers['stripe-signature'];
      if (!Buffer.isBuffer(raw) || !(await billing.verify(ws, raw, Array.isArray(sig) ? sig[0] : sig))) return reply.code(400).send({ error: 'Firma no válida' });
      // Si algo falla aquí, Stripe recibe un error y lo reintenta: repetirlo no duplica nada.
      await billing.handle(ws, JSON.parse(raw.toString('utf8')) as StripeObject);
      return { received: true };
    });
  });
}
