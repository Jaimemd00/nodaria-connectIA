/** Aprobaciones pendientes y tokens de acceso para agentes (F5). */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, requireRole } from '../auth.js';
import { withWorkspace } from '../db.js';
import type { Deps } from '../deps.js';
import { sha256 } from './account.js';

const Id = z.object({ id: z.string().uuid() });

export default async function approvalRoutes(app: FastifyInstance, deps: Deps) {
  const { db, verifier, actions, shield } = deps;
  const auth = authenticate(verifier);

  app.get('/v1/approvals', { preHandler: auth }, async (req) => {
    const q = z.object({ status: z.enum(['pending', 'all']).default('pending') }).parse(req.query);
    const { rows } = await withWorkspace(db, req.user.workspaceId, (tx) =>
      tx.query(
        `SELECT a.id, a.action, a.instance_id, COALESCE(a.client, i.client) AS client, a.target, a.summary, a.reason, a.requester_label, a.via, a.status,
                a.decided_by, a.decided_at, a.result, a.created_at, a.expires_at, a.conversation_id
           FROM approvals a LEFT JOIN n8n_instances i ON i.id = a.instance_id
          WHERE ($1 = 'all' OR (a.status = 'pending' AND a.expires_at > now()))
          ORDER BY a.created_at DESC LIMIT 100`,
        [q.status],
      ),
    );
    return { approvals: rows };
  });

  for (const decision of ['approve', 'deny'] as const) {
    app.post(`/v1/approvals/:id/${decision}`, { preHandler: [auth, requireRole('admin')] }, async (req, reply) => {
      const { id } = Id.parse(req.params);
      const r = await actions.decide(req.user.workspaceId, id, decision, { userId: req.user.id, email: req.user.email });
      return r.ok ? r : reply.code(409).send({ error: r.error });
    });
  }

  /** Botones de la notificación push: el enlace trae un token de un solo uso. */
  app.post('/v1/approvals/:id/decide', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { id } = Id.parse(req.params);
    const q = z.object({ d: z.enum(['approve', 'deny']), t: z.string().min(20).max(80) }).parse(req.query);
    const r = await actions.decideWithLink(id, q.t, q.d);
    return r.ok ? r : reply.code(409).send({ error: r.error });
  });

  // ---------- tokens de acceso (para conectar Claude u otros agentes por MCP) ----------
  app.get('/v1/me/tokens', { preHandler: auth }, async (req) => {
    const { rows } = await db.query(
      'SELECT id, name, hint, can_act, last_used_at, expires_at, created_at FROM api_tokens WHERE user_id = $1 AND workspace_id = $2 ORDER BY created_at DESC',
      [req.user.id, req.user.workspaceId],
    );
    return { tokens: rows };
  });

  app.post('/v1/me/tokens', { preHandler: [auth, requireRole('operator')] }, async (req) => {
    const b = z.object({ name: z.string().trim().min(1).max(60), can_act: z.boolean().default(false), days: z.coerce.number().int().min(0).max(365).default(90) }).parse(req.body);
    const token = `cnx_${randomBytes(32).toString('base64url')}`;
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO api_tokens (workspace_id, user_id, name, token_hash, hint, can_act, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6, CASE WHEN $7::int > 0 THEN now() + make_interval(days => $7::int) END) RETURNING id`,
      [req.user.workspaceId, req.user.id, b.name, sha256(token), token.slice(-4), b.can_act, b.days],
    );
    await shield.audit(req.user.workspaceId, req.user.id, 'api_token.created', `api_token:${rows[0].id}`, { name: b.name, can_act: b.can_act });
    // El token se enseña una sola vez.
    return { id: rows[0].id, token, mcpUrl: `${deps.config.PUBLIC_URL.replace(/\/$/, '')}/mcp` };
  });

  app.delete('/v1/me/tokens/:id', { preHandler: auth }, async (req) => {
    const { id } = Id.parse(req.params);
    await db.query('DELETE FROM api_tokens WHERE id = $1 AND user_id = $2', [id, req.user.id]);
    await shield.audit(req.user.workspaceId, req.user.id, 'api_token.revoked', `api_token:${id}`);
    return { ok: true };
  });
}
