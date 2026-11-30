import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { validateGraph, WorkflowGraph } from '@nodaria/connect-shared';
import { authenticate, requireRole } from '../auth.js';
import { withWorkspace } from '../db.js';
import type { Deps } from '../deps.js';
import { GraphError } from '../engine/engine.js';

const IdParam = z.object({ id: z.string().uuid() });

/** Flujo de ejemplo con el que nace cada flujo nuevo: inicio → salida. */
const starterGraph = (): WorkflowGraph => ({
  nodes: [
    { id: 'inicio', type: 'trigger', position: { x: 80, y: 160 }, data: { label: 'Inicio', kind: 'manual' } },
    { id: 'salida', type: 'output', position: { x: 520, y: 160 }, data: { label: 'Salida', template: '{{last.text}}' } },
  ],
  edges: [{ id: 'e-inicio-salida', source: 'inicio', target: 'salida' }],
});

export default async function workflowRoutes(app: FastifyInstance, { db, shield, verifier, engine }: Deps) {
  const auth = authenticate(verifier);

  app.get('/v1/workflows', { preHandler: auth }, (req) =>
    withWorkspace(db, req.user.workspaceId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT w.id, w.name, w.description, w.current_version, w.updated_at,
                (SELECT status FROM runs r WHERE r.workflow_id = w.id ORDER BY started_at DESC LIMIT 1) AS last_status,
                (SELECT count(*)::int FROM runs r WHERE r.workflow_id = w.id) AS run_count
           FROM workflows w ORDER BY w.updated_at DESC`,
      );
      return { workflows: rows };
    }),
  );

  app.post('/v1/workflows', { preHandler: [auth, requireRole('editor')] }, async (req) => {
    const body = z.object({ name: z.string().min(1).max(120), description: z.string().max(500).default('') }).parse(req.body);
    const wf = await withWorkspace(db, req.user.workspaceId, async (tx) => {
      const w = (
        await tx.query(
          `INSERT INTO workflows (workspace_id, name, description, current_version, created_by) VALUES ($1,$2,$3,1,$4) RETURNING *`,
          [req.user.workspaceId, body.name, body.description, req.user.id],
        )
      ).rows[0];
      await tx.query(
        'INSERT INTO workflow_versions (workspace_id, workflow_id, version, graph, created_by) VALUES ($1,$2,1,$3,$4)',
        [req.user.workspaceId, w.id, JSON.stringify(starterGraph()), req.user.id],
      );
      return w;
    });
    await shield.audit(req.user.workspaceId, req.user.id, 'workflow.created', `workflow:${wf.id}`, { name: body.name });
    return wf;
  });

  app.get('/v1/workflows/:id', { preHandler: auth }, async (req, reply) => {
    const { id } = IdParam.parse(req.params);
    const wf = await withWorkspace(db, req.user.workspaceId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT w.*, v.graph, v.created_at AS version_created_at FROM workflows w
           JOIN workflow_versions v ON v.workflow_id = w.id AND v.version = w.current_version WHERE w.id = $1`,
        [id],
      );
      if (!rows[0]) return null;
      const versions = await tx.query(
        'SELECT version, created_at, created_by FROM workflow_versions WHERE workflow_id = $1 ORDER BY version DESC LIMIT 20',
        [id],
      );
      return { ...rows[0], versions: versions.rows };
    });
    if (!wf) return reply.code(404).send({ error: 'No existe' });
    return wf;
  });

  /** Guardar = nueva versión inmutable. */
  app.put('/v1/workflows/:id', { preHandler: [auth, requireRole('editor')] }, async (req, reply) => {
    const { id } = IdParam.parse(req.params);
    const body = z
      .object({ name: z.string().min(1).max(120).optional(), description: z.string().max(500).optional(), graph: WorkflowGraph })
      .parse(req.body);
    const issues = validateGraph(body.graph);
    if (issues.length) return reply.code(422).send({ error: 'El flujo tiene errores', issues });
    const res = await withWorkspace(db, req.user.workspaceId, async (tx) => {
      const { rows } = await tx.query<{ current_version: number }>(
        `UPDATE workflows SET current_version = current_version + 1, updated_at = now(),
                name = COALESCE($2, name), description = COALESCE($3, description)
          WHERE id = $1 RETURNING current_version`,
        [id, body.name ?? null, body.description ?? null],
      );
      if (!rows[0]) return null;
      await tx.query(
        'INSERT INTO workflow_versions (workspace_id, workflow_id, version, graph, created_by) VALUES ($1,$2,$3,$4,$5)',
        [req.user.workspaceId, id, rows[0].current_version, JSON.stringify(body.graph), req.user.id],
      );
      return { version: rows[0].current_version };
    });
    if (!res) return reply.code(404).send({ error: 'No existe' });
    await shield.audit(req.user.workspaceId, req.user.id, 'workflow.saved', `workflow:${id}`, { version: res.version, nodes: body.graph.nodes.length });
    return res;
  });

  app.delete('/v1/workflows/:id', { preHandler: [auth, requireRole('admin')] }, async (req, reply) => {
    const { id } = IdParam.parse(req.params);
    const ok = await withWorkspace(db, req.user.workspaceId, async (tx) => (await tx.query('DELETE FROM workflows WHERE id = $1', [id])).rowCount);
    if (!ok) return reply.code(404).send({ error: 'No existe' });
    await shield.audit(req.user.workspaceId, req.user.id, 'workflow.deleted', `workflow:${id}`);
    return { ok: true };
  });

  // ---------- ejecuciones ----------
  app.post('/v1/workflows/:id/runs', { preHandler: [auth, requireRole('operator')] }, async (req, reply) => {
    const { id } = IdParam.parse(req.params);
    const { input } = z.object({ input: z.string().max(20000).default('') }).parse(req.body ?? {});
    try {
      const { runId } = await engine.start({ id: req.user.id, email: req.user.email, workspaceId: req.user.workspaceId }, id, input);
      return reply.code(202).send({ runId });
    } catch (err) {
      if (err instanceof GraphError) return reply.code(422).send({ error: 'El flujo no se puede ejecutar', issues: err.issues });
      throw err;
    }
  });

  app.get('/v1/workflows/:id/runs', { preHandler: auth }, (req) => {
    const { id } = IdParam.parse(req.params);
    return withWorkspace(db, req.user.workspaceId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT id, version, status, input, output, error, started_at, finished_at FROM runs
          WHERE workflow_id = $1 ORDER BY started_at DESC LIMIT 30`,
        [id],
      );
      return { runs: rows };
    });
  });

  app.get('/v1/runs/:id', { preHandler: auth }, async (req, reply) => {
    const { id } = IdParam.parse(req.params);
    const run = await withWorkspace(db, req.user.workspaceId, async (tx) => {
      const r = await tx.query(
        'SELECT id, workflow_id, version, status, input, output, error, started_at, finished_at FROM runs WHERE id = $1',
        [id],
      );
      if (!r.rows[0]) return null;
      const steps = await tx.query(
        'SELECT node_id, node_type, status, output, error, ms, started_at, finished_at FROM run_steps WHERE run_id = $1 ORDER BY started_at',
        [id],
      );
      return { ...r.rows[0], steps: steps.rows };
    });
    if (!run) return reply.code(404).send({ error: 'No existe' });
    return run;
  });

  const decide = (approve: boolean) => async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = IdParam.parse(req.params);
    try {
      await engine.resolveApproval({ id: req.user.id, email: req.user.email, workspaceId: req.user.workspaceId }, id, approve);
      return { ok: true };
    } catch (err) {
      if (err instanceof GraphError) return reply.code(409).send({ error: err.message });
      throw err;
    }
  };
  app.post('/v1/runs/:id/approve', { preHandler: [auth, requireRole('admin')] }, decide(true));
  app.post('/v1/runs/:id/reject', { preHandler: [auth, requireRole('admin')] }, decide(false));
}
