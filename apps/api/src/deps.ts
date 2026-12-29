import type { SessionVerifier } from './auth.js';
import type { BillingService } from './billing/service.js';
import type { Config } from './config.js';
import type { Db } from './db.js';
import type { EventBus } from './events.js';
import type { McpGateway } from './mcp/gateway.js';
import type { N8nAccess } from './n8n/access.js';
import type { N8nSync } from './n8n/sync.js';
import type { ShieldClient } from './shield.js';
import type { ActionService } from './ops/actions.js';
import type { AlertEngine } from './ops/alerts.js';
import type { MonitorRunner } from './ops/monitors.js';
import type { Notifier } from './ops/notifier.js';
import type { PushService } from './ops/push.js';
import type { PulsoEngine } from './pulso/engine.js';
import type { ShopAgentService } from './agent/service.js';

export interface Deps {
  config: Config;
  db: Db;
  shield: ShieldClient;
  verifier: SessionVerifier;
  bus: EventBus;
  gateway: McpGateway;
  n8nAccess: N8nAccess;
  n8nSync: N8nSync;
  push: PushService;
  notifier: Notifier;
  alerts: AlertEngine;
  monitors: MonitorRunner;
  actions: ActionService;
  pulso: PulsoEngine;
  agents: ShopAgentService;
  billing: BillingService;
}
