/**
 * Acciones sobre los n8n de los clientes (activar, desactivar, reintentar, parar) con aprobación humana.
 *
 * - Un administrador que pulsa el botón en el panel ES la aprobación.
 * - Si Shield pide aprobación y quien lo pide no puede darla (un operador, o un agente por MCP),
 *   se crea una petición y se avisa a los administradores en el móvil, con botones Aprobar / Denegar.
 * - Al aprobar, la acción se ejecuta en nombre de quien la pidió, con el aprobador anotado en la auditoría.
 */
import { randomBytes } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { withWorkspace, type Db } from '../db.js';
import { now, type EventBus } from '../events.js';
import { BlockedError, type InstanceRow, type N8nAccess, type N8nOp } from '../n8n/access.js';
import type { N8nSync } from '../n8n/sync.js';
import { sha256 } from '../routes/account.js';
import type { ShieldClient } from '../shield.js';
import type { PushService } from './push.js';

export type ActionOp = Extract<N8nOp, 'workflow.activate' | 'workflow.deactivate' | 'execution.retry' | 'execution.stop'>;
export const ACTION_LABEL: Record<ActionOp, string> = {
  'workflow.activate': 'Activar el workflow',
  'workflow.deactivate': 'Desactivar el workflow',
  'execution.retry': 'Reintentar la ejecución',
  'execution.stop': 'Parar la ejecución',
};

export interface ActionRequest {
  op: ActionOp;
  instanceId: string;
  target: string;
  reason?: string | null;
}
export interface Requester {
  /** Usuario que lo pide; los agentes internos (guardia) usan un nombre y no un id. */
  userId: string;
  label: string;
  via: 'panel' | 'mcp';
  /** Puede aprobar él mismo (administrador en el panel). Un agente nunca puede. */
  selfApprove: string | null;
}

export type ActionOutcome =
  | { status: 'done'; result: { id: string | null; active: boolean | null; status: string | null } }
  | { status: 'pending'; approvalId: string; expiresAt: string };

const isUuid = (s: string | null | undefined) => Boolean(s && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s));

/** Qué hacer cuando se decide una petición del Agente Connect (avisar al cliente en el chat). */
export type AgentDecisionHook = (ws: string, conversationId: string, decision: 'approved' | 'denied', summary: string) => Promise<void>;

export class ActionService {
  onAgentDecision: AgentDecisionHook | null = null;

  constructor(
    private db: Db,
    private shield: ShieldClient,
    private access: N8nAccess,
    private sync: N8nSync,
    private push: PushService,
    private bus: EventBus,
    private publicUrl: string,
    private log: FastifyBaseLogger,
  ) {}

  private async instance(ws: string, id: string) {
    const { rows } = await withWorkspace(this.db, ws, (tx) =>
      tx.query<InstanceRow>('SELECT id, workspace_id, name, client, base_url, api_key_secret FROM n8n_instances WHERE id = $1', [id]),
    );
    return rows[0] ?? null;
  }

  /** Ejecuta ya (si las políticas lo permiten) o deja la petición pendiente de aprobación. */
  async request(ws: string, req: ActionRequest, who: Requester): Promise<ActionOutcome> {
    const inst = await this.instance(ws, req.instanceId);
    if (!inst) throw Object.assign(new Error('No existe esa conexión de n8n'), { statusCode: 404 });
    try {
      return { status: 'done', result: await this.execute(inst, req, who.userId, who.selfApprove) };
    } catch (err) {
      if (!(err instanceof BlockedError) || err.decision !== 'ask') throw err;
    }
    return this.createApproval(ws, inst, req, who);
  }

  private async execute(inst: InstanceRow, req: ActionRequest, actor: string, approvedBy: string | null) {
    const kind = req.op.startsWith('workflow') ? 'workflow' : 'execution';
    const out = await this.access.with(inst, req.op, { [kind]: req.target }, { actor, approvedBy }, (c): Promise<unknown> =>
      req.op === 'workflow.activate'
        ? c.activate(req.target)
        : req.op === 'workflow.deactivate'
          ? c.deactivate(req.target)
          : req.op === 'execution.retry'
            ? c.retry(req.target)
            : c.stop(req.target),
    );
    void this.sync.syncInstance({ ...inst, last_sync_at: new Date() }, { forceWorkflows: kind === 'workflow' }).catch(() => {});
    // Nunca se reenvía la respuesta de n8n tal cual: puede incluir datos de la ejecución.
    const r = (out ?? {}) as { id?: string | number; active?: boolean; status?: string };
    return { id: r.id === undefined ? null : String(r.id), active: r.active ?? null, status: r.status ?? null };
  }

  private async describe(ws: string, inst: InstanceRow, req: ActionRequest) {
    if (req.op.startsWith('workflow')) {
      const { rows } = await withWorkspace(this.db, ws, (tx) =>
        tx.query<{ name: string }>('SELECT name FROM n8n_workflows WHERE instance_id = $1 AND n8n_id = $2', [inst.id, req.target]),
      );
      return `${ACTION_LABEL[req.op]} «${rows[0]?.name ?? req.target}» de ${inst.client}`;
    }
    const { rows } = await withWorkspace(this.db, ws, (tx) =>
      tx.query<{ name: string | null }>(
        `SELECT w.name FROM n8n_executions e LEFT JOIN n8n_workflows w ON w.instance_id = e.instance_id AND w.n8n_id = e.workflow_n8n_id
          WHERE e.instance_id = $1 AND e.n8n_id = $2`,
        [inst.id, req.target],
      ),
    );
    return `${ACTION_LABEL[req.op]} ${req.target}${rows[0]?.name ? ` de «${rows[0].name}»` : ''} (${inst.client})`;
  }

  private async createApproval(ws: string, inst: InstanceRow, req: ActionRequest, who: Requester): Promise<ActionOutcome> {
    const summary = await this.describe(ws, inst, req);
    const decideToken = randomBytes(24).toString('base64url');
    const { rows } = await withWorkspace(this.db, ws, (tx) =>
      tx.query<{ id: string; expires_at: Date }>(
        `INSERT INTO approvals (workspace_id, action, instance_id, target, summary, reason, requested_by, requester_label, via, decide_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, expires_at`,
        [ws, req.op, inst.id, req.target, summary, req.reason?.slice(0, 300) ?? null, isUuid(who.userId) ? who.userId : null, who.label, who.via, sha256(decideToken)],
      ),
    );
    await withWorkspace(this.db, ws, (tx) => tx.query('UPDATE approvals SET client = $2 WHERE id = $1', [rows[0].id, inst.client]));
    const a = rows[0];
    await this.notifyAdmins(ws, a.id, decideToken, `${who.label} pide: ${summary}${req.reason ? ` — «${req.reason.slice(0, 120)}»` : ''}`, summary);
    await this.shield.audit(ws, who.userId, 'approval.requested', `approval:${a.id}`, { action: req.op, target: req.target, via: who.via });
    this.bus.publish(ws, { type: 'approval.updated', approvalId: a.id, status: 'pending', summary, at: now() });
    return { status: 'pending', approvalId: a.id, expiresAt: a.expires_at.toISOString() };
  }

  /** El agente de guardia propone una acción: nunca se ejecuta sin que un administrador la apruebe. */
  async propose(ws: string, req: ActionRequest, label: string): Promise<ActionOutcome | null> {
    const inst = await this.instance(ws, req.instanceId);
    if (!inst) return null;
    return this.createApproval(ws, inst, req, { userId: 'agente-guardia', label, via: 'mcp', selfApprove: null });
  }

  /** Lo que pide el Agente Connect de una tienda (un descuento, una devolución…): siempre con aprobación. */
  async requestForAgent(ws: string, r: { conversationId: string; client: string; summary: string; reason: string | null; label: string; minutes?: number }) {
    const decideToken = randomBytes(24).toString('base64url');
    const { rows } = await withWorkspace(this.db, ws, (tx) =>
      tx.query<{ id: string; expires_at: Date }>(
        `INSERT INTO approvals (workspace_id, action, instance_id, target, summary, reason, requester_label, via, decide_hash, conversation_id, client, expires_at)
         VALUES ($1,'agent.request',NULL,$2,$3,$4,$5,'agent',$6,$8::uuid,$7, now() + $9 * interval '1 minute') RETURNING id, expires_at`,
        [ws, r.conversationId, r.summary.slice(0, 200), r.reason?.slice(0, 300) ?? null, r.label, sha256(decideToken), r.client, r.conversationId, r.minutes ?? 120],
      ),
    );
    const a = rows[0];
    await this.notifyAdmins(ws, a.id, decideToken, `${r.label} pide: ${r.summary}`, r.summary);
    await this.shield.audit(ws, 'agente-connect', 'approval.requested', `approval:${a.id}`, { action: 'agent.request', conversation: r.conversationId });
    this.bus.publish(ws, { type: 'approval.updated', approvalId: a.id, status: 'pending', summary: r.summary, at: now() });
    return { approvalId: a.id, expiresAt: a.expires_at.toISOString() };
  }

  private async notifyAdmins(ws: string, id: string, decideToken: string, body: string, summary: string) {
    const admins = await this.db.query<{ user_id: string }>("SELECT user_id FROM memberships WHERE workspace_id = $1 AND role IN ('owner','admin')", [ws]);
    const base = this.publicUrl.replace(/\/$/, '');
    const link = (d: string) => `${base}/v1/approvals/${id}/decide?d=${d}&t=${decideToken}`;
    await this.push
      .send(
        ws,
        {
          title: 'Aprobación pendiente',
          body,
          url: `${base}/#/aprobaciones`,
          tag: `approval-${id}`,
          actions: [
            { action: 'approve', title: 'Aprobar' },
            { action: 'deny', title: 'Denegar' },
          ],
          data: { decide: { approve: link('approve'), deny: link('deny') }, summary },
        },
        admins.rows.map((x) => x.user_id),
      )
      .catch((err) => this.log.warn({ err }, 'push de aprobación'));
  }

  /** Aprueba o deniega. `by` es el email de quien decide (administrador). */
  async decide(ws: string, id: string, decision: 'approve' | 'deny', by: { userId: string | null; email: string }) {
    const claimed = await withWorkspace(this.db, ws, (tx) =>
      tx.query<{ action: ActionOp | 'agent.request'; instance_id: string; target: string; requested_by: string | null; summary: string; conversation_id: string | null }>(
        `UPDATE approvals SET status = CASE WHEN $2 = 'approve' THEN 'approved' ELSE 'denied' END, decided_by = $3, decided_at = now(), decide_hash = NULL
          WHERE id = $1 AND status = 'pending' AND expires_at > now()
          RETURNING action, instance_id, target, requested_by, summary, conversation_id`,
        [id, decision, by.email],
      ),
    );
    const a = claimed.rows[0];
    if (!a) return { ok: false as const, error: 'La petición ya no está pendiente (decidida o caducada)' };
    await this.shield.audit(ws, by.userId ?? by.email, decision === 'approve' ? 'approval.approved' : 'approval.denied', `approval:${id}`, { action: a.action });
    let status: 'approved' | 'denied' | 'failed' = decision === 'approve' ? 'approved' : 'denied';
    let result: string | null = null;
    if (a.action === 'agent.request') {
      if (a.conversation_id && this.onAgentDecision) await this.onAgentDecision(ws, a.conversation_id, status === 'approved' ? 'approved' : 'denied', a.summary).catch((err) => this.log.warn({ err }, 'agente: decisión'));
      result = status === 'approved' ? 'Aprobado: el agente se lo ha dicho al cliente' : 'Denegado: el agente se lo ha dicho al cliente';
      await withWorkspace(this.db, ws, (tx) => tx.query('UPDATE approvals SET result = $2 WHERE id = $1', [id, result]));
    } else if (decision === 'approve') {
      const inst = await this.instance(ws, a.instance_id);
      try {
        if (!inst) throw new Error('La conexión de n8n ya no existe');
        const r = await this.execute(inst, { op: a.action as ActionOp, instanceId: a.instance_id, target: a.target }, a.requested_by ?? by.userId ?? 'connect', by.email);
        result = r.status ? `Hecho · estado en n8n: ${r.status}` : 'Hecho';
      } catch (err) {
        status = 'failed';
        result = (err as Error).message.split('\n')[0].slice(0, 200);
      }
      await withWorkspace(this.db, ws, (tx) => tx.query('UPDATE approvals SET status = $2, result = $3 WHERE id = $1', [id, status, result]));
    }
    this.bus.publish(ws, { type: 'approval.updated', approvalId: id, status, summary: a.summary, at: now() });
    return { ok: true as const, status, result };
  }

  /** Decisión desde el botón de la notificación: el enlace lleva un token de un solo uso. */
  async decideWithLink(id: string, token: string, decision: 'approve' | 'deny') {
    const { rows } = await this.db.query<{ workspace_id: string }>('SELECT workspace_id FROM approvals WHERE id = $1 AND decide_hash = $2', [id, sha256(token)]);
    if (!rows[0]) return { ok: false as const, error: 'Enlace no válido o ya usado' };
    return this.decide(rows[0].workspace_id, id, decision, { userId: null, email: 'un administrador (desde la notificación)' });
  }

  /** Marca como caducadas las peticiones que nadie decidió a tiempo. */
  async expire() {
    await this.db.query("UPDATE approvals SET status = 'expired', decide_hash = NULL WHERE status = 'pending' AND expires_at <= now()");
  }
}
