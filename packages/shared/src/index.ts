/**
 * Tipos y esquemas compartidos entre la API y la web de Nodaria Connect IA.
 */
import { z } from 'zod';
import type { InstanceStatus } from './n8n';

export * from './n8n';
export * from './ops';
export * from './metrics';
export * from './pulso';

// ---------- roles ----------
export const ROLES = ['viewer', 'operator', 'editor', 'admin', 'owner'] as const;
export type Role = (typeof ROLES)[number];
export const roleAtLeast = (role: Role, min: Role) => ROLES.indexOf(role) >= ROLES.indexOf(min);

// ---------- instancias de n8n ----------
export const CreateInstanceBody = z.object({
  name: z.string().min(1).max(80),
  client: z.string().min(1).max(80),
  baseUrl: z
    .url()
    .refine((u) => /^https?:\/\//.test(u), 'Solo http(s)')
    .transform((u) => u.replace(/\/+$/, '').replace(/\/api\/v1$/, '')),
  apiKey: z.string().min(20).max(2000),
});

/** Permisos mínimos que debe tener la clave de API de n8n que se da a Connect IA. */
export const N8N_API_SCOPES = [
  'workflow:list',
  'workflow:read',
  'workflow:activate',
  'workflow:deactivate',
  'execution:list',
  'execution:read',
  'execution:retry',
  'execution:stop',
  'tag:list',
] as const;

// ---------- eventos en vivo ----------
export type LiveEvent =
  | { type: 'instance.health'; instanceId: string; status: InstanceStatus; latencyMs?: number; error?: string; at: string }
  | { type: 'workflows.synced'; instanceId: string; count: number; at: string }
  | {
      type: 'execution.updated';
      instanceId: string;
      client: string;
      workflowId: string;
      workflowName: string;
      executionId: string;
      status: string;
      mode: string | null;
      startedAt: string | null;
      ms: number | null;
      error: string | null;
      isNew: boolean;
      at: string;
    }
  | { type: 'server.health'; serverId: string; status: 'online' | 'offline' | 'unknown'; latencyMs?: number; at: string }
  | { type: 'monitor.updated'; monitorId: string; client: string; status: string; latencyMs: number | null; changed: boolean; error: string | null; at: string }
  | { type: 'signal.received'; sourceId: string; client: string; event: string; value: number | null; at: string }
  | { type: 'approval.updated'; approvalId: string; status: 'pending' | 'approved' | 'denied' | 'expired' | 'failed'; summary: string; at: string }
  | { type: 'pulso.updated'; siteId: string; client: string; status: 'running' | 'done' | 'failed'; score: number | null; at: string }
  | { type: 'host.updated'; hostId: string; client: string; diskPct: number | null; memPct: number | null; at: string }
  | { type: 'agent.message'; agentId: string; conversationId: string; role: 'visitor' | 'agent' | 'system' | 'owner'; handoff: boolean; at: string }
  | { type: 'incident.updated'; incidentId: string; status: 'open' | 'acknowledged' | 'resolved'; severity: string; title: string; client: string | null; at: string };

// ---------- servidores MCP ----------
export const TOOL_RISKS = ['read', 'write', 'destructive', 'unknown'] as const;
export type ToolRisk = (typeof TOOL_RISKS)[number];

export const CreateServerBody = z.object({
  name: z.string().min(1).max(80),
  url: z.url().refine((u) => /^https?:\/\//.test(u), 'Solo http(s)'),
  authSecret: z.string().regex(/^[A-Za-z0-9_.-]{1,80}$/).nullable().optional(),
});

export const SECRET_NAME = /^[A-Za-z0-9_.-]{1,80}$/;
