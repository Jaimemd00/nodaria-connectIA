/**
 * Sincronización con las instancias de n8n.
 *
 * Cada pocos segundos lee las últimas ejecuciones de cada instancia y emite en vivo las nuevas
 * y las que cambian de estado. Los workflows se releen con menos frecuencia (o al pedirlo).
 * Las lecturas van por Shield como cualquier acceso, pero en modo "silencioso" para no llenar
 * la auditoría con una entrada cada pocos segundos.
 */
import {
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
        error: null,
        isNew,
        at: now(),
      });
    }
  }
}
