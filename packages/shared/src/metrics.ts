/**
 * Métricas de negocio (F4): coste de la IA, valor de las automatizaciones e informes.
 * Lógica pura, sin base de datos, para poder probarla.
 */
import { z } from 'zod';
import type { N8nExecution, ViewGraph } from './n8n';

// ---------- coste de la IA ----------
/** Precio por millón de tokens, en la moneda del workspace. `match` se busca dentro del nombre del modelo. */
export interface AiPrice {
  match: string;
  input: number;
  output: number;
}

/**
 * Precios orientativos (por millón de tokens). Cada empresa puede ajustarlos en Empresa → Precios de IA:
 * cambian a menudo y dependen del proveedor y del contrato.
 * Van del más específico al más general: gana la primera coincidencia.
 */
export const DEFAULT_AI_PRICES: AiPrice[] = [
  { match: 'opus', input: 5, output: 25 },
  { match: 'sonnet', input: 3, output: 15 },
  { match: 'haiku', input: 1, output: 5 },
  { match: 'gpt-4o-mini', input: 0.15, output: 0.6 },
  { match: 'gpt-4.1-mini', input: 0.4, output: 1.6 },
  { match: 'gpt-4.1', input: 2, output: 8 },
  { match: 'gpt-4o', input: 2.5, output: 10 },
  { match: 'gemini', input: 0.3, output: 2.5 },
  { match: 'mistral', input: 0.4, output: 2 },
];

export const AiPricesBody = z.array(
  z.object({ match: z.string().trim().toLowerCase().min(2).max(60), input: z.coerce.number().min(0).max(1000), output: z.coerce.number().min(0).max(1000) }),
).max(40);

export const priceFor = (model: string | null, prices: AiPrice[]) => {
  const m = (model ?? '').toLowerCase();
  return prices.find((p) => m.includes(p.match)) ?? null;
};

export interface TokenUsage {
  tokensIn: number;
  tokensOut: number;
  /** Modelo que más tokens ha usado en la ejecución (para mostrar uno solo). */
  model: string | null;
  byModel: Record<string, { in: number; out: number }>;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/**
 * Suma los tokens que han usado los nodos de modelo (lmChat…) en una ejecución.
 * n8n deja en la salida de esos nodos `tokenUsage` (o `tokenUsageEstimate` si el proveedor no lo da).
 * Solo se leen esos números: nunca el texto de las respuestas.
 */
export function extractTokenUsage(exec: N8nExecution, graph: ViewGraph): TokenUsage | null {
  const runData = exec.data?.resultData?.runData ?? {};
  const models = new Map(graph.nodes.filter((n) => n.role === 'model').map((n) => [n.id, n.detail ?? n.n8nType]));
  const byModel: TokenUsage['byModel'] = {};
  let found = false;
  for (const [node, runs] of Object.entries(runData)) {
    if (!models.has(node)) continue;
    const model = models.get(node) || node;
    for (const run of runs as { data?: Record<string, { json?: Record<string, unknown> }[][]> }[]) {
      for (const outputs of Object.values(run.data ?? {})) {
        for (const items of outputs ?? []) {
          for (const item of items ?? []) {
            const u = (item?.json?.tokenUsage ?? item?.json?.tokenUsageEstimate) as Record<string, unknown> | undefined;
            if (!u) continue;
            found = true;
            const slot = (byModel[model] ??= { in: 0, out: 0 });
            slot.in += num(u.promptTokens) || num(u.input_tokens) || num(u.inputTokens);
            slot.out += num(u.completionTokens) || num(u.output_tokens) || num(u.outputTokens);
          }
        }
      }
    }
  }
  if (!found) return null;
  const entries = Object.entries(byModel);
  const top = entries.sort((a, b) => b[1].in + b[1].out - (a[1].in + a[1].out))[0];
  return {
    tokensIn: entries.reduce((s, [, v]) => s + v.in, 0),
    tokensOut: entries.reduce((s, [, v]) => s + v.out, 0),
    model: top?.[0] ?? null,
    byModel,
  };
}

export function aiCost(usage: TokenUsage, prices: AiPrice[]): number {
  let total = 0;
  for (const [model, u] of Object.entries(usage.byModel)) {
    const p = priceFor(model, prices);
    if (p) total += (u.in * p.input + u.out * p.output) / 1_000_000;
  }
  return Math.round(total * 1e6) / 1e6;
}

/** Nodo y motivo del fallo de una ejecución, en una línea corta (sin datos del cliente). */
export function failureSummary(exec: N8nExecution): string | null {
  const err = exec.data?.resultData?.error as { message?: string; node?: { name?: string } } | undefined;
  if (!err) return null;
  const msg = String(err.message ?? 'Error').split('\n')[0].slice(0, 160);
  return err.node?.name ? `${err.node.name}: ${msg}` : msg;
}

// ---------- valor de las automatizaciones ----------
export const WorkflowValueBody = z.object({
  minutes_per_run: z.coerce.number().min(0).max(1440),
  unit: z.string().trim().max(60).optional().transform((v) => v || null),
});

/** Horas ahorradas y su valor en dinero. */
export function savings(successRuns: number, minutesPerRun: number, hourlyRate: number) {
  const hours = (successRuns * minutesPerRun) / 60;
  return { hours: Math.round(hours * 10) / 10, value: Math.round(hours * hourlyRate * 100) / 100 };
}

// ---------- periodos ----------
export const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
export function previousMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}
export function monthLabel(month: string, locale = 'es-ES') {
  const [y, m] = month.split('-').map(Number);
  const s = new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return s.charAt(0).toUpperCase() + s.slice(1);
}
/** Variación en % entre dos valores (null si no hay base para comparar). */
export const change = (now: number, before: number) => (before > 0 ? Math.round(((now - before) / before) * 100) : null);
