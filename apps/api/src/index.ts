import { buildApp } from './app.js';
import { SessionVerifier } from './auth.js';
import { loadConfig } from './config.js';
import { createPool, migrate } from './db.js';
import { Engine } from './engine/engine.js';
import { EventBus, now } from './events.js';
import { McpGateway } from './mcp/gateway.js';
import { ShieldClient } from './shield.js';

const config = loadConfig();
const db = createPool(config.DATABASE_URL);
await migrate(db);

const shield = new ShieldClient(config.SHIELD_URL, config.SHIELD_SERVICE_TOKEN);
const bus = new EventBus();
const gateway = new McpGateway(db, shield);
const engine = new Engine(db, gateway, bus, shield, config);
const verifier = new SessionVerifier(config.SHIELD_URL);

const app = await buildApp({ config, db, shield, verifier, bus, gateway, engine });

// Salud de servidores MCP en vivo (sin secretos: solo comprueba que el endpoint responde).
const healthLoop = setInterval(async () => {
  try {
    const { rows } = await db.query<{ id: string; workspace_id: string; url: string; status: string }>(
      "SELECT id, workspace_id, url, status FROM mcp_servers WHERE transport = 'http'",
    );
    for (const s of rows) {
      const r = await gateway.ping(s.url);
      const status = r.online ? 'online' : 'offline';
      await db.query('UPDATE mcp_servers SET status = $2, latency_ms = $3, last_checked_at = now() WHERE id = $1', [s.id, status, r.ms]);
      bus.publish(s.workspace_id, { type: 'server.health', serverId: s.id, status, latencyMs: r.ms, at: now() });
    }
  } catch (err) {
    app.log.warn({ err }, 'health loop');
  }
}, config.HEALTH_INTERVAL_MS);

const shutdown = async () => {
  clearInterval(healthLoop);
  await app.close();
  await db.end();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: config.API_PORT, host: config.API_HOST });
