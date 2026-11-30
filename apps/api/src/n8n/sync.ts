/**
 * Sincronización con las instancias de n8n.
 *
 * Cada pocos segundos lee las últimas ejecuciones de cada instancia y emite en vivo las nuevas
 * y las que cambian de estado. Los workflows se releen con menos frecuencia (o al pedirlo).
 * Las lecturas van por Shield como cualquier acceso, pero en modo "silencioso" para no llenar
 * la auditoría con una entrada cada pocos segundos.
 */
import {
  aiCost,
  DEFAULT_AI_PRICES,
  extractTokenUsage,
  failureSummary,
  type AiPrice,
  type ViewGraph,
  describeAgents,
  describeMcp,
  executionMs,
  toViewGraph,
  triggerTypes,
  type InstanceStatus,
  type N8nExecution,
  type N8nWorkflow,
} from '@nodaria/connect-shared';
import type { FastifyBaseLogger } from 'fastify';
import { withWorkspace, type Db } from '../db.js';
import { now, type EventBus } from '../events.js';
import { BlockedError, type InstanceRow, type N8nAccess } from './access.js';
import { N8nError } from './client.js';

const KEEP_EXECUTIONS = 1000;

const FAILED = new Set(['error', 'crashed']);
const FINISHED = new Set(['success', 'error', 'crashed', 'canceled']);

export class N8nSync {
  private timer: NodeJS.Timeout | null = null;
  private busy = new Set<string>();
  private lastWorkflowSync = new Map<string, number>();

  constructor(
    private db: Db,
    private access: N8nAccess,
    private bus: EventBus,
    private log: FastifyBaseLogger,
    private intervalMs: number,
    private workflowsEveryMs: number,
  ) {}

  start() {
    const tick = async () => {
      const { rows } = await this.db.query<InstanceRow & { last_sync_at: Date | null }>(
        'SELECT id, workspace_id, name, client, base_url, api_key_secret, last_sync_at FROM n8n_instances',
      );
      await Promise.all(rows.map((r) => this.syncInstance(r).catch((err) => this.log.warn({ err }, 'sync'))));
    };
    this.timer = setInterval(() => void tick(), this.intervalMs);
    void tick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Sincroniza una instancia. `forceWorkflows` relee también los workflows. */
  async syncInstance(inst: InstanceRow & { last_sync_at?: Date | null }, opts: { forceWorkflows?: boolean } = {}) {
    if (this.busy.has(inst.id)) return;
    this.busy.add(inst.id);
    const t0 = performance.now();
    let status: InstanceStatus = 'online';
    let error: string | null = null;
    let wfSynced = false;
    try {
      const firstSync = !inst.last_sync_at;
      const due = Date.now() - (this.lastWorkflowSync.get(inst.id) ?? 0) > this.workflowsEveryMs;
      await this.access.with(inst, 'sync', {}, { actor: 'system:sync', quiet: true }, async (c) => {
        if (opts.forceWorkflows || firstSync || due) {
          const wfs = await c.listWorkflows();
          await this.storeWorkflows(inst, wfs);
          this.lastWorkflowSync.set(inst.id, Date.now());
          wfSynced = true;
          this.bus.publish(inst.workspace_id, { type: 'workflows.synced', instanceId: inst.id, count: wfs.length, at: now() });
        }
        const page = await c.listExecutions({ limit: 50 });
        await this.storeExecutions(inst, page.data, firstSync);
      });
    } catch (err) {
      if (err instanceof N8nError) {
        status = err.status === 401 || err.status === 403 ? 'unauthorized' : 'offline';
        error = err.message;
      } else if (err instanceof BlockedError) {
        status = 'unknown';
        error = `Bloqueado por política: ${err.message}`;
      } else {
        status = 'offline';
        error = (err as Error).message;
      }
    } finally {
      this.busy.delete(inst.id);
    }
    const latency = Math.round(performance.now() - t0);
    await withWorkspace(this.db, inst.workspace_id, (tx) =>
      tx.query(
        `UPDATE n8n_instances SET status = $2, last_error = $3, latency_ms = $4,
                last_sync_at = CASE WHEN $2 = 'online' THEN now() ELSE last_sync_at END,
                workflows_synced_at = CASE WHEN $5 THEN now() ELSE workflows_synced_at END
          WHERE id = $1`,
        [inst.id, status, error, status === 'online' ? latency : null, wfSynced],
      ),
    );
    this.bus.publish(inst.workspace_id, { type: 'instance.health', instanceId: inst.id, status, latencyMs: latency, error: error ?? undefined, at: now() });
    return { status, error };
  }

  private async storeWorkflows(inst: InstanceRow, wfs: N8nWorkflow[]) {
    await withWorkspace(this.db, inst.workspace_id, async (tx) => {
      for (const wf of wfs) {
        await tx.query(
          `INSERT INTO n8n_workflows (instance_id, workspace_id, n8n_id, name, active, archived, tags, triggers, graph, agents, mcp, n8n_updated_at, synced_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, now())
           ON CONFLICT (instance_id, n8n_id) DO UPDATE SET name = excluded.name, active = excluded.active, archived = excluded.archived,
             tags = excluded.tags, triggers = excluded.triggers, graph = excluded.graph, agents = excluded.agents, mcp = excluded.mcp,
             n8n_updated_at = excluded.n8n_updated_at, synced_at = now()`,
          [
            inst.id,
            inst.workspace_id,
            wf.id,
            wf.name,
            wf.active,
            Boolean(wf.isArchived),
            (wf.tags ?? []).map((t) => t.name),
            triggerTypes(wf),
            JSON.stringify(toViewGraph(wf)),
            JSON.stringify(describeAgents(wf)),
            JSON.stringify(describeMcp(wf)),
            wf.updatedAt ?? null,
          ],
        );
      }
      await tx.query('DELETE FROM n8n_workflows WHERE instance_id = $1 AND NOT (n8n_id = ANY($2))', [inst.id, wfs.map((w) => w.id)]);
    });
  }

  private async storeExecutions(inst: InstanceRow, execs: N8nExecution[], silent: boolean) {
    if (!execs.length) return;
    const changed = await withWorkspace(this.db, inst.workspace_id, async (tx) => {
      const ids = execs.map((e) => String(e.id));
      const prev = new Map(
        (
          await tx.query<{ n8n_id: string; status: string }>(
            'SELECT n8n_id, status FROM n8n_executions WHERE instance_id = $1 AND n8n_id = ANY($2)',
            [inst.id, ids],
          )
        ).rows.map((r) => [r.n8n_id, r.status]),
      );
      const names = new Map(
        (
          await tx.query<{ n8n_id: string; name: string }>(
            'SELECT n8n_id, name FROM n8n_workflows WHERE instance_id = $1',
            [inst.id],
          )
        ).rows.map((r) => [r.n8n_id, r.name]),
      );
      const out: { e: N8nExecution; isNew: boolean; name: string }[] = [];
      for (const e of execs) {
        const id = String(e.id);
        const before = prev.get(id);
        if (before === e.status) continue;
        await tx.query(
          `INSERT INTO n8n_executions (instance_id, workspace_id, n8n_id, workflow_n8n_id, status, mode, started_at, stopped_at, ms, retry_of, synced_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now())
           ON CONFLICT (instance_id, n8n_id) DO UPDATE SET status = excluded.status, stopped_at = excluded.stopped_at,
             ms = excluded.ms, synced_at = now()`,
          [inst.id, inst.workspace_id, id, String(e.workflowId), e.status, e.mode ?? null, e.startedAt ?? null, e.stoppedAt ?? null, executionMs(e), e.retryOf ?? null],
        );
        // La primera vez que una ejecución termina, cuenta en las estadísticas del día.
        if (FINISHED.has(e.status) && !FINISHED.has(before ?? '') && e.startedAt) {
          const ok = e.status === 'success' ? 1 : 0;
          const err = FAILED.has(e.status) ? 1 : 0;
          await tx.query(
            `INSERT INTO n8n_daily_stats (instance_id, workspace_id, workflow_id, day, runs, ok, errors, ms_sum)
             SELECT $1, $2, $3, ($4::timestamptz AT TIME ZONE w.timezone)::date, 1, $5, $6, $7 FROM workspaces w WHERE w.id = $2
             ON CONFLICT (instance_id, workflow_id, day) DO UPDATE SET runs = n8n_daily_stats.runs + 1, ok = n8n_daily_stats.ok + $5,
               errors = n8n_daily_stats.errors + $6, ms_sum = n8n_daily_stats.ms_sum + $7`,
            [inst.id, inst.workspace_id, String(e.workflowId), e.startedAt, ok, err, executionMs(e) ?? 0],
          );
        }
        out.push({ e, isNew: before === undefined, name: names.get(String(e.workflowId)) ?? `Workflow ${e.workflowId}` });
      }
      await tx.query(
        `DELETE FROM n8n_executions WHERE instance_id = $1 AND n8n_id IN (
           SELECT n8n_id FROM n8n_executions WHERE instance_id = $1 ORDER BY started_at DESC NULLS LAST OFFSET $2)`,
        [inst.id, KEEP_EXECUTIONS],
      );
      return out;
    });
    if (silent) return; // primera sincronización: el histórico no es "en vivo"
    // Antes de avisar de un fallo, se averigua en qué nodo y por qué (una línea, sin datos).
    const errors = new Map<string, string | null>();
    for (const { e } of changed.filter((c) => FAILED.has(c.e.status)).slice(0, 5)) {
      errors.set(String(e.id), await this.enrich(inst, String(e.id), String(e.workflowId)).catch(() => null));
    }
    for (const { e, isNew, name } of changed.reverse()) {
      this.bus.publish(inst.workspace_id, {
        type: 'execution.updated',
        instanceId: inst.id,
        client: inst.client,
        workflowId: String(e.workflowId),
        workflowName: name,
        executionId: String(e.id),
        status: e.status,
        mode: e.mode ?? null,
        startedAt: e.startedAt ?? null,
        ms: executionMs(e),
        error: errors.get(String(e.id)) ?? null,
        isNew,
        at: now(),
      });
    }
    // Coste de IA: las ejecuciones terminadas de workflows con agentes se leen (solo tokens) en segundo plano.
    const agentic = await withWorkspace(this.db, inst.workspace_id, (tx) =>
      tx.query<{ n8n_id: string }>("SELECT n8n_id FROM n8n_workflows WHERE instance_id = $1 AND jsonb_array_length(agents) > 0", [inst.id]),
    );
    const withAgents = new Set(agentic.rows.map((r) => r.n8n_id));
    const pending = changed.filter((c) => FINISHED.has(c.e.status) && withAgents.has(String(c.e.workflowId)) && !errors.has(String(c.e.id)));
    for (const { e } of pending.slice(0, 5)) void this.enrich(inst, String(e.id), String(e.workflowId)).catch(() => {});
  }

  /**
   * Lee el detalle de una ejecución (en silencio) y guarda solo: el resumen del fallo y los tokens/coste de IA.
   * Devuelve el resumen del fallo, si lo hay.
   */
  async enrich(inst: InstanceRow, executionId: string, workflowId: string): Promise<string | null> {
    const exec = await this.access.with(inst, 'execution.read', { execution: executionId }, { actor: 'connect-sync', quiet: true }, (c) =>
      c.getExecution(executionId),
    );
    const meta = await withWorkspace(this.db, inst.workspace_id, (tx) =>
      tx.query<{ graph: ViewGraph; ai_prices: AiPrice[] | null }>(
        `SELECT w.graph, ws.ai_prices FROM n8n_workflows w JOIN workspaces ws ON ws.id = w.workspace_id
          WHERE w.instance_id = $1 AND w.n8n_id = $2`,
        [inst.id, workflowId],
      ),
    );
    const graph = meta.rows[0]?.graph ?? { nodes: [], edges: [] };
    const usage = extractTokenUsage(exec, graph);
    const summary = failureSummary(exec);
    const cost = usage ? aiCost(usage, meta.rows[0]?.ai_prices ?? DEFAULT_AI_PRICES) : null;
    await withWorkspace(this.db, inst.workspace_id, async (tx) => {
      const { rows } = await tx.query<{ started_at: Date | null }>(
        `UPDATE n8n_executions SET error_summary = $3, tokens_in = $4, tokens_out = $5, ai_model = $6, ai_cost = $7, enriched = true
          WHERE instance_id = $1 AND n8n_id = $2 AND NOT enriched RETURNING started_at`,
        [inst.id, executionId, summary, usage?.tokensIn ?? null, usage?.tokensOut ?? null, usage?.model ?? null, cost],
      );
      // Los tokens se suman al día una sola vez (el UPDATE solo devuelve fila si no estaba enriquecida).
      if (usage && rows[0]?.started_at) {
        await tx.query(
          `UPDATE n8n_daily_stats d SET tokens_in = d.tokens_in + $4, tokens_out = d.tokens_out + $5, ai_cost = d.ai_cost + $6
             FROM workspaces w WHERE w.id = d.workspace_id AND d.instance_id = $1 AND d.workflow_id = $2
              AND d.day = ($3::timestamptz AT TIME ZONE w.timezone)::date`,
          [inst.id, workflowId, rows[0].started_at, usage.tokensIn, usage.tokensOut, cost ?? 0],
        );
      }
    });
    return summary;
  }
}
