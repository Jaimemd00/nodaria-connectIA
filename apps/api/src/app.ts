import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyError } from 'fastify';
import { ZodError } from 'zod';
import type { Deps } from './deps.js';
import accountRoutes from './routes/account.js';
import approvalRoutes from './routes/approvals.js';
import mcpRoutes from './routes/mcp.js';
import portalRoutes from './routes/portal.js';
import memberRoutes from './routes/members.js';
import authRoutes from './routes/auth.js';
import liveRoutes from './routes/live.js';
import metricsRoutes from './routes/metrics.js';
import n8nRoutes from './routes/n8n.js';
import opsRoutes from './routes/ops.js';
import secretRoutes from './routes/secrets.js';
import securityRoutes from './routes/security.js';
import serverRoutes from './routes/servers.js';
import pulsoRoutes from './routes/pulso.js';
import billingRoutes from './routes/billing.js';
import hostRoutes from './routes/hosts.js';
import shopAgentRoutes from './routes/shop-agents.js';
import { ShieldError } from './shield.js';

export async function buildApp(deps: Deps) {
  const app = Fastify({
    logger: {
      level: deps.config.LOG_LEVEL,
      // Nunca registrar cabeceras de autenticación ni cuerpos (pueden llevar secretos).
      redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-service-token"]'],
    },
    bodyLimit: 1_048_576,
    trustProxy: true,
  });

  await app.register(helmet, { contentSecurityPolicy: false });
  // Las rutas públicas (widget del Agente Connect, sello y escáner) se usan desde otras webs: aceptan
  // cualquier origen, sin credenciales; el agente comprueba después las webs autorizadas de cada tienda.
  const origins = deps.config.CORS_ORIGIN.split(',').map((s) => s.trim());
  const OPEN = /^\/v1\/(agent|seal|public)\//;
  await app.register(cors, {
    delegator: (req, cb) => cb(null, { origin: OPEN.test(req.url ?? '') ? true : origins, credentials: false }),
  });
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute' });
  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });

  app.setErrorHandler((err: FastifyError | Error, req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({ error: 'Datos no válidos', issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    }
    if (err instanceof ShieldError) {
      req.log.warn({ status: err.status }, `shield: ${err.message}`);
      return reply.code(err.status === 503 ? 503 : err.status >= 500 ? 502 : err.status).send({ error: err.message });
    }
    const status = (err as FastifyError).statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    return reply.code(status).send({ error: status >= 500 ? 'Error interno' : err.message });
  });

  app.get('/health', async () => {
    const shield = await deps.shield.health().then(() => 'ok').catch(() => 'down');
    const db = await deps.db.query('SELECT 1').then(() => 'ok').catch(() => 'down');
    return { ok: shield === 'ok' && db === 'ok', shield, db };
  });

  for (const routes of [authRoutes, accountRoutes, opsRoutes, pulsoRoutes, hostRoutes, shopAgentRoutes, billingRoutes, metricsRoutes, approvalRoutes, mcpRoutes, portalRoutes, memberRoutes, secretRoutes, serverRoutes, n8nRoutes, securityRoutes, liveRoutes]) {
    await app.register(async (scope) => routes(scope, deps));
  }
  return app;
}
