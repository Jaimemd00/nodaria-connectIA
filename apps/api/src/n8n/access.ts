/**
 * Acceso a una instancia de n8n SIEMPRE a través de Shield.
 *
 * La clave de API de cada cliente está cifrada en Shield. Para usarla hace falta un permiso
 * firmado para esa operación concreta: lecturas (sincronizar, ver una ejecución) o escrituras
 * (activar, desactivar, reintentar, parar). Las escrituras quedan en la auditoría y siguen las
 * políticas: por defecto piden aprobación, y un administrador que las lanza desde el panel la da.
 */
import type { Db } from '../db.js';
import { withWorkspace } from '../db.js';
import type { ShieldClient } from '../shield.js';
import { N8nClient } from './client.js';

export interface InstanceRow {
  id: string;
  workspace_id: string;
  name: string;
  client: string;
  base_url: string;
  api_key_secret: string;
}

export type N8nOp = 'sync' | 'connect' | 'execution.read' | 'workflow.activate' | 'workflow.deactivate' | 'execution.retry' | 'execution.stop';

const RISK: Record<N8nOp, 'read' | 'write'> = {
  sync: 'read',
  connect: 'read',
  'execution.read': 'read',
  'workflow.activate': 'write',
  'workflow.deactivate': 'write',
  'execution.retry': 'write',
  'execution.stop': 'write',
};

export class BlockedError extends Error {
  constructor(public decision: 'ask' | 'deny', reason: string) {
    super(reason);
  }
}

export interface AccessContext {
  actor: string;
  approvedBy?: string | null;
  /** Lecturas automáticas que no se anotan en la auditoría. */
  quiet?: boolean;
}

export class N8nAccess {
  constructor(private db: Db, private shield: ShieldClient) {}

  async with<T>(inst: InstanceRow, op: N8nOp, target: Record<string, unknown>, ctx: AccessContext, fn: (c: N8nClient) => Promise<T>): Promise<T> {
    const permit = await this.shield.requestPermit({
      workspace_id: inst.workspace_id,
      actor: ctx.actor,
      server_id: inst.id,
      tool: `n8n:${op}`,
      args: target,
      risk: RISK[op],
      secret_names: [inst.api_key_secret],
      approved_by: ctx.approvedBy ?? null,
      quiet: ctx.quiet ?? false,
    });
    if (permit.decision !== 'allow' || !permit.permit) {
      throw new BlockedError(permit.decision === 'deny' ? 'deny' : 'ask', permit.reason);
    }
    const ciphertext = await withWorkspace(this.db, inst.workspace_id, async (tx) => {
      const { rows } = await tx.query<{ ciphertext: string }>(
        'UPDATE secrets SET last_used_at = now() WHERE name = $1 RETURNING ciphertext',
        [inst.api_key_secret],
      );
      return rows[0]?.ciphertext;
    });
    if (!ciphertext) throw new BlockedError('deny', `Falta el secreto ${inst.api_key_secret}`);
    const { secrets } = await this.shield.redeemPermit(permit.permit, inst.id, `n8n:${op}`, target, [
      { name: inst.api_key_secret, ciphertext },
    ]);
    return fn(new N8nClient(inst.base_url, secrets[inst.api_key_secret]));
  }
}
