import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CreateInstanceBody, roleAtLeast, toExecutionView, type ViewGraph } from '@nodaria/connect-shared';
import { authenticate, requireRole } from '../auth.js';
import { withWorkspace } from '../db.js';
import type { Deps } from '../deps.js';
import { BlockedError, type InstanceRow, type N8nOp } from '../n8n/access.js';
import { N8nError } from '../n8n/client.js';

const InstParam = z.object({ id: z.string().uuid() });
const WfParam = z.object({ instanceId: z.string().uuid(), workflowId: z.string().min(1).max(64) });
const ExecParam = z.object({ instanceId: z.string().uuid(), executionId: z.string().min(1).max(64) });

const slug = (s: string) =>
  s.toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'CLIENTE';

export default async function n8nRoutes(app: FastifyInstance, { db, shield, verifier, n8nAccess, n8nSync }: Deps) {
  const auth = authenticate(verifier);

  const getInstance = (ws: string, id: string) =>
    withWorkspace(db, ws, async (tx) =>
      (await tx.query<InstanceRow>('SELECT id, workspace_id, name, client, base_url, api_key_secret FROM n8n_instances WHERE id = $1', [id])).rows[0],
    );

  /** Traduce errores de n8n y de políticas a respuestas claras. */
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof BlockedError) {
      return reply.code(err.decision === 'deny' ? 403 : 409).send({
        decision: err.decision,
        error: err.decision === 'deny' ? `Bloqueado por política: ${err.message}` : 'Esta acción necesita la aprobación de un administrador',
      });
    }
    if (err instanceof N8nError) {
      const msg = err.message.split('\n')[0].slice(0, 200);
      return reply.code(err.status === 404 ? 404 : 502).send({ error: `n8n: ${msg}` });
    }
    throw err;
  };

  // ---------- instancias ----------
  app.get('/v1/instances', { preHandler: auth }, (req) =>
    withWorkspace(db, req.user.workspaceId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT i.id, i.name, i.client, i.base_url, i.status, i.latency_ms, i.last_error, i.last_sync_at, i.workflows_synced_at,
                (SELECT count(*)::int FROM n8n_workflows w WHERE w.instance_id = i.id AND NOT w.archived) AS workflows,
                (SELECT count(*)::int FROM n8n_workflows w WHERE w.instance_id = i.id AND w.active) AS active_workflows,
                (SELECT count(*)::int FROM n8n_executions e WHERE e.instance_id = i.id AND e.started_at > now() - interval '24 hours') AS executions_24h,
                (SELECT count(*)::int FROM n8n_executions e WHERE e.instance_id = i.id AND e.started_at > now() - interval '24 hours' AND e.status IN ('error','crashed')) AS errors_24h
           FROM n8n_instances i ORDER BY i.client, i.name`,
      );
      return { instances: rows };
    }),
  );

  app.post('/v1/instances', { preHandler: [auth, requireRole('admin')] }, async (req, reply) => {
    const body = CreateInstanceBody.parse(req.body);
    const ws = req.user.workspaceId;
    const secretName = `N8N_${slug(body.client)}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const { ciphertext } = await shield.encrypt(ws, secretName, body.apiKey, req.user.id);
    let inst: InstanceRow & { last_sync_at: null };
    try {
      inst = await withWorkspace(db, ws, async (tx) => {
        await tx.query('INSERT INTO secrets (workspace_id, name, ciphertext, created_by) VALUES ($1,$2,$3,$4)', [ws, secretName, ciphertext, req.user.id]);
        return (
          await tx.query(
            `INSERT INTO n8n_instances (workspace_id, name, client, base_url, api_key_secret, created_by)
             VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, workspace_id, name, client, base_url, api_key_secret, last_sync_at`,
            [ws, body.name, body.client, body.baseUrl, secretName, req.user.id],
          )
        ).rows[0];
      });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') return reply.code(409).send({ error: 'Esa instancia de n8n ya está conectada' });
      throw err;
    }
    await shield.audit(ws, req.user.id, 'n8n.instance.connected', `n8n:${inst.id}`, { name: body.name, client: body.client, url: body.baseUrl });
    const result = await n8nSync.syncInstance(inst, { forceWorkflows: true });
    return { ...inst, status: result?.status, error: result?.error };
  });

  app.delete('/v1/instances/:id', { preHandler: [auth, requireRole('admin')] }, async (req, reply) => {
    const { id } = InstParam.parse(req.params);
    const row = await withWorkspace(db, req.user.workspaceId, async (tx) => {
      const r = (await tx.query<{ api_key_secret: string; name: string }>('DELETE FROM n8n_instances WHERE id = $1 RETURNING api_key_secret, name', [id])).rows[0];
      if (r) await tx.query('DELETE FROM secrets WHERE name = $1', [r.api_key_secret]);
      return r;
    });
    if (!row) return reply.code(404).send({ error: 'No existe' });
    await shield.audit(req.user.workspaceId, req.user.id, 'n8n.instance.removed', `n8n:${id}`, { name: row.name });
    return { ok: true };
  });

  app.post('/v1/instances/:id/sync', { preHandler: [auth, requireRole('operator')] }, async (req, reply) => {
    const { id } = InstParam.parse(req.params);
    const inst = await getInstance(req.user.workspaceId, id);
    if (!inst) return reply.code(404).send({ error: 'No existe' });
    return n8nSync.syncInstance({ ...inst, last_sync_at: new Date() }, { forceWorkflows: true });
  });

  // ---------- workflows ----------
  app.get('/v1/n8n/workflows', { preHandler: auth }, (req) => {
    const q = z.object({ instance: z.string().uuid().optional() }).parse(req.query);
    return withWorkspace(db, req.user.workspaceId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT w.instance_id, i.client, i.name AS instance_name, w.n8n_id, w.name, w.active, w.tags, w.triggers,
                jsonb_array_length(w.agents) AS agent_count,
                (jsonb_array_length(w.mcp->'exposes') > 0) AS exposes_mcp,
                (jsonb_array_length(w.mcp->'consumes') > 0) AS consumes_mcp,
                jsonb_array_length(w.graph->'nodes') AS node_count,
                last.status AS last_status, last.started_at AS last_started_at,
                (SELECT count(*)::int FROM n8n_executions e WHERE e.instance_id = w.instance_id AND e.workflow_n8n_id = w.n8n_id
                   AND e.started_at > now() - interval '24 hours') AS executions_24h,
                (SELECT count(*)::int FROM n8n_executions e WHERE e.instance_id = w.instance_id AND e.workflow_n8n_id = w.n8n_id
                   AND e.started_at > now() - interval '24 hours' AND e.status IN ('error','crashed')) AS errors_24h
           FROM n8n_workflows w JOIN n8n_instances i ON i.id = w.instance_id
           LEFT JOIN LATERAL (SELECT status, started_at FROM n8n_executions e WHERE e.instance_id = w.instance_id
                               AND e.workflow_n8n_id = w.n8n_id ORDER BY started_at DESC NULLS LAST LIMIT 1) last ON true
          WHERE NOT w.archived AND ($1::uuid IS NULL OR w.instance_id = $1)
          ORDER BY i.client, w.active DESC, w.name`,
        [q.instance ?? null],
      );
      return { workflows: rows };
    });
  });

  app.get('/v1/n8n/workflows/:instanceId/:workflowId', { preHandler: auth }, async (req, reply) => {
    const { instanceId, workflowId } = WfParam.parse(req.params);
    const wf = await withWorkspace(db, req.user.workspaceId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT w.*, i.client, i.name AS instance_name, i.base_url FROM n8n_workflows w JOIN n8n_instances i ON i.id = w.instance_id
          WHERE w.instance_id = $1 AND w.n8n_id = $2`,
        [instanceId, workflowId],
      );
      if (!rows[0]) return null;
      const ex = await tx.query(
        `SELECT n8n_id AS id, status, mode, started_at, stopped_at, ms FROM n8n_executions
          WHERE instance_id = $1 AND workflow_n8n_id = $2 ORDER BY started_at DESC NULLS LAST LIMIT 30`,
        [instanceId, workflowId],
      );
      const { base_url, ...rest } = rows[0];
      return { ...rest, editor_url: `${base_url}/workflow/${encodeURIComponent(workflowId)}`, executions: ex.rows };
    });
    if (!wf) return reply.code(404).send({ error: 'No existe' });
    return wf;
  });

  // ---------- ejecuciones ----------
  app.get('/v1/n8n/executions', { preHandler: auth }, (req) => {
    const q = z
      .object({ instance: z.string().uuid().optional(), status: z.string().max(20).optional(), limit: z.coerce.number().min(1).max(200).default(100) })
      .parse(req.query);
    return withWorkspace(db, req.user.workspaceId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT e.instance_id, i.client, e.n8n_id AS id, e.workflow_n8n_id AS workflow_id, coalesce(w.name, 'Workflow ' || e.workflow_n8n_id) AS workflow_name,
                e.status, e.mode, e.started_at, e.stopped_at, e.ms
           FROM n8n_executions e JOIN n8n_instances i ON i.id = e.instance_id
           LEFT JOIN n8n_workflows w ON w.instance_id = e.instance_id AND w.n8n_id = e.workflow_n8n_id
          WHERE ($1::uuid IS NULL OR e.instance_id = $1) AND ($2::text IS NULL OR e.status = $2)
          ORDER BY e.started_at DESC NULLS LAST LIMIT $3`,
        [q.instance ?? null, q.status ?? null, q.limit],
      );
      return { executions: rows };
    });
  });

  /** Detalle nodo a nodo de una ejecución, leído en el momento de n8n. Solo estados y tiempos: nunca los datos. */
  app.get('/v1/n8n/executions/:instanceId/:executionId', { preHandler: auth }, async (req, reply) => {
    const { instanceId, executionId } = ExecParam.parse(req.params);
    const inst = await getInstance(req.user.workspaceId, instanceId);
    if (!inst) return reply.code(404).send({ error: 'No existe' });
    try {
      const exec = await n8nAccess.with(inst, 'execution.read', { execution: executionId }, { actor: req.user.id, quiet: true }, (c) =>
        c.getExecution(executionId),
      );
      const graph = await withWorkspace(db, req.user.workspaceId, async (tx) =>
        (await tx.query<{ graph: ViewGraph }>('SELECT graph FROM n8n_workflows WHERE instance_id = $1 AND n8n_id = $2', [instanceId, String(exec.workflowId)])).rows[0]
          ?.graph,
      );
      return toExecutionView(exec, graph ?? { nodes: [], edges: [] });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---------- acciones (escritura: pasan por políticas y quedan auditadas) ----------
  const action =
    (op: N8nOp, kind: 'workflow' | 'execution') =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      const p =
        kind === 'workflow'
          ? (({ instanceId, workflowId }) => ({ instanceId, target: workflowId }))(WfParam.parse(req.params))
          : (({ instanceId, executionId }) => ({ instanceId, target: executionId }))(ExecParam.parse(req.params));
      const inst = await getInstance(req.user.workspaceId, p.instanceId);
      if (!inst) return reply.code(404).send({ error: 'No existe' });
      try {
        // Un administrador que pulsa el botón en el panel ES la aprobación humana.
        const approvedBy = roleAtLeast(req.user.role, 'admin') ? req.user.email : null;
        const out = await n8nAccess.with(inst, op, { [kind]: p.target }, { actor: req.user.id, approvedBy }, (c): Promise<unknown> =>
          op === 'workflow.activate'
            ? c.activate(p.target)
            : op === 'workflow.deactivate'
              ? c.deactivate(p.target)
              : op === 'execution.retry'
                ? c.retry(p.target)
                : c.stop(p.target),
        );
        void n8nSync.syncInstance({ ...inst, last_sync_at: new Date() }, { forceWorkflows: kind === 'workflow' });
        // Nunca se reenvía la respuesta de n8n tal cual: puede incluir datos de la ejecución.
        const r = (out ?? {}) as { id?: string | number; active?: boolean; status?: string };
        return { ok: true, result: { id: r.id === undefined ? null : String(r.id), active: r.active ?? null, status: r.status ?? null } };
      } catch (err) {
        return fail(reply, err);
      }
    };

  const op = { preHandler: [auth, requireRole('operator')] };
  app.post('/v1/n8n/workflows/:instanceId/:workflowId/activate', op, action('workflow.activate', 'workflow'));
  app.post('/v1/n8n/workflows/:instanceId/:workflowId/deactivate', op, action('workflow.deactivate', 'workflow'));
  app.post('/v1/n8n/executions/:instanceId/:executionId/retry', op, action('execution.retry', 'execution'));
  app.post('/v1/n8n/executions/:instanceId/:executionId/stop', op, action('execution.stop', 'execution'));

  // ---------- agentes ----------
  app.get('/v1/agents', { preHandler: auth }, (req) =>
    withWorkspace(db, req.user.workspaceId, async (tx) => {
      const { rows } = await tx.query(
        `SELECT w.instance_id, i.client, w.n8n_id AS workflow_id, w.name AS workflow_name, w.active, a AS agent,
                last.status AS last_status, last.started_at AS last_started_at
           FROM n8n_workflows w JOIN n8n_instances i ON i.id = w.instance_id
           CROSS JOIN LATERAL jsonb_array_elements(w.agents) a
           LEFT JOIN LATERAL (SELECT status, started_at FROM n8n_executions e WHERE e.instance_id = w.instance_id
                               AND e.workflow_n8n_id = w.n8n_id ORDER BY started_at DESC NULLS LAST LIMIT 1) last ON true
          WHERE NOT w.archived ORDER BY i.client, w.name`,
      );
      const mcp = await tx.query(
        `SELECT w.instance_id, i.client, w.n8n_id AS workflow_id, w.name AS workflow_name, w.active, x AS exposes
           FROM n8n_workflows w JOIN n8n_instances i ON i.id = w.instance_id
           CROSS JOIN LATERAL jsonb_array_elements(w.mcp->'exposes') x
          WHERE NOT w.archived ORDER BY i.client, w.name`,
      );
      return { agents: rows, mcpServers: mcp.rows };
    }),
  );

  // ---------- panel ----------
  app.get('/v1/overview', { preHandler: auth }, (req) =>
    withWorkspace(db, req.user.workspaceId, async (tx) => {
      const totals = (
        await tx.query(
          `SELECT (SELECT count(*)::int FROM n8n_instances) AS instances,
                  (SELECT count(*)::int FROM n8n_instances WHERE status = 'online') AS instances_online,
                  (SELECT count(*)::int FROM n8n_workflows WHERE NOT archived) AS workflows,
                  (SELECT count(*)::int FROM n8n_workflows WHERE active) AS active_workflows,
                  (SELECT coalesce(sum(jsonb_array_length(agents)),0)::int FROM n8n_workflows WHERE NOT archived) AS agents,
                  (SELECT count(*)::int FROM n8n_executions WHERE started_at > now() - interval '24 hours') AS executions_24h,
                  (SELECT count(*)::int FROM n8n_executions WHERE started_at > now() - interval '24 hours' AND status IN ('error','crashed')) AS errors_24h,
                  (SELECT count(*)::int FROM n8n_executions WHERE status IN ('running','waiting','new')) AS running,
                  (SELECT count(*)::int FROM monitors WHERE NOT paused) AS monitors,
                  (SELECT count(*)::int FROM monitors WHERE NOT paused AND status IN ('up','degraded')) AS monitors_up,
                  (SELECT count(*)::int FROM incidents WHERE status <> 'resolved') AS incidents_open,
                  (SELECT count(*)::int FROM incidents WHERE status <> 'resolved' AND severity = 'critical') AS incidents_critical,
                  (SELECT count(*)::int FROM signal_events WHERE at > now() - interval '24 hours') AS signals_24h,
                  (SELECT round(coalesce(sum(d.ok * v.minutes_per_run), 0) / 60.0, 1)::float FROM n8n_daily_stats d
                     JOIN workflow_value v ON v.instance_id = d.instance_id AND v.workflow_id = d.workflow_id
                    WHERE d.day >= date_trunc('month', now())::date) AS hours_saved_month,
                  (SELECT round(coalesce(sum(ai_cost), 0), 2)::float FROM n8n_daily_stats WHERE day >= date_trunc('month', now())::date) AS ai_cost_month,
                  (SELECT hourly_rate::float FROM workspaces WHERE id = current_setting('app.workspace_id')::uuid) AS hourly_rate`,
        )
      ).rows[0];
      const failures = (
        await tx.query(
          `SELECT e.instance_id, i.client, e.n8n_id AS id, e.workflow_n8n_id AS workflow_id, coalesce(w.name, 'Workflow ' || e.workflow_n8n_id) AS workflow_name,
                  e.status, e.started_at
             FROM n8n_executions e JOIN n8n_instances i ON i.id = e.instance_id
             LEFT JOIN n8n_workflows w ON w.instance_id = e.instance_id AND w.n8n_id = e.workflow_n8n_id
            WHERE e.status IN ('error','crashed') ORDER BY e.started_at DESC LIMIT 8`,
        )
      ).rows;
      const hourly = (
        await tx.query(
          `SELECT (extract(epoch FROM date_trunc('hour', started_at)) * 1000)::bigint::text AS hour_ms,
                  count(*) FILTER (WHERE status = 'success')::int AS ok,
                  count(*) FILTER (WHERE status IN ('error','crashed'))::int AS error
             FROM n8n_executions WHERE started_at > now() - interval '24 hours'
            GROUP BY 1 ORDER BY 1`,
        )
      ).rows;
      return { totals, failures, hourly };
    }),
  );
}
