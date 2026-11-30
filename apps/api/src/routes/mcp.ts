/** Endpoint MCP de Connect IA: POST /mcp con `Authorization: Bearer cnx_…` (token creado en Tu perfil). */
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import type { FastifyInstance } from 'fastify';
import type { Deps } from '../deps.js';
import { buildConnectServer, type McpPrincipal } from '../mcp/connect-server.js';
import { sha256 } from './account.js';

export default async function mcpRoutes(app: FastifyInstance, deps: Deps) {
  const { db } = deps;
  const handler = createMcpHandler((ctx) => buildConnectServer(deps, ctx.authInfo!.extra as unknown as McpPrincipal));
  const node = toNodeHandler(handler);

  async function principal(header: string | undefined): Promise<McpPrincipal | null> {
    const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token.startsWith('cnx_')) return null;
    const { rows } = await db.query<McpPrincipal>(
      `UPDATE api_tokens t SET last_used_at = now() FROM users u, memberships m
        WHERE t.token_hash = $1 AND (t.expires_at IS NULL OR t.expires_at > now())
          AND u.id = t.user_id AND m.user_id = t.user_id AND m.workspace_id = t.workspace_id
        RETURNING t.id AS "tokenId", t.name AS "tokenName", t.workspace_id AS "workspaceId", t.user_id AS "userId", u.email, t.can_act AS "canAct"`,
      [sha256(token)],
    );
    return rows[0] ?? null;
  }

  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/mcp',
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
    handler: async (req, reply) => {
      const p = await principal(req.headers.authorization);
      if (!p) {
        return reply
          .code(401)
          .header('www-authenticate', 'Bearer realm="Nodaria Connect IA"')
          .send({ error: 'Falta un token de acceso válido. Créalo en Connect IA → Tu perfil → Acceso para agentes.' });
      }
      (req.raw as unknown as { auth: unknown }).auth = { token: 'oculto', clientId: p.tokenId, scopes: p.canAct ? ['read', 'act'] : ['read'], extra: p };
      reply.hijack();
      await node(req.raw, reply.raw, req.body);
    },
  });
}
