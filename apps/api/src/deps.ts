import type { SessionVerifier } from './auth.js';
import type { Config } from './config.js';
import type { Db } from './db.js';
import type { EventBus } from './events.js';
import type { McpGateway } from './mcp/gateway.js';
import type { N8nAccess } from './n8n/access.js';
import type { N8nSync } from './n8n/sync.js';
import type { ShieldClient } from './shield.js';

export interface Deps {
  config: Config;
  db: Db;
  shield: ShieldClient;
  verifier: SessionVerifier;
  bus: EventBus;
  gateway: McpGateway;
  n8nAccess: N8nAccess;
  n8nSync: N8nSync;
}
