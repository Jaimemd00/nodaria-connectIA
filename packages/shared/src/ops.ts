/**
 * Operaciones (F3): monitores, señales, avisos.
 * Esquemas compartidos por la API y la web, y la lógica pura que se puede probar sin red.
 */
import { z } from 'zod';

// ---------- monitores (webs y APIs) ----------
export const MONITOR_STATUS = ['up', 'down', 'degraded', 'unknown'] as const;
export type MonitorStatus = (typeof MONITOR_STATUS)[number];

export const CreateMonitorBody = z.object({
  client: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(80),
  url: z.url().refine((u) => /^https?:\/\//.test(u), 'Solo http(s)'),
  keyword: z.string().trim().max(120).optional().transform((v) => v || null),
  expect_status: z.coerce.number().int().min(0).max(599).default(0),
  interval_s: z.coerce.number().int().min(30).max(3600).default(60),
});
export type CreateMonitor = z.infer<typeof CreateMonitorBody>;

/** Resultado de una comprobación, sin red: decide el estado a partir de lo observado. */
export function judgeCheck(input: {
  statusCode: number | null;
  ms: number;
  expectStatus: number;
  keyword: string | null;
  body: string | null;
  slowMs?: number;
}): { status: MonitorStatus; error: string | null } {
  const { statusCode, ms, expectStatus, keyword, body, slowMs = 4000 } = input;
  if (statusCode === null) return { status: 'down', error: 'Sin respuesta' };
  const okCode = expectStatus ? statusCode === expectStatus : statusCode >= 200 && statusCode < 400;
  if (!okCode) return { status: 'down', error: `Respondió ${statusCode}${expectStatus ? ` (se esperaba ${expectStatus})` : ''}` };
  if (keyword && !(body ?? '').toLowerCase().includes(keyword.toLowerCase())) {
    return { status: 'down', error: `No aparece el texto «${keyword}»` };
  }
  if (ms > slowMs) return { status: 'degraded', error: `Lenta: ${ms} ms` };
  return { status: 'up', error: null };
}

/** Días que faltan para una fecha (redondeado hacia abajo). */
export const daysUntil = (iso: string | null, now = Date.now()) =>
  iso ? Math.floor((new Date(iso).getTime() - now) / 86_400_000) : null;

// ---------- señales (eventos que envía cualquier plataforma) ----------
export const EVENT_NAME = /^[a-z0-9_.-]{1,60}$/;
export const CreateSourceBody = z.object({
  client: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(80),
});
/** Lo único que se guarda de una señal: nombre, un número opcional y una etiqueta corta. Nunca el cuerpo entero. */
export const SignalBody = z.object({
  event: z.string().trim().toLowerCase().regex(EVENT_NAME, 'Evento: minúsculas, números, _ . - (máx. 60)'),
  value: z.coerce.number().finite().optional(),
  label: z.string().trim().max(80).optional(),
});

// ---------- avisos ----------
export const RULE_KINDS = [
  'execution_failed',
  'instance_down',
  'monitor_down',
  'cert_expiring',
  'signal_missing',
  'monitor_slow',
  'domain_expiring',
  'host_resource',
  'host_silent',
  'pulso_finding',
] as const;
export type RuleKind = (typeof RULE_KINDS)[number];
export const SEVERITIES = ['info', 'warning', 'critical'] as const;
export type Severity = (typeof SEVERITIES)[number];

export const RuleScope = z.object({
  client: z.string().max(80).optional(),
  instance_id: z.string().uuid().optional(),
  workflow_id: z.string().max(80).optional(),
  monitor_id: z.string().uuid().optional(),
  source_id: z.string().uuid().optional(),
  event: z.string().regex(EVENT_NAME).optional(),
  hours: z.coerce.number().min(0.25).max(24 * 30).optional(),
  days: z.coerce.number().int().min(1).max(90).optional(),
  /** Webs lentas: milisegundos a partir de los cuales se avisa. */
  ms: z.coerce.number().int().min(500).max(60_000).optional(),
  /** Servidores: porcentaje de disco o memoria a partir del que se avisa. */
  percent: z.coerce.number().min(50).max(100).optional(),
  host_id: z.string().uuid().optional(),
  site_id: z.string().uuid().optional(),
  /** Pulso: gravedad mínima que avisa (por defecto, solo lo crítico). */
  min_severity: z.enum(['critica', 'alta']).optional(),
});
export type RuleScope = z.infer<typeof RuleScope>;

export const CreateRuleBody = z
  .object({
    name: z.string().trim().min(1).max(120),
    kind: z.enum(RULE_KINDS),
    scope: RuleScope.default({}),
    severity: z.enum(SEVERITIES).default('warning'),
    channels: z.array(z.string().uuid()).max(10).default([]),
    enabled: z.boolean().default(true),
  })
  .refine((r) => r.kind !== 'signal_missing' || (r.scope.source_id && r.scope.hours), {
    message: 'Para «sin señales» indica la fuente y las horas',
  });

export const CHANNEL_KINDS = ['push', 'telegram', 'webhook'] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];
export const CreateChannelBody = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('push'), name: z.string().trim().min(1).max(80) }),
  z.object({
    kind: z.literal('telegram'),
    name: z.string().trim().min(1).max(80),
    chat_id: z.string().trim().regex(/^-?\d{3,20}$|^@[A-Za-z0-9_]{4,64}$/, 'Chat ID numérico o @canal'),
    secret_name: z.string().regex(/^[A-Za-z0-9_.-]{1,80}$/, 'Nombre del secreto con el token del bot'),
  }),
  z.object({
    kind: z.literal('webhook'),
    name: z.string().trim().min(1).max(80),
    url: z.url().refine((u) => u.startsWith('https://') || u.startsWith('http://'), 'Solo http(s)'),
    secret_name: z.string().regex(/^[A-Za-z0-9_.-]{1,80}$/).optional(),
  }),
]);

/** Etiquetas en español para la web y los mensajes. */
export const RULE_LABEL: Record<RuleKind, string> = {
  execution_failed: 'Falla una ejecución',
  instance_down: 'Un n8n deja de responder',
  monitor_down: 'Una web o API cae',
  cert_expiring: 'Un certificado SSL va a caducar',
  signal_missing: 'Deja de llegar una señal',
  monitor_slow: 'Una web va lenta',
  domain_expiring: 'Un dominio va a caducar',
  host_resource: 'Un servidor se queda sin disco o memoria',
  host_silent: 'Un servidor deja de informar',
  pulso_finding: 'Pulso detecta un problema grave',
};

/** ¿Encaja un evento con el ámbito de una regla? Los campos vacíos del ámbito significan «cualquiera». */
export function scopeMatches(
  scope: RuleScope,
  ev: { client?: string | null; instance_id?: string; workflow_id?: string; monitor_id?: string; host_id?: string; site_id?: string },
) {
  if (scope.client && scope.client !== ev.client) return false;
  if (scope.host_id && scope.host_id !== ev.host_id) return false;
  if (scope.site_id && scope.site_id !== ev.site_id) return false;
  if (scope.instance_id && scope.instance_id !== ev.instance_id) return false;
  if (scope.workflow_id && scope.workflow_id !== ev.workflow_id) return false;
  if (scope.monitor_id && scope.monitor_id !== ev.monitor_id) return false;
  return true;
}

/** Texto de un aviso para canales de solo texto (Telegram, push). */
export function incidentText(i: { title: string; detail?: string | null; client?: string | null; status: string }) {
  const head = i.status === 'resolved' ? `✅ Resuelto: ${i.title}` : `⚠️ ${i.title}`;
  return [head, i.client ? `Cliente: ${i.client}` : null, i.detail || null].filter(Boolean).join('\n');
}

/** IPs y nombres que un monitor no puede comprobar (evita usar Connect IA para sondear la red interna). */
export function isPrivateAddress(ip: string): boolean {
  const v4 = ip.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith('::ffff:')) return isPrivateAddress(v6.slice(7));
  return v6 === '::1' || v6 === '::' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80');
}
