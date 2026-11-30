/** Conexión en vivo: WebSocket autenticado con reconexión automática y suscriptores. */
import type { LiveEvent } from '@nodaria/connect-shared';
import { create } from 'zustand';
import { api, useAuth } from './api';

type Listener = (e: LiveEvent) => void;

interface LiveState {
  connected: boolean;
  /** Incidencias sin resolver (para el globo de «Avisos»). */
  openIncidents: number;
  /** Peticiones de aprobación pendientes. */
  pendingApprovals: number;
  serverHealth: Record<string, { status: string; latencyMs?: number }>;
}

export const useLive = create<LiveState>(() => ({ connected: false, openIncidents: 0, pendingApprovals: 0, serverHealth: {} }));

export function refreshIncidentCount() {
  api<{ open: number }>('GET', '/v1/incidents?limit=1')
    .then((r) => useLive.setState({ openIncidents: r.open }))
    .catch(() => {});
  api<{ approvals: unknown[] }>('GET', '/v1/approvals')
    .then((r) => useLive.setState({ pendingApprovals: r.approvals.length }))
    .catch(() => {});
}

const listeners = new Set<Listener>();
let socket: WebSocket | null = null;
let retry = 0;
let stopped = true;

export function onLive(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function connect() {
  const token = useAuth.getState().session?.token;
  if (!token || stopped) return;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/v1/live`);
  socket = ws;
  ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token: useAuth.getState().session?.token }));
  ws.onmessage = (m) => {
    if (socket !== ws) return;
    const e = JSON.parse(m.data as string) as LiveEvent | { type: 'hello' };
    if (e.type === 'hello') {
      retry = 0;
      useLive.setState({ connected: true });
      refreshIncidentCount();
      return;
    }
    if (e.type === 'incident.updated' || e.type === 'approval.updated') refreshIncidentCount();
    if (e.type === 'server.health') {
      useLive.setState((s) => ({ serverHealth: { ...s.serverHealth, [e.serverId]: { status: e.status, latencyMs: e.latencyMs } } }));
    }
    listeners.forEach((fn) => fn(e));
  };
  ws.onclose = () => {
    // Un socket antiguo (cerrado al reiniciar) no debe reconectar ni tocar el estado.
    if (socket !== ws) return;
    useLive.setState({ connected: false });
    socket = null;
    if (!stopped) setTimeout(connect, Math.min(15000, 500 * 2 ** retry++));
  };
}

export function startLive(): () => void {
  stopped = false;
  connect();
  return () => {
    stopped = true;
    const s = socket;
    socket = null;
    s?.close();
  };
}
