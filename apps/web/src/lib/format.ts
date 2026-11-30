const rtf = new Intl.RelativeTimeFormat('es', { numeric: 'auto' });

export function ago(iso: string | null | undefined): string {
  if (!iso) return 'nunca';
  const diff = (new Date(iso).getTime() - Date.now()) / 1000;
  const abs = Math.abs(diff);
  if (abs < 60) return rtf.format(Math.round(diff), 'second');
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  return rtf.format(Math.round(diff / 86400), 'day');
}

export const time = (iso: string) =>
  new Date(iso).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export const dateTime = (iso: string) => {
  const d = new Date(iso);
  const day = d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }).replace('.', '');
  const hm = d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  return `${day} ${hm}`;
};

export const RISK_LABEL: Record<string, string> = {
  read: 'Lectura',
  write: 'Escritura',
  destructive: 'Destructiva',
  unknown: 'Sin clasificar',
};

export const ROLE_LABEL: Record<string, string> = {
  owner: 'Propietario',
  admin: 'Administrador',
  editor: 'Editor',
  operator: 'Operador',
  viewer: 'Lector',
};

export const EXEC_LABEL: Record<string, string> = {
  success: 'Correcta',
  error: 'Con error',
  crashed: 'Caída',
  running: 'En curso',
  waiting: 'Esperando',
  new: 'En cola',
  canceled: 'Cancelada',
  unknown: 'Desconocido',
};

export const MODE_LABEL: Record<string, string> = {
  webhook: 'Webhook',
  trigger: 'Disparador',
  manual: 'Manual',
  retry: 'Reintento',
  integrated: 'Desde otro workflow',
  chat: 'Chat',
  error: 'Por error',
  cli: 'CLI',
  internal: 'Interna',
  evaluation: 'Evaluación',
};

export const INSTANCE_LABEL: Record<string, string> = {
  online: 'Conectado',
  offline: 'Sin respuesta',
  unauthorized: 'Clave rechazada',
  unknown: 'Sin comprobar',
};

export const duration = (ms: number | null | undefined) =>
  ms == null ? '—' : ms < 1000 ? `${ms} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`;

export const money = (n: number | null | undefined, currency = 'EUR') =>
  n == null ? '—' : n.toLocaleString('es-ES', { style: 'currency', currency, maximumFractionDigits: n !== 0 && Math.abs(n) < 10 ? 2 : 0 });

export const pct = (n: number | null | undefined) => (n == null ? '—' : `${n.toLocaleString('es-ES', { maximumFractionDigits: 2 })} %`);
