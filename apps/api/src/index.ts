import { buildApp } from './app.js';
import { SessionVerifier } from './auth.js';
import { BillingService } from './billing/service.js';
import { loadConfig } from './config.js';
import { createPool, migrate } from './db.js';
import { EventBus, now } from './events.js';
import { McpGateway } from './mcp/gateway.js';
import { N8nAccess } from './n8n/access.js';
import { N8nSync } from './n8n/sync.js';
import { ShieldClient } from './shield.js';
import { ActionService } from './ops/actions.js';
import { AlertEngine } from './ops/alerts.js';
import { MonitorRunner } from './ops/monitors.js';
import { Notifier } from './ops/notifier.js';
import { PushService } from './ops/push.js';
import { OnCallAgent } from './ops/oncall.js';
import { PulsoEngine } from './pulso/engine.js';
import { ShopAgentService } from './agent/service.js';

const config = loadConfig();
const db = createPool(config.DATABASE_URL);
await migrate(db);

const shield = new ShieldClient(config.SHIELD_URL, config.SHIELD_SERVICE_TOKEN);
const bus = new EventBus();
const gateway = new McpGateway(db, shield);
const verifier = new SessionVerifier(config.SHIELD_URL, db);
const n8nAccess = new N8nAccess(db, shield);
// El logger real se asigna tras crear la app; hasta entonces, consola.
const n8nSync = new N8nSync(db, n8nAccess, bus, console as unknown as import("fastify").FastifyBaseLogger, config.N8N_SYNC_INTERVAL_MS, config.N8N_WORKFLOWS_SYNC_MS);

const log = console as unknown as import('fastify').FastifyBaseLogger;
const push = new PushService(db, config.VAPID_SUBJECT, log);
await push.init();
const notifier = new Notifier(db, shield, push, config.PUBLIC_URL, log);
const alerts = new AlertEngine(db, bus, notifier, log);
const monitors = new MonitorRunner(db, bus, log, config.ALLOW_PRIVATE_MONITORS);
const actions = new ActionService(db, shield, n8nAccess, n8nSync, push, bus, config.PUBLIC_URL, log);
const expireTimer = setInterval(() => void actions.expire().catch(() => {}), 60_000);
const pulso = new PulsoEngine(db, shield, bus, alerts, config, log);
const oncall = new OnCallAgent(db, shield, bus, actions, config, log);
const agents = new ShopAgentService(db, shield, bus, actions, push, config, log);

const billing = new BillingService(db, shield, push, config, log);

const app = await buildApp({ config, db, shield, verifier, bus, gateway, n8nAccess, n8nSync, push, notifier, alerts, monitors, actions, pulso, agents, billing });

// Salud de servidores MCP (sin secretos: solo comprueba que el endpoint responde).
const mcpHealth = setInterval(async () => {
  try {
    const { rows } = await db.query<{ id: string; workspace_id: string; url: string }>(
      "SELECT id, workspace_id, url FROM mcp_servers WHERE transport = 'http'",
    );
    for (const s of rows) {
      const r = await gateway.ping(s.url);
      const status = r.online ? 'online' : 'offline';
      await db.query('UPDATE mcp_servers SET status = $2, latency_ms = $3, last_checked_at = now() WHERE id = $1', [s.id, status, r.ms]);
      bus.publish(s.workspace_id, { type: 'server.health', serverId: s.id, status, latencyMs: r.ms, at: now() });
    }
  } catch (err) {
    app.log.warn({ err }, 'mcp health');
  }
}, config.HEALTH_INTERVAL_MS);

await app.listen({ port: config.API_PORT, host: config.API_HOST });
n8nSync.start();
alerts.start();
monitors.start();
pulso.start();
oncall.start();

const shutdown = async () => {
  clearInterval(mcpHealth);
  n8nSync.stop();
  alerts.stop();
  monitors.stop();
  pulso.stop();
  oncall.stop();
  clearInterval(expireTimer);
  await app.close();
  await db.end();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
