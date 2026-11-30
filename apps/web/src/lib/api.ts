/** Cliente de la API. La sesión vive en sessionStorage (se borra al cerrar la pestaña) y se renueva sola. */
import { create } from 'zustand';

export interface Session {
  token: string;
  workspace: { id: string; name: string };
  role: 'owner' | 'admin' | 'editor' | 'operator' | 'viewer';
  email: string;
}

interface AuthState {
  session: Session | null;
  setSession: (s: Session | null) => void;
}

const KEY = 'connect.session';
const stored = (() => {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Session | null;
  } catch {
    return null;
  }
})();

export const useAuth = create<AuthState>((set) => ({
  session: stored,
  setSession: (session) => {
    if (session) sessionStorage.setItem(KEY, JSON.stringify(session));
    else sessionStorage.removeItem(KEY);
    set({ session });
  },
}));

export class ApiError extends Error {
  constructor(public status: number, message: string, public data: Record<string, unknown> = {}) {
    super(message);
  }
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const token = useAuth.getState().session?.token;
  const res = await fetch(path, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 401 && token) useAuth.getState().setSession(null);
  if (!res.ok) {
    const issues = data.issues as { message: string }[] | undefined;
    const msg = (data.error as string) ?? res.statusText;
    throw new ApiError(res.status, issues?.length ? `${msg}: ${issues.map((i) => i.message).join('; ')}` : msg, data);
  }
  return data as T;
}

/** Renueva el token cada 10 minutos (caduca a los 15). */
export function startSessionRefresh(): () => void {
  const t = setInterval(async () => {
    const s = useAuth.getState().session;
    if (!s) return;
    try {
      const r = await api<{ token: string }>('POST', '/v1/auth/refresh');
      useAuth.getState().setSession({ ...s, token: r.token });
    } catch {
      /* el 401 ya cierra la sesión */
    }
  }, 10 * 60 * 1000);
  return () => clearInterval(t);
}

// ---------- tipos de la API ----------
import type { AgentInfo, ExecutionView, McpInfo, ViewGraph } from '@nodaria/connect-shared';
export type { ExecutionView };

export interface Instance {
  id: string;
  name: string;
  client: string;
  base_url: string;
  status: 'online' | 'offline' | 'unauthorized' | 'unknown';
  latency_ms: number | null;
  last_error: string | null;
  last_sync_at: string | null;
  workflows: number;
  active_workflows: number;
  executions_24h: number;
  errors_24h: number;
}
export interface WorkflowRow {
  instance_id: string;
  client: string;
  instance_name: string;
  n8n_id: string;
  name: string;
  active: boolean;
  tags: string[];
  triggers: string[];
  agent_count: number;
  exposes_mcp: boolean;
  consumes_mcp: boolean;
  node_count: number;
  last_status: string | null;
  last_started_at: string | null;
  executions_24h: number;
  errors_24h: number;
}
export interface ExecutionRow {
  id: string;
  instance_id?: string;
  client?: string;
  workflow_id?: string;
  workflow_name?: string;
  status: string;
  mode: string | null;
  started_at: string | null;
  stopped_at: string | null;
  ms: number | null;
}
export interface WorkflowDetail {
  instance_id: string;
  n8n_id: string;
  name: string;
  active: boolean;
  client: string;
  instance_name: string;
  tags: string[];
  triggers: string[];
  graph: ViewGraph;
  agents: AgentInfo[];
  mcp: McpInfo;
  editor_url: string;
  synced_at: string;
  executions: ExecutionRow[];
}
export interface AgentRow {
  instance_id: string;
  client: string;
  workflow_id: string;
  workflow_name: string;
  active: boolean;
  agent: AgentInfo;
  last_status: string | null;
  last_started_at: string | null;
}
export interface McpServerRow {
  instance_id: string;
  client: string;
  workflow_id: string;
  workflow_name: string;
  active: boolean;
  exposes: { node: string; path: string | null; tools: string[] };
}
export interface McpServer {
  id: string;
  name: string;
  url: string;
  auth_secret: string | null;
  status: 'online' | 'offline' | 'unknown';
  latency_ms: number | null;
  tool_count: number;
  last_discovered_at: string | null;
}
export interface Tool {
  id: string;
  server_id: string;
  server_name: string;
  name: string;
  description: string | null;
  input_schema: { properties?: Record<string, { type?: string; description?: string; default?: unknown; enum?: string[] }>; required?: string[] };
  risk: 'read' | 'write' | 'destructive' | 'unknown';
}
export interface Secret {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
  last_used_at: string | null;
}
export interface AuditEvent {
  seq: number;
  ts: string;
  actor: string;
  action: string;
  object: string;
  data: Record<string, unknown>;
  hash: string;
}

/** Cierra la sesión en el servidor (deja de valer al instante) y en este dispositivo. */
export async function logout(): Promise<void> {
  try {
    await api('POST', '/v1/auth/logout');
  } catch {
    /* aunque falle la red, la sesión local se borra igualmente */
  }
  useAuth.getState().setSession(null);
  location.hash = '/panel';
}

export interface Me {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  job_title: string | null;
  role: Session['role'];
  created_at: string;
  last_login_at: string | null;
  totp_enabled_at: string | null;
  recovery_left: number;
  workspace: string;
  mfa: boolean;
}
export interface WorkspaceInfo {
  id: string;
  name: string;
  slug: string;
  plan: string;
  legal_name: string | null;
  tax_id: string | null;
  website: string | null;
  contact_email: string | null;
  phone: string | null;
  address: string | null;
  hourly_rate: number;
  currency: string;
  created_at: string;
  stats: { members: number; instances: number; clients: number; workflows: number };
}
