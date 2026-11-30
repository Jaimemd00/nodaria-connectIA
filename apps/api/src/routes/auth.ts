import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../auth.js';
import type { Deps } from '../deps.js';
import { checkSecondFactor } from './account.js';

const Bootstrap = z.object({
  workspace: z.string().min(2).max(80).default('Nodaria Tech'),
  name: z.string().min(1).max(80),
  email: z.email().transform((e) => e.toLowerCase()),
  password: z.string().min(10).max(256),
  setupToken: z.string().max(256).optional(),
});
const Login = z.object({
  email: z.email().transform((e) => e.toLowerCase()),
  password: z.string().min(1).max(256),
  workspaceId: z.string().uuid().optional(),
  code: z.string().trim().max(12).optional(),
});

const slugify = (s: string) =>
  s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'workspace';

const sameSecret = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export default async function authRoutes(app: FastifyInstance, deps: Deps) {
  const { db, shield, verifier, config } = deps;
  let dummyHash: Promise<string> | undefined;

  app.get('/v1/auth/status', async () => {
    const { rows } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM users');
    return { bootstrapped: rows[0].n > 0, setupTokenRequired: Boolean(config.SETUP_TOKEN) };
  });

  /** Crea el primer workspace y su propietario. Solo funciona mientras no haya ningún usuario. */
  app.post('/v1/auth/bootstrap', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = Bootstrap.parse(req.body);
    if (config.SETUP_TOKEN && !sameSecret(body.setupToken ?? '', config.SETUP_TOKEN)) {
      return reply.code(403).send({ error: 'Código de instalación incorrecto' });
    }
    const { hash } = await shield.hashPassword(body.password);
    const client = await db.connect();
    let ws: { id: string; name: string };
    let user: { id: string };
    try {
      await client.query('BEGIN');
      await client.query('LOCK TABLE users IN EXCLUSIVE MODE');
      const { rows } = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM users');
      if (rows[0].n > 0) {
        await client.query('ROLLBACK');
        return reply.code(409).send({ error: 'Connect IA ya está inicializado' });
      }
      ws = (await client.query('INSERT INTO workspaces (name, slug) VALUES ($1,$2) RETURNING id, name', [body.workspace, slugify(body.workspace)])).rows[0];
      user = (await client.query('INSERT INTO users (email, name, password_hash) VALUES ($1,$2,$3) RETURNING id', [body.email, body.name, hash])).rows[0];
      await client.query("INSERT INTO memberships (user_id, workspace_id, role) VALUES ($1,$2,'owner')", [user.id, ws.id]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await shield.initKeys(ws.id);
    await shield.audit(ws.id, user.id, 'workspace.bootstrapped', `workspace:${ws.id}`, { email: body.email });
    const session = await shield.issueSession(user.id, ws.id, 'owner', body.email);
    return { ...session, workspace: ws, role: 'owner' };
  });

  app.post('/v1/auth/login', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = Login.parse(req.body);
    const { rows } = await db.query<{ id: string; password_hash: string; name: string; totp_ciphertext: string | null }>(
      'SELECT id, password_hash, name, totp_ciphertext FROM users WHERE email = $1',
      [body.email],
    );
    const user = rows[0];
    // Verificamos siempre contra un hash real (aunque no exista el usuario) para no revelar qué emails existen por el tiempo de respuesta.
    dummyHash ??= shield.hashPassword(randomBytes(24).toString('hex')).then((r) => r.hash);
    const check = await shield.verifyPassword(body.password, user?.password_hash ?? (await dummyHash));
    if (!user || !check.valid) return reply.code(401).send({ error: 'Email o contraseña incorrectos' });
    if (user.totp_ciphertext) {
      if (!body.code) return reply.code(401).send({ error: 'Introduce el código de tu app de verificación', mfaRequired: true });
      if (!(await checkSecondFactor(deps, user.id, user.totp_ciphertext, body.code))) {
        return reply.code(401).send({ error: 'El código de verificación no es correcto', mfaRequired: true });
      }
    }

    const ms = await db.query<{ workspace_id: string; role: string; name: string }>(
      `SELECT m.workspace_id, m.role, w.name FROM memberships m JOIN workspaces w ON w.id = m.workspace_id
        WHERE m.user_id = $1 ORDER BY m.created_at`,
      [user.id],
    );
    const m = body.workspaceId ? ms.rows.find((r) => r.workspace_id === body.workspaceId) : ms.rows[0];
    if (!m) return reply.code(403).send({ error: 'No perteneces a ningún workspace' });

    if (check.needs_rehash) {
      const { hash } = await shield.hashPassword(body.password);
      await db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [user.id, hash]);
    }
    await db.query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
    const session = await shield.issueSession(user.id, m.workspace_id, m.role, body.email);
    return {
      ...session,
      workspace: { id: m.workspace_id, name: m.name },
      role: m.role,
      workspaces: ms.rows.map((r) => ({ id: r.workspace_id, name: r.name, role: r.role })),
    };
  });

  app.post('/v1/auth/refresh', { preHandler: authenticate(verifier) }, async (req, reply) => {
    const { rows } = await db.query<{ role: string }>(
      'SELECT role FROM memberships WHERE user_id = $1 AND workspace_id = $2',
      [req.user.id, req.user.workspaceId],
    );
    if (!rows[0]) return reply.code(403).send({ error: 'Ya no tienes acceso a este workspace' });
    return shield.issueSession(req.user.id, req.user.workspaceId, rows[0].role, req.user.email);
  });
}
