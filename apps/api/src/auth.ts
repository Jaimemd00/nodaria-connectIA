import type { FastifyReply, FastifyRequest } from 'fastify';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { roleAtLeast, type Role } from '@nodaria/connect-shared';

export interface SessionUser {
  id: string;
  workspaceId: string;
  role: Role;
  email: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser;
  }
}

export class SessionVerifier {
  private jwks: ReturnType<typeof createRemoteJWKSet>;

  constructor(shieldUrl: string) {
    // Las claves públicas se cachean: verificar una sesión no requiere llamar a Shield.
    this.jwks = createRemoteJWKSet(new URL('/v1/jwks', shieldUrl), { cooldownDuration: 30_000, cacheMaxAge: 600_000 });
  }

  async verify(token: string): Promise<SessionUser> {
    const { payload } = await jwtVerify(token, this.jwks, {
      issuer: 'nodaria-connect-shield',
      audience: 'connect-api',
      algorithms: ['EdDSA'],
    });
    return {
      id: String(payload.sub),
      workspaceId: String(payload.ws),
      role: payload.role as Role,
      email: String(payload.email),
    };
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
