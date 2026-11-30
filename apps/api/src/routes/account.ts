/** Perfil del usuario, datos de la empresa, segundo factor y sesiones. */
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, requireRole } from '../auth.js';
import { withWorkspace } from '../db.js';
import type { Deps } from '../deps.js';

const opt = (max: number) => z.string().trim().max(max).transform((v) => v || null).nullable().optional();

const ProfilePatch = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  phone: opt(30),
  job_title: opt(80),
});
const PasswordChange = z.object({ current: z.string().min(1).max(256), next: z.string().min(10).max(256) });
const Code = z.object({ code: z.string().trim().min(6).max(12) });
const Disable2fa = z.object({ password: z.string().min(1).max(256), code: z.string().trim().min(6).max(12) });
const WorkspacePatch = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  legal_name: opt(120),
  tax_id: opt(20),
  website: opt(200),
  contact_email: z.union([z.email(), z.literal('')]).transform((v) => v || null).nullable().optional(),
  phone: opt(30),
  address: opt(200),
  hourly_rate: z.coerce.number().min(0).max(1000).optional(),
});

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const normCode = (c: string) => c.toLowerCase().replace(/[^a-z0-9]/g, '');
const newRecoveryCodes = () =>
  Array.from({ length: 8 }, () => {
    const s = randomBytes(5).toString('hex');
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });

/** Comprueba un segundo factor: código TOTP o, si no, código de recuperación (que se consume). */
export async function checkSecondFactor(deps: Deps, userId: string, ciphertext: string, code: string): Promise<boolean> {
  const digits = code.replace(/\s/g, '');
  if (/^\d{6}$/.test(digits)) return (await deps.shield.totpVerify(userId, ciphertext, digits)).valid;
  const hash = sha256(normCode(code));
  const { rowCount } = await deps.db.query(
    'UPDATE users SET recovery_codes = array_remove(recovery_codes, $2) WHERE id = $1 AND $2 = ANY(recovery_codes)',
    [userId, hash],
  );
  return rowCount === 1;
}

export default async function accountRoutes(app: FastifyInstance, deps: Deps) {
  const { db, shield, verifier } = deps;
  const auth = authenticate(verifier);

  /** Invalida una sesión concreta (y olvida lo cacheado para que surta efecto ya). */
  async function revoke(jti: string, exp: number) {
    await db.query('INSERT INTO revoked_sessions (jti, exp) VALUES ($1, to_timestamp($2)) ON CONFLICT DO NOTHING', [jti, exp]);
    await db.query('DELETE FROM revoked_sessions WHERE exp < now()');
    verifier.forget();
  }

  async function profile(userId: string, workspaceId: string) {
    const { rows } = await db.query(
      `SELECT u.id, u.name, u.email, u.phone, u.job_title, u.created_at, u.last_login_at,
              u.totp_enabled_at, cardinality(u.recovery_codes) AS recovery_left, u.must_change_password, m.role
         FROM users u JOIN memberships m ON m.user_id = u.id AND m.workspace_id = $2 WHERE u.id = $1`,
      [userId, workspaceId],
    );
    return rows[0];
  }

  app.get('/v1/me', { preHandler: auth }, async (req) => {
    const me = await profile(req.user.id, req.user.workspaceId);
    const ws = await db.query('SELECT id, name FROM workspaces WHERE id = $1', [req.user.workspaceId]);
    return { ...me, workspaceId: req.user.workspaceId, workspace: ws.rows[0]?.name, mfa: Boolean(me?.totp_enabled_at) };
  });

  app.patch('/v1/me', { preHandler: auth }, async (req) => {
    const body = ProfilePatch.parse(req.body);
    const sets: string[] = [];
    const vals: unknown[] = [req.user.id];
    for (const [k, v] of Object.entries(body)) {
      if (v === undefined) continue;
      vals.push(v);
      sets.push(`${k} = $${vals.length}`);
    }
    if (sets.length) await db.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $1`, vals);
    return profile(req.user.id, req.user.workspaceId);
  });

  app.post('/v1/me/password', { preHandler: auth, config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = PasswordChange.parse(req.body);
    const { rows } = await db.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    const check = await shield.verifyPassword(body.current, rows[0].password_hash);
    if (!check.valid) return reply.code(403).send({ error: 'La contraseña actual no es correcta' });
    const { hash } = await shield.hashPassword(body.next);
    // Cambiar la contraseña cierra las demás sesiones; esta recibe un token nuevo.
    await db.query("UPDATE users SET password_hash = $2, must_change_password = false, sessions_valid_after = date_trunc('second', now()) WHERE id = $1", [req.user.id, hash]);
    await db.query('DELETE FROM device_sessions WHERE user_id = $1', [req.user.id]);
    await revoke(req.user.jti, req.user.exp);
    await shield.audit(req.user.workspaceId, req.user.id, 'user.password_changed', `user:${req.user.id}`);
    return shield.issueSession(req.user.id, req.user.workspaceId, req.user.role, req.user.email);
  });

  // ----- segundo factor -----
  app.post('/v1/me/2fa/setup', { preHandler: auth }, async (req, reply) => {
    const me = await profile(req.user.id, req.user.workspaceId);
    if (me.totp_enabled_at) return reply.code(409).send({ error: 'La verificación en dos pasos ya está activada' });
    const r = await shield.totpEnroll(req.user.id, req.user.email);
    await db.query('UPDATE users SET totp_pending = $2 WHERE id = $1', [req.user.id, r.ciphertext]);
    return { secret: r.secret, uri: r.uri };
  });

  app.post('/v1/me/2fa/enable', { preHandler: auth, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { code } = Code.parse(req.body);
    const { rows } = await db.query<{ totp_pending: string | null }>('SELECT totp_pending FROM users WHERE id = $1', [req.user.id]);
    const pending = rows[0]?.totp_pending;
    if (!pending) return reply.code(400).send({ error: 'Empieza de nuevo la configuración' });
    if (!(await shield.totpVerify(req.user.id, pending, code)).valid) return reply.code(400).send({ error: 'El código no es correcto. Revisa la hora del móvil.' });
    const codes = newRecoveryCodes();
    await db.query(
      'UPDATE users SET totp_ciphertext = totp_pending, totp_pending = NULL, totp_enabled_at = now(), recovery_codes = $2 WHERE id = $1',
      [req.user.id, codes.map((c) => sha256(normCode(c)))],
    );
    await shield.audit(req.user.workspaceId, req.user.id, 'user.mfa_enabled', `user:${req.user.id}`);
    return { recoveryCodes: codes };
  });

  app.post('/v1/me/2fa/disable', { preHandler: auth, config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = Disable2fa.parse(req.body);
    const { rows } = await db.query<{ password_hash: string; totp_ciphertext: string | null }>(
      'SELECT password_hash, totp_ciphertext FROM users WHERE id = $1',
      [req.user.id],
    );
    const u = rows[0];
    if (!u.totp_ciphertext) return reply.code(400).send({ error: 'La verificación en dos pasos no está activada' });
    const pw = await shield.verifyPassword(body.password, u.password_hash);
    if (!pw.valid || !(await checkSecondFactor(deps, req.user.id, u.totp_ciphertext, body.code))) {
      return reply.code(403).send({ error: 'Contraseña o código incorrectos' });
    }
    await db.query("UPDATE users SET totp_ciphertext = NULL, totp_enabled_at = NULL, recovery_codes = '{}' WHERE id = $1", [req.user.id]);
    await shield.audit(req.user.workspaceId, req.user.id, 'user.mfa_disabled', `user:${req.user.id}`);
    return { ok: true };
  });

  // ----- sesiones -----
  app.post('/v1/auth/logout', { preHandler: auth }, async (req) => {
    const { deviceToken } = z.object({ deviceToken: z.string().max(100).optional() }).parse(req.body ?? {});
    await revoke(req.user.jti, req.user.exp);
    if (deviceToken) await db.query('DELETE FROM device_sessions WHERE token_hash = $1 AND user_id = $2', [sha256(deviceToken), req.user.id]);
    return { ok: true };
  });

  app.post('/v1/me/sessions/revoke-all', { preHandler: auth }, async (req) => {
    await db.query("UPDATE users SET sessions_valid_after = date_trunc('second', now()) WHERE id = $1", [req.user.id]);
    await db.query('DELETE FROM device_sessions WHERE user_id = $1', [req.user.id]);
    await revoke(req.user.jti, req.user.exp);
    await shield.audit(req.user.workspaceId, req.user.id, 'user.sessions_revoked', `user:${req.user.id}`);
    return { ok: true };
  });

  app.get('/v1/me/devices', { preHandler: auth }, async (req) => {
    const { rows } = await db.query(
      'SELECT id, name, created_at, last_used_at, expires_at FROM device_sessions WHERE user_id = $1 AND expires_at > now() ORDER BY last_used_at DESC',
      [req.user.id],
    );
    return { devices: rows };
  });

  app.delete('/v1/me/devices/:id', { preHandler: auth }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await db.query('DELETE FROM device_sessions WHERE id = $1 AND user_id = $2', [id, req.user.id]);
    return { ok: true };
  });

  // ----- empresa (workspace) -----
  const workspace = async (id: string) => {
    const ws = await db.query(
      `SELECT id, name, slug, plan, legal_name, tax_id, website, contact_email, phone, address, hourly_rate::float AS hourly_rate,
              currency, created_at FROM workspaces WHERE id = $1`,
      [id],
    );
    const members = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM memberships WHERE workspace_id = $1', [id]);
    const stats = await withWorkspace(db, id, (tx) =>
      tx.query(
        `SELECT (SELECT count(*)::int FROM n8n_instances) AS instances,
                (SELECT count(DISTINCT client)::int FROM n8n_instances) AS clients,
                (SELECT count(*)::int FROM n8n_workflows) AS workflows`,
      ),
    );
    return { ...ws.rows[0], stats: { ...stats.rows[0], members: members.rows[0].n } };
  };

  app.get('/v1/workspace', { preHandler: auth }, async (req) => workspace(req.user.workspaceId));

  app.patch('/v1/workspace', { preHandler: [auth, requireRole('admin')] }, async (req) => {
    const body = WorkspacePatch.parse(req.body);
    const sets: string[] = [];
    const vals: unknown[] = [req.user.workspaceId];
    for (const [k, v] of Object.entries(body)) {
      if (v === undefined) continue;
      vals.push(v);
      sets.push(`${k} = $${vals.length}`);
    }
    if (sets.length) {
      await db.query(`UPDATE workspaces SET ${sets.join(', ')} WHERE id = $1`, vals);
      await shield.audit(req.user.workspaceId, req.user.id, 'workspace.updated', `workspace:${req.user.workspaceId}`, { fields: Object.keys(body) });
    }
    return workspace(req.user.workspaceId);
  });
}
