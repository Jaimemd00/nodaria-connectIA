import type { FastifyReply, FastifyRequest } from 'fastify';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { roleAtLeast, type Role } from '@nodaria/connect-shared';
import type { Db } from './db.js';

export interface SessionUser {
  id: string;
  workspaceId: string;
  role: Role;
  email: string;
  /** Identificador de la sesión (para cerrarla) y momento de emisión. */
  jti: string;
  iat: number;
  exp: number;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser;
  }
}

export class SessionVerifier {
  private jwks: ReturnType<typeof createRemoteJWKSet>;

  /** Comprobaciones de revocación recientes, para no consultar la base en cada petición. */
  private recent = new Map<string, { ok: boolean; at: number }>();

  constructor(shieldUrl: string, private db?: Db) {
    // Las claves públicas se cachean: verificar una sesión no requiere llamar a Shield.
    this.jwks = createRemoteJWKSet(new URL('/v1/jwks', shieldUrl), { cooldownDuration: 30_000, cacheMaxAge: 600_000 });
  }

  async verify(token: string): Promise<SessionUser> {
    const { payload } = await jwtVerify(token, this.jwks, {
      issuer: 'nodaria-connect-shield',
      audience: 'connect-api',
      algorithms: ['EdDSA'],
    });
    const user: SessionUser = {
      id: String(payload.sub),
      workspaceId: String(payload.ws),
      role: payload.role as Role,
      email: String(payload.email),
      jti: String(payload.jti),
      iat: Number(payload.iat),
      exp: Number(payload.exp),
    };
    if (this.db && !(await this.stillValid(user))) throw new Error('Sesión cerrada');
    return user;
  }

  /** Una sesión deja de valer si se cerró (logout) o si el usuario cerró todas sus sesiones después de emitirla. */
  private async stillValid(u: SessionUser): Promise<boolean> {
    const hit = this.recent.get(u.jti);
    if (hit && Date.now() - hit.at < 10_000) return hit.ok;
    const { rows } = await this.db!.query<{ ok: boolean }>(
      `SELECT (u.sessions_valid_after <= to_timestamp($3)) AND NOT EXISTS (SELECT 1 FROM revoked_sessions WHERE jti = $2) AS ok
         FROM users u WHERE u.id = $1`,
      [u.id, u.jti, u.iat],
    );
    const ok = rows[0]?.ok === true;
    if (this.recent.size > 5000) this.recent.clear();
    this.recent.set(u.jti, { ok, at: Date.now() });
    return ok;
  }

  /** Olvida lo cacheado (tras cerrar sesiones, para que surta efecto al instante en este proceso). */
  forget(jti?: string) {
    if (jti) this.recent.delete(jti);
    else this.recent.clear();
  }
}

export function bearer(req: FastifyRequest): string | null {
  const h = req.headers.authorization;
  return h?.startsWith('Bearer ') ? h.slice(7) : null;
}

export const authenticate = (verifier: SessionVerifier) => async (req: FastifyRequest, reply: FastifyReply) => {
  const token = bearer(req);
  if (!token) return reply.code(401).send({ error: 'No autenticado' });
  try {
    req.user = await verifier.verify(token);
  } catch {
    return reply.code(401).send({ error: 'Sesión caducada o no válida' });
  }
};

export const requireRole = (min: Role) => async (req: FastifyRequest, reply: FastifyReply) => {
  if (!req.user || !roleAtLeast(req.user.role, min)) {
    return reply.code(403).send({ error: `Necesitas rol ${min} o superior` });
  }
};
