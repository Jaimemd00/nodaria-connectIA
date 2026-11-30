import type { SessionVerifier } from './auth.js';
import type { Config } from './config.js';
import type { Db } from './db.js';
import type { Engine } from './engine/engine.js';
import type { EventBus } from './events.js';
import type { McpGateway } from './mcp/gateway.js';
import type { ShieldClient } from './shield.js';

export interface Deps {
  config: Config;
  db: Db;
  shield: ShieldClient;
  verifier: SessionVerifier;
  bus: EventBus;
  gateway: McpGateway;
  engine: Engine;
}
