import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CreateServerBody, TOOL_RISKS } from '@nodaria/connect-shared';
import { authenticate, requireRole } from '../auth.js';
import { withWorkspace } from '../db.js';
import type { Deps } from '../deps.js';
import { now } from '../events.js';
import { resultToText, riskFromAnnotations, type ServerRow } from '../mcp/gateway.js';

const IdParam = z.object({ id: z.string().uuid() });

export default async function serverRoutes(app: FastifyInstance, { db, shield, verifier, gateway, bus }: Deps) {
  const auth = authenticate(verifier);

  app.get('/v1/servers', { preHandler: auth }, (req) =>
    withWorkspace(db, req.user.workspaceId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT s.id, s.name, s.transport, s.url, s.auth_secret, s.status, s.latency_ms, s.server_info,
                s.last_checked_at, s.last_discovered_at, count(t.id)::int AS tool_count
           FROM mcp_servers s LEFT JOIN tools t ON t.server_id = s.id
          GROUP BY s.id ORDER BY s.name`,
      );
      return { servers: rows };
    }),
  );

  app.post('/v1/servers', { preHandler: [auth, requireRole('admin')] }, async (req) => {
    const body = CreateServerBody.parse(req.body);
    const row = await withWorkspace(db, req.user.workspaceId, async (tx) => {
      if (body.authSecret) {
        const s = await tx.query('SELECT 1 FROM secrets WHERE name = $1', [body.authSecret]);
        if (!s.rowCount) throw Object.assign(new Error(`No existe el secreto ${body.authSecret}`), { statusCode: 400 });
      }
      const { rows } = await tx.query(
        `INSERT INTO mcp_servers (workspace_id, name, url, auth_secret, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [req.user.workspaceId, body.name, body.url, body.authSecret ?? null, req.user.id],
      );
      return rows[0];
    });
    await shield.audit(req.user.workspaceId, req.user.id, 'server.registered', `server:${row.id}`, { name: body.name, url: body.url });
    return row;
  });

  app.delete('/v1/servers/:id', { preHandler: [auth, requireRole('admin')] }, async (req, reply) => {
    const { id } = IdParam.parse(req.params);
    const ok = await withWorkspace(db, req.user.workspaceId, async (tx) => (await tx.query('DELETE FROM mcp_servers WHERE id = $1', [id])).rowCount);
    if (!ok) return reply.code(404).send({ error: 'No existe' });
    await shield.audit(req.user.workspaceId, req.user.id, 'server.deleted', `server:${id}`);
    return { ok: true };
  });

  /** Descubre las herramientas del servidor y las guarda en el catálogo. */
  app.post('/v1/servers/:id/discover', { preHandler: [auth, requireRole('editor')] }, async (req, reply) => {
    const { id } = IdParam.parse(req.params);
    const server = await withWorkspace(db, req.user.workspaceId, async (tx) =>
      (await tx.query<ServerRow>('SELECT id, workspace_id, name, url, auth_secret FROM mcp_servers WHERE id = $1', [id])).rows[0],
    );
    if (!server) return reply.code(404).send({ error: 'No existe' });

    let res;
    try {
      res = await gateway.discover(server, { actor: req.user.id });
    } catch (err) {
      await withWorkspace(db, req.user.workspaceId, (tx) =>
        tx.query("UPDATE mcp_servers SET status = 'offline', last_checked_at = now() WHERE id = $1", [id]),
      );
      bus.publish(req.user.workspaceId, { type: 'server.health', serverId: id, status: 'offline', at: now() });
      return reply.code(502).send({ error: `No se pudo conectar con el servidor: ${(err as Error).message}` });
    }
    if (res.status === 'blocked') return reply.code(403).send({ error: `Bloqueado por política: ${res.reason}` });

    const tools = res.value;
    await withWorkspace(db, req.user.workspaceId, async (tx) => {
      for (const t of tools) {
        await tx.query(
          `INSERT INTO tools (workspace_id, server_id, name, description, input_schema, annotations, risk)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (server_id, name) DO UPDATE SET description = excluded.description,
             input_schema = excluded.input_schema, annotations = excluded.annotations, updated_at = now()`,
          [req.user.workspaceId, id, t.name, t.description ?? null, JSON.stringify(t.inputSchema ?? {}), JSON.stringify(t.annotations ?? {}), riskFromAnnotations(t.annotations)],
        );
      }
      await tx.query('DELETE FROM tools WHERE server_id = $1 AND NOT (name = ANY($2))', [id, tools.map((t) => t.name)]);
      await tx.query(
        "UPDATE mcp_servers SET status = 'online', latency_ms = $2, last_checked_at = now(), last_discovered_at = now() WHERE id = $1",
        [id, res.ms],
      );
    });
    bus.publish(req.user.workspaceId, { type: 'server.health', serverId: id, status: 'online', latencyMs: res.ms, at: now() });
    await shield.audit(req.user.workspaceId, req.user.id, 'server.discovered', `server:${id}`, { tools: tools.length });
    return { tools: tools.length, ms: res.ms };
  });

  app.get('/v1/tools', { preHandler: auth }, (req) =>
    withWorkspace(db, req.user.workspaceId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT t.id, t.server_id, s.name AS server_name, t.name, t.description, t.input_schema, t.risk
           FROM tools t JOIN mcp_servers s ON s.id = t.server_id ORDER BY s.name, t.name`,
      );
      return { tools: rows };
    }),
  );

  /** Ajusta el nivel de riesgo de una herramienta (lo usa Shield para decidir). */
  app.patch('/v1/tools/:id', { preHandler: [auth, requireRole('admin')] }, async (req, reply) => {
    const { id } = IdParam.parse(req.params);
    const { risk } = z.object({ risk: z.enum(TOOL_RISKS) }).parse(req.body);
    const row = await withWorkspace(db, req.user.workspaceId, async (tx) =>
      (await tx.query('UPDATE tools SET risk = $2, updated_at = now() WHERE id = $1 RETURNING id, name, risk', [id, risk])).rows[0],
    );
    if (!row) return reply.code(404).send({ error: 'No existe' });
    await shield.audit(req.user.workspaceId, req.user.id, 'tool.risk_changed', `tool:${id}`, { risk });
    return row;
  });

  /** Playground: probar una herramienta suelta, pasando por Shield como cualquier llamada. */
  app.post('/v1/tools/:id/try', { preHandler: [auth, requireRole('operator')] }, async (req, reply) => {
    const { id } = IdParam.parse(req.params);
    const { args, approve } = z.object({ args: z.record(z.string(), z.unknown()).default({}), approve: z.boolean().default(false) }).parse(req.body ?? {});
    const found = await withWorkspace(db, req.user.workspaceId, async (tx) =>
      (
        await tx.query<ServerRow & { tool: string; risk: 'read' | 'write' | 'destructive' | 'unknown' }>(
          `SELECT s.id, s.workspace_id, s.name, s.url, s.auth_secret, t.name AS tool, t.risk
             FROM tools t JOIN mcp_servers s ON s.id = t.server_id WHERE t.id = $1`,
          [id],
        )
      ).rows[0],
    );
    if (!found) return reply.code(404).send({ error: 'No existe' });
    const res = await gateway.callTool(found, found.tool, args, found.risk, {
      actor: req.user.id,
      approvedBy: approve && ['owner', 'admin'].includes(req.user.role) ? req.user.email : null,
    });
    if (res.status === 'blocked') return reply.code(res.decision === 'deny' ? 403 : 409).send({ decision: res.decision, error: res.reason });
    return { ms: res.ms, ...resultToText(res.value) };
  });
}
