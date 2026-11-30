/** Clientes, valor de las automatizaciones, precios de IA e informes mensuales (F4). */
import { AiPricesBody, DEFAULT_AI_PRICES, MONTH, WorkflowValueBody } from '@nodaria/connect-shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, requireRole } from '../auth.js';
import { withWorkspace } from '../db.js';
import type { Deps } from '../deps.js';
import { monthlyReport } from '../metrics/report.js';

const opt = (max: number) => z.string().trim().max(max).transform((v) => v || null).nullable().optional();
const ClientBody = z.object({
  name: z.string().trim().min(1).max(80),
  contact_name: opt(80),
  contact_email: z.union([z.email(), z.literal('')]).transform((v) => v || null).nullable().optional(),
  monthly_fee: z.union([z.coerce.number().min(0).max(100000), z.literal('')]).transform((v) => (v === '' ? null : v)).nullable().optional(),
  notes: opt(500),
});

export default async function metricsRoutes(app: FastifyInstance, deps: Deps) {
  const { db, verifier, shield } = deps;
  const auth = authenticate(verifier);

  // ---------- clientes ----------
  app.get('/v1/clients', { preHandler: auth }, async (req) => {
    const { rows } = await withWorkspace(db, req.user.workspaceId, (tx) =>
      tx.query(
        `SELECT c.id, c.name, c.contact_name, c.contact_email, c.monthly_fee::float AS monthly_fee, c.notes, c.portal_hint, c.portal_created_at,
                (SELECT count(*)::int FROM n8n_instances i WHERE i.client = c.name) AS instances,
                (SELECT count(*)::int FROM monitors m WHERE m.client = c.name) AS monitors,
                (SELECT count(*)::int FROM signal_sources s WHERE s.client = c.name) AS sources,
                (SELECT count(*)::int FROM incidents x WHERE x.client = c.name AND x.status <> 'resolved') AS open_incidents,
                (SELECT coalesce(sum(d.runs), 0)::int FROM n8n_daily_stats d JOIN n8n_instances i ON i.id = d.instance_id
                  WHERE i.client = c.name AND d.day >= date_trunc('month', now())::date) AS runs_month
           FROM clients c ORDER BY c.name`,
      ),
    );
    return { clients: rows };
  });

  app.post('/v1/clients', { preHandler: [auth, requireRole('editor')] }, async (req, reply) => {
    const b = ClientBody.parse(req.body);
    const { rows } = await withWorkspace(db, req.user.workspaceId, (tx) =>
      tx.query(
        `INSERT INTO clients (workspace_id, name, contact_name, contact_email, monthly_fee, notes) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (workspace_id, name) DO NOTHING RETURNING id`,
        [req.user.workspaceId, b.name, b.contact_name ?? null, b.contact_email ?? null, b.monthly_fee ?? null, b.notes ?? null],
      ),
    );
    if (!rows[0]) return reply.code(409).send({ error: 'Ya existe un cliente con ese nombre' });
    return { id: rows[0].id };
  });

  app.patch('/v1/clients/:id', { preHandler: [auth, requireRole('editor')] }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = ClientBody.partial().omit({ name: true }).parse(req.body);
    const sets: string[] = [];
    const vals: unknown[] = [id];
    for (const [k, v] of Object.entries(b)) {
      if (v === undefined) continue;
      vals.push(v);
      sets.push(`${k} = $${vals.length}`);
    }
    if (sets.length) await withWorkspace(db, req.user.workspaceId, (tx) => tx.query(`UPDATE clients SET ${sets.join(', ')} WHERE id = $1`, vals));
    return { ok: true };
  });

  // ---------- valor de cada workflow ----------
  const WfParams = z.object({ instanceId: z.string().uuid(), workflowId: z.string().min(1).max(80) });

  app.get('/v1/n8n/workflows/:instanceId/:workflowId/value', { preHandler: auth }, async (req) => {
    const p = WfParams.parse(req.params);
    const { rows } = await withWorkspace(db, req.user.workspaceId, async (tx) => {
      const v = await tx.query('SELECT minutes_per_run::float AS minutes_per_run, unit FROM workflow_value WHERE instance_id = $1 AND workflow_id = $2', [p.instanceId, p.workflowId]);
      const m = await tx.query(
        `SELECT coalesce(sum(runs),0)::int AS runs, coalesce(sum(ok),0)::int AS ok, coalesce(sum(errors),0)::int AS errors,
                coalesce(sum(ai_cost),0)::float AS ai_cost, coalesce(sum(tokens_in + tokens_out),0)::bigint::text AS tokens
           FROM n8n_daily_stats WHERE instance_id = $1 AND workflow_id = $2 AND day >= date_trunc('month', now())::date`,
        [p.instanceId, p.workflowId],
      );
      const ws = await tx.query<{ hourly_rate: number; currency: string }>('SELECT hourly_rate::float AS hourly_rate, currency FROM workspaces WHERE id = $1', [req.user.workspaceId]);
      return { rows: [{ ...(v.rows[0] ?? { minutes_per_run: 0, unit: null }), month: m.rows[0], ...ws.rows[0] }] };
    });
    return rows[0];
  });

  app.put('/v1/n8n/workflows/:instanceId/:workflowId/value', { preHandler: [auth, requireRole('editor')] }, async (req) => {
    const p = WfParams.parse(req.params);
    const b = WorkflowValueBody.parse(req.body);
    await withWorkspace(db, req.user.workspaceId, (tx) =>
      tx.query(
        `INSERT INTO workflow_value (instance_id, workspace_id, workflow_id, minutes_per_run, unit) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (instance_id, workflow_id) DO UPDATE SET minutes_per_run = excluded.minutes_per_run, unit = excluded.unit, updated_at = now()`,
        [p.instanceId, req.user.workspaceId, p.workflowId, b.minutes_per_run, b.unit],
      ),
    );
    return { ok: true };
  });

  // ---------- precios de IA ----------
  app.get('/v1/workspace/ai-prices', { preHandler: auth }, async (req) => {
    const { rows } = await db.query<{ ai_prices: unknown }>('SELECT ai_prices FROM workspaces WHERE id = $1', [req.user.workspaceId]);
    return { prices: rows[0]?.ai_prices ?? DEFAULT_AI_PRICES, custom: rows[0]?.ai_prices != null, defaults: DEFAULT_AI_PRICES };
  });

  app.put('/v1/workspace/ai-prices', { preHandler: [auth, requireRole('admin')] }, async (req) => {
    const prices = z.object({ prices: AiPricesBody.nullable() }).parse(req.body).prices;
    await db.query('UPDATE workspaces SET ai_prices = $2 WHERE id = $1', [req.user.workspaceId, prices === null ? null : JSON.stringify(prices)]);
    await shield.audit(req.user.workspaceId, req.user.id, 'workspace.ai_prices_updated', `workspace:${req.user.workspaceId}`);
    return { ok: true };
  });

  // ---------- informes ----------
  app.get('/v1/reports/:client', { preHandler: auth }, async (req, reply) => {
    const { client } = z.object({ client: z.string().min(1).max(80) }).parse(req.params);
    const { month } = z.object({ month: z.string().regex(MONTH) }).parse(req.query);
    const r = await monthlyReport(db, req.user.workspaceId, client, month);
    return r ?? reply.code(404).send({ error: 'Cliente no encontrado' });
  });
}
