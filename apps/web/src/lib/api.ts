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
export interface WorkflowSummary {
  id: string;
  name: string;
  description: string;
  current_version: number;
  updated_at: string;
  last_status: string | null;
  run_count: number;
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
