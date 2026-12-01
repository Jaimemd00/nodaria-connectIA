/**
 * Pulso: la nota de 0 a 100 de la presencia digital de cada negocio.
 * Aquí vive lo que comparten la API y la web: pilares, gravedades, cómo se calcula la nota,
 * los esquemas de entrada y los textos para el cliente. Sin red: todo se puede probar.
 */
import { z } from 'zod';

// ---------- pilares ----------
export const PILLARS = ['operacion', 'seguridad', 'rendimiento', 'seo', 'cumplimiento', 'ia'] as const;
export type Pillar = (typeof PILLARS)[number];

export const PILLAR_LABEL: Record<Pillar, string> = {
  operacion: 'Operación',
  seguridad: 'Seguridad',
  rendimiento: 'Velocidad',
  seo: 'Google (SEO)',
  cumplimiento: 'Legal',
  ia: 'Visibilidad en IA',
};

/** Qué pregunta responde cada pilar, en palabras del cliente. */
export const PILLAR_QUESTION: Record<Pillar, string> = {
  operacion: '¿Funciona todo lo que tiene que funcionar?',
  seguridad: '¿Está protegida mi web?',
  rendimiento: '¿Carga rápido en el móvil?',
  seo: '¿Me encuentran en Google?',
  cumplimiento: '¿Cumplo la ley?',
  ia: '¿Me recomiendan ChatGPT y compañía?',
};

/** Peso de cada pilar en la nota global (se reparte entre los pilares que se han medido). */
export const PILLAR_WEIGHT: Record<Pillar, number> = {
  operacion: 20,
  seguridad: 25,
  rendimiento: 12,
  seo: 18,
  cumplimiento: 15,
  ia: 10,
};

// ---------- hallazgos ----------
export const SEVERITIES_PULSO = ['critica', 'alta', 'media', 'leve', 'ok'] as const;
export type PulsoSeverity = (typeof SEVERITIES_PULSO)[number];
export const SEVERITY_LABEL: Record<PulsoSeverity, string> = {
  critica: 'Crítico',
  alta: 'Alto',
  media: 'Medio',
  leve: 'Leve',
  ok: 'Correcto',
};
const PENALTY: Record<PulsoSeverity, number> = { critica: 45, alta: 18, media: 7, leve: 2, ok: 0 };

export interface Finding {
  pillar: Pillar;
  /** Identificador estable de la comprobación (p. ej. «sec.exposed.env»). */
  key: string;
  severity: PulsoSeverity;
  /** Qué pasa, en una frase y sin jerga. */
  title: string;
  /** Qué riesgo tiene para el negocio. */
  risk: string;
  /** Cómo se arregla. */
  fix: string;
  /** Dato que lo demuestra (cabecera, URL, valor medido…). Nunca contenido privado del cliente. */
  evidence?: string | null;
  /** Para ordenar las mejoras: cuánto gana el negocio (1–5) y cuánto cuesta hacerlo (1–5). */
  impact?: number;
  effort?: number;
}

const rank = (s: PulsoSeverity) => SEVERITIES_PULSO.indexOf(s);
export const bySeverity = (a: Finding, b: Finding) => rank(a.severity) - rank(b.severity) || (b.impact ?? 0) - (a.impact ?? 0);

/** Nota de un pilar: se parte de 100 y se resta por cada problema. Un crítico la deja por debajo de 40. */
export function pillarScore(findings: Finding[]): number {
  let score = 100;
  let critical = false;
  for (const f of findings) {
    score -= PENALTY[f.severity];
    if (f.severity === 'critica') critical = true;
  }
  score = Math.max(0, Math.round(score));
  return critical ? Math.min(score, 39) : score;
}

export type PillarScores = Partial<Record<Pillar, number>>;

/** Nota global: media ponderada de los pilares medidos. */
export function pulsoScore(scores: PillarScores): number | null {
  let sum = 0;
  let weight = 0;
  for (const p of PILLARS) {
    const s = scores[p];
    if (s === undefined || s === null) continue;
    sum += s * PILLAR_WEIGHT[p];
    weight += PILLAR_WEIGHT[p];
  }
  return weight ? Math.round(sum / weight) : null;
}

/** Puntuaciones de todos los pilares presentes en una lista de hallazgos. */
export function scoreFindings(findings: Finding[], measured: Pillar[]): { pillars: PillarScores; score: number | null } {
  const pillars: PillarScores = {};
  for (const p of measured) pillars[p] = pillarScore(findings.filter((f) => f.pillar === p));
  return { pillars, score: pulsoScore(pillars) };
}

export type Grade = 'forma' | 'bien' | 'atencion' | 'riesgo';
export function grade(score: number | null): Grade | null {
  if (score === null) return null;
  return score >= 85 ? 'forma' : score >= 70 ? 'bien' : score >= 50 ? 'atencion' : 'riesgo';
}
export const GRADE_LABEL: Record<Grade, string> = {
  forma: 'En forma',
  bien: 'Bien, con mejoras',
  atencion: 'Necesita atención',
  riesgo: 'En riesgo',
};

/** Las mejoras más rentables: primero lo grave, luego lo que más gana con menos esfuerzo. */
export function topActions(findings: Finding[], n = 5): Finding[] {
  // La gravedad manda: un crítico siempre va antes que un leve, aunque este sea más fácil.
  const value = (f: Finding) => (5 - rank(f.severity)) * 4 + (f.impact ?? 2) - (f.effort ?? 2) * 0.6;
  return findings
    .filter((f) => f.severity !== 'ok')
    .sort((a, b) => value(b) - value(a))
    .slice(0, n);
}

// ---------- precios de arreglo (orientativos, editables por Nodaria) ----------
/** Precio cerrado por defecto para «¿Lo arregla Nodaria?», según la familia de la comprobación. */
export const FIX_PRICE: Record<string, number> = {
  'sec.exposed': 90,
  'sec.cms': 60,
  'sec.tls': 40,
  'sec.https': 40,
  'sec.mixed': 50,
  'sec.mail': 60,
  'sec.domain': 0,
  'sec.headers': 45,
  'sec.cookies': 30,
  'sec.version': 25,
  'sec.blacklist': 150,
  'perf.images': 70,
  'perf.compression': 35,
  'perf.cache': 35,
  'perf.weight': 80,
  'perf.ttfb': 90,
  'perf.cwv': 120,
  'seo.title': 40,
  'seo.description': 40,
  'seo.h1': 30,
  'seo.alt': 45,
  'seo.broken': 50,
  'seo.sitemap': 30,
  'seo.robots': 25,
  'seo.canonical': 30,
  'seo.schema': 90,
  'seo.noindex': 30,
  'seo.lang': 15,
  'seo.viewport': 40,
  'seo.og': 30,
  'legal.cookies': 120,
  'legal.consent': 150,
  'legal.texts': 90,
  'legal.a11y': 250,
  'legal.a11y_statement': 60,
  'legal.verifactu': 450,
  'ia.llms': 40,
  'ia.schema': 90,
  'ia.visibility': 150,
  'ia.product': 120,
  'op.uptime': 0,
  'op.automations': 0,
};
export function fixPrice(key: string, overrides?: Record<string, number> | null): number | null {
  const fam = key.split('.').slice(0, 2).join('.');
  const v = overrides?.[key] ?? overrides?.[fam] ?? FIX_PRICE[key] ?? FIX_PRICE[fam];
  return v === undefined || v === 0 ? null : v;
}

// ---------- esquemas ----------
const HostUrl = z
  .url()
  .refine((u) => /^https?:\/\//.test(u), 'Solo http(s)')
  .transform((u) => {
    const x = new URL(u);
    return `${x.protocol}//${x.host}${x.pathname.replace(/\/+$/, '') || ''}`;
  });

const SiteFields = {
  client: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(80),
  url: HostUrl,
  /** El cliente ha autorizado por contrato las comprobaciones de seguridad sobre su web. */
  authorized: z.boolean(),
  is_shop: z.boolean(),
  /** Cómo se llama el negocio, para detectarlo en las respuestas de los asistentes de IA. */
  brand_names: z.array(z.string().trim().min(2).max(80)).max(6),
  competitors: z.array(z.string().trim().min(2).max(80)).max(10),
  city: z.string().trim().max(80).nullable().transform((v) => v || null),
};
export const CreateSiteBody = z.object({
  ...SiteFields,
  authorized: SiteFields.authorized.default(false),
  is_shop: SiteFields.is_shop.default(false),
  brand_names: SiteFields.brand_names.default([]),
  competitors: SiteFields.competitors.default([]),
  city: SiteFields.city.optional().transform((v) => v || null),
});
/** Al editar solo cambia lo que se envía (sin valores por defecto que pisen lo guardado). */
export const UpdateSiteBody = z
  .object(SiteFields)
  .partial()
  .extend({
    verifactu_ready: z.boolean().nullable().optional(),
    seal_enabled: z.boolean().optional(),
    scan_interval_days: z.coerce.number().int().min(1).max(31).optional(),
  });

export const AiQuestionBody = z.object({ question: z.string().trim().min(8).max(240) });

export const PublicScanBody = z.object({
  url: z.string().trim().min(4).max(300),
  email: z.email().max(160).optional().or(z.literal('').transform(() => undefined)),
  /** Acepta que Nodaria le escriba con el informe completo. */
  consent: z.boolean().default(false),
});

/** Acepta «midominio.es» o «https://midominio.es/tienda» y devuelve una URL https normalizada. */
export function normalizeSiteUrl(input: string): string | null {
  let s = input.trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    if (!u.hostname.includes('.') || u.hostname.endsWith('.')) return null;
    if (u.username || u.password) return null;
    return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

/** Dominio «registrable» aproximado (ejemplo.com.es → ejemplo.com.es; tienda.ejemplo.es → ejemplo.es). */
export function registrableDomain(host: string): string {
  const parts = host.toLowerCase().replace(/^www\./, '').split('.');
  if (parts.length <= 2) return parts.join('.');
  const sld = parts[parts.length - 2];
  const second = ['com', 'org', 'net', 'gob', 'edu', 'nom', 'co'];
  return (second.includes(sld) ? parts.slice(-3) : parts.slice(-2)).join('.');
}

/** Quita acentos y pasa a minúsculas, para buscar nombres en textos. */
export const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

/** ¿Nombra un texto al negocio? Busca sus nombres y su dominio, sin acentos ni mayúsculas. */
export function mentions(text: string, names: string[], domain?: string | null): boolean {
  const t = fold(text);
  if (domain && t.includes(fold(registrableDomain(domain)))) return true;
  return names.some((n) => {
    const f = fold(n).trim();
    if (f.length < 3) return false;
    const re = new RegExp(`(^|[^a-z0-9])${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`);
    return re.test(t);
  });
}

/** Posición en la que se nombra al negocio dentro de una lista numerada o de viñetas (1 = primero). */
export function mentionPosition(text: string, names: string[], domain?: string | null): number | null {
  const lines = text.split(/\n+/).filter((l) => /^\s*(\d+[.)]|[-*•])\s+/.test(l));
  const i = lines.findIndex((l) => mentions(l, names, domain));
  return i >= 0 ? i + 1 : null;
}

/** Cuota de recomendación en IA → nota del pilar. Que te nombren 6 de cada 10 veces ya es excelente. */
export function aiShareScore(share: number): number {
  return Math.round(Math.min(1, share / 0.6) * 100);
}
