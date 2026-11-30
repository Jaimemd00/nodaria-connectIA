/** Equipo: invitar miembros, cambiar su rol y quitarles el acceso (F6). */
import { randomBytes } from 'node:crypto';
import { ROLES, roleAtLeast, type Role } from '@nodaria/connect-shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, requireRole } from '../auth.js';
import type { Deps } from '../deps.js';

const Invite = z.object({
  email: z.email().transform((e) => e.toLowerCase()),
  name: z.string().trim().min(1).max(80),
  role: z.enum(ROLES).refine((r) => r !== 'owner', 'Solo puede haber un propietario'),
});

/** Contraseña temporal legible (se enseña una vez y hay que cambiarla al entrar). */
const tempPassword = () => {
  const s = randomBytes(12).toString('base64url').replace(/[-_]/g, 'x');
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
};

export default async function memberRoutes(app: FastifyInstance, deps: Deps) {
  const { db, verifier, shield } = deps;
  const auth = authenticate(verifier);
  const admin = [auth, requireRole('admin')];

  app.get('/v1/members', { preHandler: auth }, async (req) => {
    const { rows } = await db.query(
      `SELECT u.id, u.name, u.email, u.job_title, m.role, m.created_at, u.last_login_at, u.totp_enabled_at IS NOT NULL AS mfa, u.must_change_password
         FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = $1
        ORDER BY array_position(ARRAY['owner','admin','editor','operator','viewer'], m.role), u.name`,
      [req.user.workspaceId],
    );
    return { members: rows };
  });

  app.post('/v1/members', { preHandler: admin }, async (req, reply) => {
    const b = Invite.parse(req.body);
    const existing = await db.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [b.email]);
    let userId = existing.rows[0]?.id;
    let password: string | null = null;
    if (!userId) {
      password = tempPassword();
      const { hash } = await deps.shield.hashPassword(password);
      userId = (await db.query<{ id: string }>('INSERT INTO users (email, name, password_hash, must_change_password) VALUES ($1,$2,$3,true) RETURNING id', [b.email, b.name, hash])).rows[0].id;
    }
    const r = await db.query('INSERT INTO memberships (user_id, workspace_id, role) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [userId, req.user.workspaceId, b.role]);
    if (!r.rowCount) return reply.code(409).send({ error: 'Esa persona ya está en el equipo' });
    await shield.audit(req.user.workspaceId, req.user.id, 'member.added', `user:${userId}`, { role: b.role });
    return { id: userId, temporaryPassword: password };
  });

  app.patch('/v1/members/:id', { preHandler: admin }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { role } = z.object({ role: z.enum(ROLES) }).parse(req.body);
    if (id === req.user.id) return reply.code(400).send({ error: 'No puedes cambiar tu propio rol' });
    const cur = await db.query<{ role: Role }>('SELECT role FROM memberships WHERE user_id = $1 AND workspace_id = $2', [id, req.user.workspaceId]);
    if (!cur.rows[0]) return reply.code(404).send({ error: 'No está en el equipo' });
    // Nadie por debajo de propietario puede tocar a un propietario ni nombrar otro.
    if ((cur.rows[0].role === 'owner' || role === 'owner') && req.user.role !== 'owner') return reply.code(403).send({ error: 'Solo el propietario puede hacer eso' });
    if (role === 'owner') {
      // Traspaso de la propiedad: el propietario actual pasa a administrador.
      await db.query("UPDATE memberships SET role = 'admin' WHERE user_id = $1 AND workspace_id = $2", [req.user.id, req.user.workspaceId]);
    }
    await db.query('UPDATE memberships SET role = $3 WHERE user_id = $1 AND workspace_id = $2', [id, req.user.workspaceId, role]);
    await db.query("UPDATE users SET sessions_valid_after = date_trunc('second', now()) WHERE id = $1", [id]);
    verifier.forget();
    await shield.audit(req.user.workspaceId, req.user.id, 'member.role_changed', `user:${id}`, { role });
    return { ok: true };
  });

  app.delete('/v1/members/:id', { preHandler: admin }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    if (id === req.user.id) return reply.code(400).send({ error: 'No puedes quitarte a ti mismo' });
    const cur = await db.query<{ role: Role }>('SELECT role FROM memberships WHERE user_id = $1 AND workspace_id = $2', [id, req.user.workspaceId]);
    if (cur.rows[0]?.role === 'owner') return reply.code(403).send({ error: 'No se puede quitar al propietario' });
    if (cur.rows[0] && !roleAtLeast(req.user.role, cur.rows[0].role)) return reply.code(403).send({ error: 'No puedes quitar a alguien con más permisos que tú' });
    await db.query('DELETE FROM memberships WHERE user_id = $1 AND workspace_id = $2', [id, req.user.workspaceId]);
    // Sus sesiones, dispositivos, tokens de agente y avisos push en este espacio dejan de valer.
    await db.query("UPDATE users SET sessions_valid_after = date_trunc('second', now()) WHERE id = $1", [id]);
    await db.query('DELETE FROM device_sessions WHERE user_id = $1 AND workspace_id = $2', [id, req.user.workspaceId]);
    await db.query('DELETE FROM api_tokens WHERE user_id = $1 AND workspace_id = $2', [id, req.user.workspaceId]);
    await db.query('DELETE FROM push_subscriptions WHERE user_id = $1 AND workspace_id = $2', [id, req.user.workspaceId]);
    verifier.forget();
    await shield.audit(req.user.workspaceId, req.user.id, 'member.removed', `user:${id}`);
    return { ok: true };
  });
}
