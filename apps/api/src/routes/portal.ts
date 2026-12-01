/**
 * Portal del cliente (F6): un enlace privado por cliente, sin cuenta, de solo lectura.
 * Enseña lo que al cliente le importa: si todo funciona, qué han hecho sus automatizaciones
 * y el informe del mes. Nunca enseña identificadores internos, claves ni datos de las ejecuciones.
 */
import { randomBytes } from 'node:crypto';
import { fixPrice, MONTH, topActions } from '@nodaria/connect-shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, requireRole } from '../auth.js';
import { withWorkspace } from '../db.js';
import type { Deps } from '../deps.js';
import { monthlyReport } from '../metrics/report.js';
import { sha256 } from './account.js';
import { createFixRequest, latestFindings } from './pulso.js';

export default async function portalRoutes(app: FastifyInstance, deps: Deps) {
  const { db, verifier, shield, config } = deps;
  const auth = authenticate(verifier);
  const portalUrl = (token: string) => `${config.PUBLIC_URL.replace(/\/$/, '')}/#/portal/${token}`;

  // ---------- gestión (desde Connect IA) ----------
  app.post('/v1/clients/:id/portal', { preHandler: [auth, requireRole('admin')] }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const token = `ptl_${randomBytes(24).toString('base64url')}`;
    await withWorkspace(db, req.user.workspaceId, (tx) =>
      tx.query('UPDATE clients SET portal_token_hash = $2, portal_hint = $3, portal_created_at = now() WHERE id = $1', [id, sha256(token), token.slice(-4)]),
    );
    await shield.audit(req.user.workspaceId, req.user.id, 'portal.link_created', `client:${id}`);
    return { url: portalUrl(token) };
  });

  app.delete('/v1/clients/:id/portal', { preHandler: [auth, requireRole('admin')] }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await withWorkspace(db, req.user.workspaceId, (tx) =>
      tx.query('UPDATE clients SET portal_token_hash = NULL, portal_hint = NULL, portal_created_at = NULL WHERE id = $1', [id]),
    );
    await shield.audit(req.user.workspaceId, req.user.id, 'portal.link_revoked', `client:${id}`);
    return { ok: true };
  });

  // ---------- lo que ve el cliente (público, con el token del enlace) ----------
  app.get('/v1/portal/:token', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { token } = z.object({ token: z.string().min(20).max(80) }).parse(req.params);
    const { month } = z.object({ month: z.string().regex(MONTH).optional() }).parse(req.query);
    const { rows } = await db.query<{ workspace_id: string; name: string }>('SELECT workspace_id, name FROM clients WHERE portal_token_hash = $1', [sha256(token)]);
    const c = rows[0];
    if (!c) return reply.code(404).send({ error: 'Este enlace no existe o ya no está activo. Pide uno nuevo a tu proveedor.' });

    const ws = c.workspace_id;
    const now = await withWorkspace(db, ws, async (tx) => {
      const webs = await tx.query(
        `SELECT name, url, status, latency_ms, cert_expires_at, last_checked_at,
                (SELECT round(100.0 * avg(ok::int), 2)::float FROM monitor_checks x WHERE x.monitor_id = m.id AND x.at > now() - interval '30 days') AS uptime_30d
           FROM monitors m WHERE client = $1 AND NOT paused ORDER BY name`,
        [c.name],
      );
      const autos = await tx.query(
        `SELECT w.name, w.active,
                (SELECT status FROM n8n_executions e WHERE e.instance_id = w.instance_id AND e.workflow_n8n_id = w.n8n_id ORDER BY started_at DESC NULLS LAST LIMIT 1) AS last_status,
                (SELECT max(started_at) FROM n8n_executions e WHERE e.instance_id = w.instance_id AND e.workflow_n8n_id = w.n8n_id) AS last_run,
                (SELECT count(*)::int FROM n8n_executions e WHERE e.instance_id = w.instance_id AND e.workflow_n8n_id = w.n8n_id AND e.started_at > now() - interval '24 hours' AND e.status = 'success') AS ok_24h
           FROM n8n_workflows w JOIN n8n_instances i ON i.id = w.instance_id
          WHERE i.client = $1 AND w.active AND NOT w.archived ORDER BY w.name`,
        [c.name],
      );
      const incidents = await tx.query(
        `SELECT title, status, opened_at, resolved_at FROM incidents
          WHERE client = $1 AND (status <> 'resolved' OR resolved_at > now() - interval '7 days') ORDER BY opened_at DESC LIMIT 10`,
        [c.name],
      );
      // Pulso: la nota de cada web y las mejoras, sin identificadores internos.
      const sites = await tx.query<{ id: string; name: string; url: string; score: number | null; pillars: Record<string, number> | null; last_scan_at: Date | null; seal_enabled: boolean; seal_token: string | null; fix_prices: Record<string, number> | null }>(
        'SELECT id, name, url, score, pillars, last_scan_at, seal_enabled, seal_token, fix_prices FROM sites WHERE client = $1 ORDER BY name',
        [c.name],
      );
      const pulso = [];
      for (const s of sites.rows) {
        const findings = await latestFindings(tx, s.id);
        const hist = await tx.query<{ score: number; at: Date }>("SELECT score, finished_at AS at FROM pulso_scans WHERE site_id = $1 AND status = 'done' ORDER BY started_at", [s.id]);
        const open = await tx.query<{ finding_key: string }>("SELECT finding_key FROM pulso_fix_requests WHERE site_id = $1 AND status IN ('new','accepted')", [s.id]);
        const requested = new Set(open.rows.map((r) => r.finding_key));
        const problems = findings.filter((f) => f.severity !== 'ok');
        pulso.push({
          name: s.name,
          url: s.url,
          score: s.score,
          pillars: s.pillars,
          last_scan_at: s.last_scan_at,
          history: hist.rows,
          counts: Object.fromEntries(['critica', 'alta', 'media', 'leve'].map((k) => [k, problems.filter((f) => f.severity === k).length])),
          actions: topActions(problems, 5).map((f) => ({ key: f.key, pillar: f.pillar, severity: f.severity, title: f.title, risk: f.risk, fix: f.fix, price: fixPrice(f.key, s.fix_prices), requested: requested.has(f.key) })),
          good: findings.filter((f) => f.severity === 'ok').slice(0, 8).map((f) => ({ pillar: f.pillar, title: f.title })),
          seal_url: s.seal_enabled && s.seal_token ? `${config.PUBLIC_URL.replace(/\/$/, '')}/#/sello/${s.seal_token}` : null,
        });
      }
      return { webs: webs.rows, automations: autos.rows, incidents: incidents.rows, pulso: { sites: pulso } };
    });
    const m = month ?? new Date().toISOString().slice(0, 7);
    const report = await monthlyReport(db, ws, c.name, m);
    const open = now.incidents.filter((i: { status: string }) => i.status !== 'resolved').length;
    const down = now.webs.filter((w: { status: string }) => w.status === 'down').length;
    reply.header('cache-control', 'no-store').header('x-robots-tag', 'noindex');
    return {
      client: c.name,
      status: down || open ? 'issues' : 'ok',
      checked_at: new Date().toISOString(),
      ...now,
      report,
    };
  });

  /** El cliente pide desde su portal que Nodaria arregle una de sus mejoras. */
  app.post('/v1/portal/:token/fix', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { token } = z.object({ token: z.string().min(20).max(80) }).parse(req.params);
    const b = z.object({ site: z.coerce.number().int().min(0).max(50), key: z.string().min(3).max(80) }).parse(req.body);
    const { rows } = await db.query<{ workspace_id: string; name: string }>('SELECT workspace_id, name FROM clients WHERE portal_token_hash = $1', [sha256(token)]);
    const c = rows[0];
    if (!c) return reply.code(404).send({ error: 'Este enlace no existe o ya no está activo.' });
    const site = await withWorkspace(db, c.workspace_id, (tx) => tx.query<{ id: string }>('SELECT id FROM sites WHERE client = $1 ORDER BY name OFFSET $2 LIMIT 1', [c.name, b.site]));
    if (!site.rows[0]) return reply.code(404).send({ error: 'No encuentro esa web' });
    const r = await createFixRequest(db, c.workspace_id, site.rows[0].id, b.key, 'portal', deps.push, config.PUBLIC_URL.replace(/\/$/, ''));
    if (!r) return reply.code(404).send({ error: 'Esa mejora ya no aparece en el último análisis' });
    return { ok: true, price: r.price };
  });
}
