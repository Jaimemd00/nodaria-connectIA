import { withWorkspace, type Db } from '../db.js';
import type { ShieldClient } from '../shield.js';

/**
 * Usa un secreto guardado (token de un bot, clave de firma…) para una operación interna de Connect IA.
 * Pasa por Shield como cualquier otro uso: permiso de un solo uso atado a la operación, y canje.
 */
export async function useSecret(db: Db, shield: ShieldClient, workspaceId: string, name: string, tool: string, target: Record<string, unknown>) {
  const permit = await shield.requestPermit({
    workspace_id: workspaceId,
    actor: 'connect',
    server_id: 'connect',
    tool,
    args: target,
    risk: 'read',
    secret_names: [name],
    quiet: true,
  });
  if (permit.decision !== 'allow' || !permit.permit) throw new Error(`Shield no permite usar ${name}: ${permit.reason}`);
  const ciphertext = await withWorkspace(db, workspaceId, async (tx) => {
    const { rows } = await tx.query<{ ciphertext: string }>('UPDATE secrets SET last_used_at = now() WHERE name = $1 RETURNING ciphertext', [name]);
    return rows[0]?.ciphertext;
  });
  if (!ciphertext) throw new Error(`Falta el secreto ${name}`);
  const { secrets } = await shield.redeemPermit(permit.permit, 'connect', tool, target, [{ name, ciphertext }]);
  return secrets[name];
}
