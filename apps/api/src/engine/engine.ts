/**
 * Motor de flujos v0 (F0).
 *
 * Recorre el grafo desde el nodo de inicio, en anchura, ejecutando cada nodo una vez.
 * Emite eventos en vivo en cada cambio de estado y guarda cada paso en run_steps.
 * Si una herramienta necesita aprobación, la ejecución se pausa con su estado guardado
 * y se reanuda desde ese nodo cuando alguien aprueba.
 *
 * Pendiente para F1: colas BullMQ en workers aparte, bucles, ramas en paralelo y uniones.
 */
import {
  AgentData,
  ConditionData,
  McpToolData,
  OutputData,
  renderTemplate,
  validateGraph,
  type GraphEdge,
  type GraphNode,
  type LiveEvent,
  type RunStatus,
  type TemplateContext,
  type WorkflowGraph,
} from '@nodaria/connect-shared';
import type { Config } from '../config.js';
import { withWorkspace, type Db } from '../db.js';
import { now, type EventBus } from '../events.js';
import { resultToText, type McpGateway, type Risk, type ServerRow } from '../mcp/gateway.js';
import type { ShieldClient } from '../shield.js';

export interface Actor {
  id: string;
  email: string;
  workspaceId: string;
}

interface RunState {
  ctx: TemplateContext;
  queue: string[];
  visited: string[];
  pendingNodeId?: string;
}

type StepOutcome =
  | { kind: 'ok'; text: string; json?: unknown; branch?: boolean }
  | { kind: 'blocked'; decision: 'ask' | 'deny'; reason: string; tool: string };

export class GraphError extends Error {
  constructor(public issues: { nodeId?: string; message: string }[]) {
    super(issues.map((i) => i.message).join('; '));
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const preview = (s: string, n = 280) => (s.length > n ? `${s.slice(0, n)}…` : s);

export class Engine {
  constructor(
    private db: Db,
    private gateway: McpGateway,
    private bus: EventBus,
    private shield: ShieldClient,
    private config: Config,
  ) {}

  private emit(ws: string, e: LiveEvent) {
    this.bus.publish(ws, e);
  }

  /** Arranca una ejecución y devuelve su id enseguida; el trabajo sigue en segundo plano. */
  async start(actor: Actor, workflowId: string, input: string): Promise<{ runId: string; done: Promise<void> }> {
    const ws = actor.workspaceId;
    const { graph, version } = await withWorkspace(this.db, ws, async (tx) => {
      const { rows } = await tx.query<{ graph: WorkflowGraph; version: number }>(
        `SELECT v.graph, v.version FROM workflows w JOIN workflow_versions v
           ON v.workflow_id = w.id AND v.version = w.current_version WHERE w.id = $1`,
        [workflowId],
      );
      if (!rows[0]) throw new GraphError([{ message: 'El flujo no existe o no tiene ninguna versión guardada' }]);
      return rows[0];
    });
    const issues = validateGraph(graph, { forRun: true });
    if (issues.length) throw new GraphError(issues);

    const trigger = graph.nodes.find((n) => n.type === 'trigger')!;
    const state: RunState = {
      ctx: { input, steps: {}, last: { text: input } },
      queue: [trigger.id],
      visited: [],
    };
    const runId = await withWorkspace(this.db, ws, async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO runs (workspace_id, workflow_id, version, status, input, started_by, context)
         VALUES ($1,$2,$3,'running',$4,$5,$6) RETURNING id`,
        [ws, workflowId, version, input, actor.id, state],
      );
      return rows[0].id;
    });
    await this.shield.audit(ws, actor.id, 'run.started', `workflow:${workflowId}`, { run: runId, version }).catch(() => {});
    this.emit(ws, { type: 'run.started', runId, workflowId, at: now() });
    const done = this.drive(actor, runId, workflowId, graph, state, Date.now());
    return { runId, done };
  }

  /** Reanuda una ejecución pausada por aprobación. */
  async resolveApproval(actor: Actor, runId: string, approve: boolean): Promise<{ done: Promise<void> }> {
    const ws = actor.workspaceId;
    const run = await withWorkspace(this.db, ws, async (tx) => {
      const { rows } = await tx.query<{ workflow_id: string; version: number; status: string; context: RunState; started_at: Date }>(
        'SELECT workflow_id, version, status, context, started_at FROM runs WHERE id = $1 FOR UPDATE',
        [runId],
      );
      const r = rows[0];
      if (!r) throw new GraphError([{ message: 'La ejecución no existe' }]);
      if (r.status !== 'paused' || !r.context?.pendingNodeId) throw new GraphError([{ message: 'La ejecución no está esperando aprobación' }]);
      await tx.query("UPDATE runs SET status = 'running' WHERE id = $1", [runId]);
      const g = await tx.query<{ graph: WorkflowGraph }>(
        'SELECT graph FROM workflow_versions WHERE workflow_id = $1 AND version = $2',
        [r.workflow_id, r.version],
      );
      return { ...r, graph: g.rows[0].graph };
    });
    const nodeId = run.context.pendingNodeId!;
    await this.shield
      .audit(ws, actor.id, approve ? 'approval.granted' : 'approval.rejected', `run:${runId}`, { node: nodeId })
      .catch(() => {});

    if (!approve) {
      await this.finishStep(ws, runId, nodeId, 'error', undefined, `Rechazado por ${actor.email}`);
      this.emit(ws, { type: 'step.failed', runId, nodeId, error: `Rechazado por ${actor.email}`, at: now() });
      await this.finishRun(ws, runId, 'error', run.started_at.getTime(), undefined, 'Aprobación rechazada');
      return { done: Promise.resolve() };
    }
    const state: RunState = { ...run.context, pendingNodeId: undefined };
    state.queue = [nodeId, ...state.queue];
    state.visited = state.visited.filter((v) => v !== nodeId);
    const done = this.drive(actor, runId, run.workflow_id, run.graph, state, run.started_at.getTime(), {
      nodeId,
      by: actor.email,
    });
    return { done };
  }

  private async drive(
    actor: Actor,
    runId: string,
    workflowId: string,
    graph: WorkflowGraph,
    state: RunState,
    startedAt: number,
    approval?: { nodeId: string; by: string },
  ): Promise<void> {
    const ws = actor.workspaceId;
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const outgoing = (id: string) => graph.edges.filter((e) => e.source === id);

    try {
      while (state.queue.length) {
        const nodeId = state.queue.shift()!;
        if (state.visited.includes(nodeId)) continue;
        const node = byId.get(nodeId);
        if (!node) continue;
        state.visited.push(nodeId);

        const t0 = Date.now();
        this.emit(ws, { type: 'step.started', runId, nodeId, at: now() });
        const stepId = await this.beginStep(ws, runId, node);

        let outcome: StepOutcome;
        try {
          outcome = await this.execute(node, state.ctx, {
            actor,
            runId,
            stepId,
            workflowId,
            approvedBy: approval?.nodeId === nodeId ? approval.by : null,
          });
        } catch (err) {
          const msg = (err as Error).message;
          await this.finishStep(ws, runId, nodeId, 'error', undefined, msg, Date.now() - t0);
          this.emit(ws, { type: 'step.failed', runId, nodeId, error: msg, at: now() });
          await this.finishRun(ws, runId, 'error', startedAt, undefined, msg, state);
          return;
        }

        const wait = this.config.MIN_STEP_MS - (Date.now() - t0);
        if (wait > 0) await sleep(wait);

        if (outcome.kind === 'blocked') {
          if (outcome.decision === 'deny') {
            const msg = `Denegado por la política: ${outcome.reason}`;
            await this.finishStep(ws, runId, nodeId, 'error', undefined, msg, Date.now() - t0);
            this.emit(ws, { type: 'step.failed', runId, nodeId, error: msg, at: now() });
            await this.finishRun(ws, runId, 'error', startedAt, undefined, msg, state);
            return;
          }
          await this.finishStep(ws, runId, nodeId, 'waiting', undefined, undefined, Date.now() - t0);
          this.emit(ws, { type: 'approval.requested', runId, nodeId, tool: outcome.tool, reason: outcome.reason, at: now() });
          state.pendingNodeId = nodeId;
          await this.finishRun(ws, runId, 'paused', startedAt, undefined, undefined, state);
          return;
        }

        state.ctx.steps[nodeId] = { text: outcome.text, json: outcome.json };
        state.ctx.last = { text: outcome.text, json: outcome.json };
        const edges: GraphEdge[] =
          node.type === 'condition'
            ? outgoing(nodeId).filter((e) => e.sourceHandle === String(outcome.branch))
            : outgoing(nodeId);
        await this.finishStep(ws, runId, nodeId, 'ok', { text: outcome.text, json: outcome.json }, undefined, Date.now() - t0);
        this.emit(ws, {
          type: 'step.finished',
          runId,
          nodeId,
          status: 'ok',
          preview: preview(outcome.text),
          edgeIds: edges.map((e) => e.id),
          at: now(),
        });
        for (const e of edges) state.queue.push(e.target);
      }
      const outputNode = [...state.visited].reverse().map((id) => byId.get(id)).find((n) => n?.type === 'output');
      const output = outputNode ? state.ctx.steps[outputNode.id]?.text : state.ctx.last.text;
      await this.finishRun(ws, runId, 'ok', startedAt, output, undefined, state);
    } catch (err) {
      await this.finishRun(ws, runId, 'error', startedAt, undefined, (err as Error).message, state).catch(() => {});
    }
  }

  private async execute(
    node: GraphNode,
    ctx: TemplateContext,
    call: { actor: Actor; runId: string; stepId: string; workflowId: string; approvedBy: string | null },
  ): Promise<StepOutcome> {
    const ws = call.actor.workspaceId;
    switch (node.type) {
      case 'trigger':
        return { kind: 'ok', text: ctx.input };

      case 'mcp_tool': {
        const d = McpToolData.parse(node.data);
        const { server, risk } = await withWorkspace(this.db, ws, async (tx) => {
          const s = await tx.query<ServerRow>('SELECT id, workspace_id, name, url, auth_secret FROM mcp_servers WHERE id = $1', [d.serverId]);
          if (!s.rows[0]) throw new Error('El servidor MCP de este nodo ya no existe');
          const t = await tx.query<{ risk: Risk }>('SELECT risk FROM tools WHERE server_id = $1 AND name = $2', [d.serverId, d.tool]);
          return { server: s.rows[0], risk: t.rows[0]?.risk ?? 'unknown' };
        });
        const args = renderTemplate(d.args, ctx) as Record<string, unknown>;
        this.emit(ws, { type: 'tool.called', runId: call.runId, nodeId: node.id, serverId: server.id, tool: d.tool!, at: now() });
        const res = await this.gateway.callTool(server, d.tool!, args, risk, {
          actor: call.actor.id,
          runId: call.runId,
          stepId: call.stepId,
          workflowId: call.workflowId,
          approvedBy: call.approvedBy,
        });
        if (res.status === 'blocked') return { kind: 'blocked', decision: res.decision, reason: res.reason, tool: d.tool! };
        const out = resultToText(res.value);
        this.emit(ws, { type: 'tool.result', runId: call.runId, nodeId: node.id, ms: res.ms, preview: preview(out.text), at: now() });
        if (out.isError) throw new Error(`La herramienta devolvió un error: ${preview(out.text)}`);
        return { kind: 'ok', text: out.text, json: out.json };
      }

      case 'agent': {
        const d = AgentData.parse(node.data);
        const prompt = String(renderTemplate(d.prompt, ctx));
        const system = String(renderTemplate(d.instructions, ctx));
        if (!this.config.ANTHROPIC_API_KEY) {
          return { kind: 'ok', text: `[Simulado: falta ANTHROPIC_API_KEY] Respuesta a: ${preview(prompt, 200)}` };
        }
        const { default: Anthropic } = await import('@anthropic-ai/sdk');
        const client = new Anthropic({ apiKey: this.config.ANTHROPIC_API_KEY });
        const msg = await client.messages.create({
          model: d.model || this.config.ANTHROPIC_MODEL,
          max_tokens: 1024,
          system,
          messages: [{ role: 'user', content: prompt }],
        });
        const text = msg.content
          .map((b) => (b.type === 'text' ? b.text : ''))
          .join('')
          .trim();
        return { kind: 'ok', text };
      }

      case 'condition': {
        const d = ConditionData.parse(node.data);
        const value = String(renderTemplate(d.value, ctx));
        const compare = String(renderTemplate(d.compare, ctx));
        const result =
          d.operator === 'equals'
            ? value.trim().toLowerCase() === compare.trim().toLowerCase()
            : d.operator === 'not_empty'
              ? value.trim().length > 0
              : value.toLowerCase().includes(compare.toLowerCase());
        return { kind: 'ok', text: result ? 'sí' : 'no', branch: result };
      }

      case 'output': {
        const d = OutputData.parse(node.data);
        return { kind: 'ok', text: String(renderTemplate(d.template, ctx)) };
      }
    }
  }

  // ---------- persistencia ----------
  private beginStep(ws: string, runId: string, node: GraphNode): Promise<string> {
    return withWorkspace(this.db, ws, async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO run_steps (workspace_id, run_id, node_id, node_type, status) VALUES ($1,$2,$3,$4,'running') RETURNING id`,
        [ws, runId, node.id, node.type],
      );
      return rows[0].id;
    });
  }

  private finishStep(ws: string, runId: string, nodeId: string, status: string, output?: unknown, error?: string, ms?: number) {
    return withWorkspace(this.db, ws, (tx) =>
      tx.query(
        `UPDATE run_steps SET status = $3, output = $4, error = $5, ms = COALESCE($6, ms), finished_at = now()
          WHERE id = (SELECT id FROM run_steps WHERE run_id = $1 AND node_id = $2 ORDER BY started_at DESC LIMIT 1)`,
        [runId, nodeId, status, output === undefined ? null : JSON.stringify(output), error ?? null, ms ?? null],
      ),
    );
  }

  private async finishRun(ws: string, runId: string, status: RunStatus, startedAt: number, output?: string, error?: string, state?: RunState) {
    await withWorkspace(this.db, ws, (tx) =>
      tx.query(
        `UPDATE runs SET status = $2, output = $3, error = $4, context = COALESCE($5, context),
                finished_at = CASE WHEN $2 = 'paused' THEN NULL ELSE now() END
          WHERE id = $1`,
        [runId, status, output ?? null, error ?? null, state ? JSON.stringify(state) : null],
      ),
    );
    this.emit(ws, { type: 'run.finished', runId, status, ms: Date.now() - startedAt, output: output ? preview(output, 500) : error, at: now() });
  }
}
