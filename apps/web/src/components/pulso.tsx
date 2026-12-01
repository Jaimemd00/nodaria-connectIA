/**
 * Piezas visuales de Pulso. La pieza con personalidad es la línea de pulso: un electrocardiograma
 * donde cada latido es un pilar (operación, seguridad, velocidad, Google, legal, IA) y su altura es la nota.
 * Una web sana late alto y parejo; un pilar en rojo se ve como un latido que se queda corto.
 */
import { Activity, Gauge, Scale, Search, ShieldCheck, Sparkles, type LucideIcon } from 'lucide-react';
import { grade, GRADE_LABEL, PILLAR_LABEL, PILLARS, SEVERITY_LABEL, type Grade, type Pillar, type PulsoSeverity } from '@nodaria/connect-shared';

export const PILLAR_ICON: Record<Pillar, LucideIcon> = {
  operacion: Activity,
  seguridad: ShieldCheck,
  rendimiento: Gauge,
  seo: Search,
  cumplimiento: Scale,
  ia: Sparkles,
};

const PILLAR_SHORT: Record<Pillar, string> = { operacion: 'Operación', seguridad: 'Seguridad', rendimiento: 'Velocidad', seo: 'Google', cumplimiento: 'Legal', ia: 'IA' };

/** Color de cada estado (variables del tema, así funcionan en claro y en oscuro). */
export const GRADE_COLOR: Record<Grade, string> = {
  forma: 'var(--c-ok)',
  bien: 'var(--c-cobalt)',
  atencion: 'var(--c-run)',
  riesgo: 'var(--c-err)',
};
export const scoreColor = (s: number | null | undefined) => {
  const g = grade(s ?? null);
  return g ? GRADE_COLOR[g] : 'var(--c-ink-3)';
};

/**
 * Línea de pulso. `pillars` puede venir incompleto: los pilares sin medir se dibujan planos y punteados.
 * `draw` anima el trazo una sola vez (se respeta «reducir movimiento»).
 */
export function PulseLine({
  pillars,
  score,
  height = 56,
  width = 320,
  draw = false,
  labels = false,
  className = '',
}: {
  pillars: Partial<Record<Pillar, number>> | null | undefined;
  score: number | null | undefined;
  height?: number;
  width?: number;
  draw?: boolean;
  labels?: boolean;
  className?: string;
}) {
  const base = height * 0.62;
  const amp = height * 0.56;
  const slot = width / PILLARS.length;
  let d = `M0 ${base}`;
  const beats: { x: number; y: number; p: Pillar; v: number | null }[] = [];
  PILLARS.forEach((p, i) => {
    const v = pillars?.[p];
    const x0 = i * slot;
    if (v === undefined || v === null) {
      d += ` L${x0 + slot} ${base}`;
      beats.push({ x: x0 + slot * 0.5, y: base, p, v: null });
      return;
    }
    const peak = base - Math.max(0.08, v / 100) * amp;
    // Plano · pequeña bajada · subida (la nota) · caída por debajo · vuelta a la línea.
    d += ` L${x0 + slot * 0.28} ${base} L${x0 + slot * 0.36} ${base + height * 0.06} L${x0 + slot * 0.5} ${peak} L${x0 + slot * 0.6} ${base + height * 0.22} L${x0 + slot * 0.7} ${base} L${x0 + slot} ${base}`;
    beats.push({ x: x0 + slot * 0.5, y: peak, p, v });
  });
  const color = scoreColor(score);
  const big = height > 80;
  // El trazo se estira con el contenedor; los puntos y las etiquetas van en HTML para no deformarse.
  return (
    <div className={`relative ${className}`} role="img" aria-label={`Pulso ${score ?? 'sin medir'}: ${PILLARS.map((p) => `${PILLAR_LABEL[p]} ${pillars?.[p] ?? 'sin medir'}`).join(', ')}`}>
      <div className="absolute inset-x-0 top-0" style={{ bottom: labels ? 22 : 0 }}>
        <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className={`absolute inset-0 size-full overflow-visible ${draw ? 'pulse-draw' : ''}`} aria-hidden="true">
          <line x1="0" x2={width} y1={base} y2={base} stroke="var(--c-line)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          <path d={d} fill="none" stroke={color} strokeWidth={big ? 2.5 : 2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        </svg>
        {beats.map((b) => (
          <span
            key={b.p}
            aria-hidden="true"
            className={`absolute rounded-full -translate-x-1/2 -translate-y-1/2 ${draw ? 'pulse-dot' : ''} ${big ? 'size-[9px]' : 'size-[6px]'}`}
            style={{ left: `${(b.x / width) * 100}%`, top: `${(b.y / height) * 100}%`, background: b.v === null ? 'var(--c-ink-3)' : scoreColor(b.v), opacity: b.v === null ? 0.45 : 1 }}
          />
        ))}
      </div>
      {labels && (
        <div className="absolute inset-x-0 bottom-0 grid grid-cols-6 text-center text-[11.5px] text-ink-3 leading-none" aria-hidden="true">
          {PILLARS.map((p) => {
            const Icon = PILLAR_ICON[p];
            return (
              <span key={p} className="truncate px-0.5">
                {/* En pantallas estrechas, el icono del pilar; en el resto, su nombre corto. */}
                <Icon className="sm:hidden mx-auto size-3.5" strokeWidth={1.8} />
                <span className="hidden sm:inline">{PILLAR_SHORT[p]}</span>
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** La nota grande. */
export function Score({ score, size = 'md' }: { score: number | null | undefined; size?: 'sm' | 'md' | 'lg' | 'xl' }) {
  const g = grade(score ?? null);
  const cls = { sm: 'text-[22px]', md: 'text-[34px]', lg: 'text-[56px]', xl: 'text-[88px]' }[size];
  return (
    <span className="inline-flex flex-col leading-none">
      <span className={`${cls} font-semibold tabular-nums tracking-tight`} style={{ color: scoreColor(score) }}>
        {score ?? '—'}
      </span>
      {size !== 'sm' && <span className="mt-1.5 text-[13px] text-ink-2">{g ? GRADE_LABEL[g] : 'Sin analizar'}</span>}
    </span>
  );
}

const SEV_CLS: Record<PulsoSeverity, string> = {
  critica: 'bg-err text-white',
  alta: 'border border-err text-err',
  media: 'border border-run text-run',
  leve: 'border border-line text-ink-2',
  ok: 'border border-ok/50 text-ok',
};
export function Severity({ s }: { s: PulsoSeverity }) {
  return <span className={`inline-flex h-[22px] items-center rounded-full px-2 text-[12px] font-medium shrink-0 ${SEV_CLS[s]}`}>{SEVERITY_LABEL[s]}</span>;
}

/** Resumen de problemas: «1 crítico · 3 altos». */
export function Counts({ counts }: { counts: Partial<Record<PulsoSeverity, number>> | null | undefined }) {
  if (!counts) return <span className="text-ink-3">—</span>;
  const parts = (['critica', 'alta', 'media'] as const).filter((k) => (counts[k] ?? 0) > 0);
  if (!parts.length) return <span className="text-ok">Sin problemas importantes</span>;
  const word = { critica: ['crítico', 'críticos'], alta: ['alto', 'altos'], media: ['medio', 'medios'] };
  return (
    <span className="inline-flex flex-wrap gap-x-2">
      {parts.map((k) => (
        <span key={k} className={k === 'media' ? 'text-ink-2' : 'text-err'}>
          {counts[k]} {word[k][counts[k] === 1 ? 0 : 1]}
        </span>
      ))}
    </span>
  );
}

/** Evolución de la nota en el tiempo (los últimos análisis). */
export function Trend({ points, width = 120, height = 32 }: { points: { score: number | null }[]; width?: number; height?: number }) {
  const v = points.map((p) => p.score).filter((s): s is number => s !== null);
  if (v.length < 2) return null;
  const step = width / (v.length - 1);
  const y = (s: number) => height - 3 - (s / 100) * (height - 6);
  const d = v.map((s, i) => `${i ? 'L' : 'M'}${i * step} ${y(s)}`).join(' ');
  const last = v[v.length - 1];
  const delta = last - v[v.length - 2];
  return (
    <span className="inline-flex items-center gap-2">
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
        <path d={d} fill="none" stroke="var(--c-ink-3)" strokeWidth="1.5" />
        <circle cx={(v.length - 1) * step} cy={y(last)} r="3" fill={scoreColor(last)} />
      </svg>
      <span className={`text-[13px] tabular-nums ${delta > 0 ? 'text-ok' : delta < 0 ? 'text-err' : 'text-ink-3'}`}>
        {delta > 0 ? `+${delta}` : delta < 0 ? `${delta}` : 'igual'}
      </span>
    </span>
  );
}
