import { ArrowLeft, Check, Copy, ExternalLink, RefreshCw, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { PILLAR_LABEL, PILLAR_QUESTION, PILLARS, roleAtLeast, type Pillar, type PulsoSeverity } from '@nodaria/connect-shared';
import { PILLAR_ICON, PulseLine, Score, scoreColor, Severity, Trend } from '../components/pulso';
import { Notice } from '../components/ui';
import { api, useAuth } from '../lib/api';
import { ago, dateTime, money } from '../lib/format';
import { onLive } from '../lib/live';
import { go } from '../lib/router';

interface FindingView {
  id: number;
  pillar: Pillar;
  key: string;
  severity: PulsoSeverity;
  title: string;
  risk: string;
  fix: string;
  evidence: string | null;
  price: number | null;
  new: boolean;
}
interface Detail {
  site: {
    id: string;
    client: string;
    name: string;
    url: string;
    authorized: boolean;
    authorized_at: string | null;
    authorized_by: string | null;
    is_shop: boolean;
    brand_names: string[];
    competitors: string[];
    city: string | null;
    verifactu_ready: boolean | null;
    seal_enabled: boolean;
    scan_interval_days: number;
    score: number | null;
    pillars: Partial<Record<Pillar, number>> | null;
    last_scan_at: string | null;
    next_scan_at: string;
  };
  scan: { status: string; started_at: string; finished_at: string | null; unchecked: { what: string; why: string }[]; metrics: Record<string, number | null>; pages: number; error: string | null } | null;
  history: { score: number; at: string }[];
  findings: FindingView[];
  actions: string[];
  requests: { finding_key: string; status: string }[];
  questions: { id: string; question: string; last: { provider: string; mentioned: boolean; position: number | null; competitors: Record<string, boolean>; excerpt: string | null; error: string | null; at: string }[] | null }[];
  aiHistory: { month: string; runs: number; hits: number }[];
  providers: { id: string; label: string }[];
  running: boolean;
  seal_url: string | null;
  badge_url: string | null;
}
const PROVIDER: Record<string, string> = { anthropic: 'Claude', openai: 'ChatGPT', gemini: 'Gemini', perplexity: 'Perplexity' };

export default function PulsoSite({ id }: { id: string }) {
  const role = useAuth((s) => s.session!.role);
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [pillar, setPillar] = useState<Pillar | null>(null);
  const load = () => api<Detail>('GET', `/v1/pulso/sites/${id}`).then(setD).catch((e) => setError(e.message));
  useEffect(() => {
    load();
    return onLive((e) => {
      if (e.type === 'pulso.updated' && e.siteId === id) load();
    });
  }, [id]);

  const requested = useMemo(() => new Set((d?.requests ?? []).filter((r) => r.status === 'new' || r.status === 'accepted').map((r) => r.finding_key)), [d]);
  if (error && !d) return <div className="p-10"><Notice>{error}</Notice></div>;
  if (!d) return <div className="p-10 text-ink-3">Cargando…</div>;
  const { site } = d;
  const problems = d.findings.filter((f) => f.severity !== 'ok');
  const good = d.findings.filter((f) => f.severity === 'ok');
  const top = d.actions.map((k) => d.findings.find((f) => f.key === k)).filter((f): f is FindingView => Boolean(f));
  const shown = problems.filter((f) => !pillar || f.pillar === pillar);
  const can = (r: Parameters<typeof roleAtLeast>[1]) => roleAtLeast(role, r);

  const scan = () =>
    api('POST', `/v1/pulso/sites/${id}/scan`)
      .then(() => {
        setMsg('Analizando… La nota se actualiza sola al terminar.');
        setD({ ...d, running: true });
      })
      .catch((e) => setError(e.message));
  const askFix = (key: string) =>
    api<{ price: number | null }>('POST', `/v1/pulso/sites/${id}/fix-requests`, { key })
      .then((r) => {
        setMsg(`Arreglo apuntado${r.price ? ` por ${money(r.price)}` : ''}. Lo verás en «Arreglos pedidos».`);
        load();
      })
      .catch((e) => setError(e.message));

  return (
    <div className="pb-20">
      {/* ---------- cabecera con la nota ---------- */}
      <section className="px-5 md:px-10 pt-6 md:pt-8">
        <a href="#/pulso" className="inline-flex items-center gap-1.5 text-[14px] text-ink-2 hover:text-ink">
          <ArrowLeft className="size-4" /> Todas las webs
        </a>
        <div className="mt-4 grid gap-6 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
          <div className="min-w-0">
            <h1 className="text-[26px] md:text-[30px] font-semibold tracking-tight">{site.name}</h1>
            <p className="mt-1 text-ink-2">
              {site.client} ·{' '}
              <a href={site.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-cobalt">
                {site.url.replace(/^https?:\/\//, '')} <ExternalLink className="size-3.5" />
              </a>
            </p>
            <p className="mt-1 text-[13px] text-ink-3">
              {d.running ? 'Analizando ahora mismo…' : site.last_scan_at ? `Analizada ${ago(site.last_scan_at)} · se repite cada ${site.scan_interval_days} días` : 'Aún sin analizar'}
              {!site.authorized && ' · solo comprobaciones pasivas (sin autorización de seguridad)'}
            </p>
          </div>
          {can('operator') && (
            <button className="btn btn-line justify-self-start lg:justify-self-end" onClick={scan} disabled={d.running}>
              <RefreshCw className={`size-4 ${d.running ? 'animate-spin motion-reduce:animate-none' : ''}`} /> {d.running ? 'Analizando…' : 'Analizar ahora'}
            </button>
          )}
        </div>
        {msg && <div className="mt-4"><Notice tone="ok">{msg}</Notice></div>}
        {error && <div className="mt-4"><Notice>{error}</Notice></div>}

        <div className="mt-6 panel p-5 md:p-7 grid gap-6 md:grid-cols-[180px_minmax(0,1fr)] md:items-center">
          <div className="flex md:block items-end justify-between gap-4">
            <Score score={site.score} size="xl" />
            {d.history.length > 1 && <div className="md:mt-4"><Trend points={d.history} /></div>}
          </div>
          <PulseLine key={d.scan?.finished_at ?? 'x'} pillars={site.pillars} score={site.score} width={600} height={120} draw labels className="w-full h-[140px]" />
        </div>

        {/* ---------- los seis pilares ---------- */}
        <div className="mt-4 grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3" role="group" aria-label="Filtrar avisos por pilar">
          {PILLARS.map((p) => {
            const Icon = PILLAR_ICON[p];
            const v = site.pillars?.[p];
            const n = problems.filter((f) => f.pillar === p && f.severity !== 'leve').length;
            const active = pillar === p;
            return (
              <button
                key={p}
                onClick={() => setPillar(active ? null : p)}
                aria-pressed={active}
                className={`panel text-left p-3.5 transition-colors ${active ? 'ring-2 ring-cobalt border-transparent' : 'hover:border-ink-3'}`}
              >
                <span className="flex items-center justify-between">
                  <Icon className="size-[18px] text-ink-2" strokeWidth={1.8} />
                  <span className="text-[22px] font-semibold tabular-nums" style={{ color: scoreColor(v) }}>{v ?? '—'}</span>
                </span>
                <span className="mt-2 block font-medium text-[14px]">{PILLAR_LABEL[p]}</span>
                <span className="block text-[12.5px] text-ink-3 leading-snug">{v === undefined ? 'Sin medir' : n ? `${n} aviso${n === 1 ? '' : 's'} importante${n === 1 ? '' : 's'}` : PILLAR_QUESTION[p]}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* ---------- lo primero que haría ---------- */}
      {top.length > 0 && !pillar && (
        <section className="px-5 md:px-10 mt-10">
          <h2 className="text-[19px] font-semibold">Lo primero que haría</h2>
          <p className="text-ink-2 text-[14px]">Ordenado por lo que más gana el negocio con menos esfuerzo.</p>
          <ol className="mt-4 panel divide-y divide-line">
            {top.map((f, i) => (
              <li key={f.key} className="grid grid-cols-[28px_minmax(0,1fr)] md:grid-cols-[28px_minmax(0,1fr)_auto] gap-x-3 gap-y-3 p-4 md:p-5">
                <span className="mt-0.5 size-7 rounded-full bg-sunken grid place-items-center text-[13px] font-semibold tabular-nums">{i + 1}</span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Severity s={f.severity} />
                    <span className="text-[12.5px] text-ink-3">{PILLAR_LABEL[f.pillar]}</span>
                  </div>
                  <p className="mt-1.5 font-medium">{f.title}</p>
                  <p className="mt-1 text-[14px] text-ink-2">{f.fix}</p>
                </div>
                <div className="col-start-2 md:col-start-auto flex md:flex-col items-center md:items-end gap-3 md:gap-1.5">
                  <span className="tabular-nums font-medium">{f.price ? money(f.price) : 'Incluido'}</span>
                  {can('operator') &&
                    (requested.has(f.key) ? (
                      <span className="inline-flex items-center gap-1 text-[13px] text-ok"><Check className="size-4" /> Apuntado</span>
                    ) : (
                      <button className="btn btn-line h-8 text-[13px]" onClick={() => askFix(f.key)}>Apuntar arreglo</button>
                    ))}
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}

      {/* ---------- todos los avisos ---------- */}
      <section className="px-5 md:px-10 mt-10">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-[19px] font-semibold">{pillar ? PILLAR_LABEL[pillar] : 'Todos los avisos'}</h2>
            <p className="text-ink-2 text-[14px]">{pillar ? PILLAR_QUESTION[pillar] : `${problems.length} cosas que mejorar, de más a menos grave.`}</p>
          </div>
          {pillar && <button className="btn btn-ghost" onClick={() => setPillar(null)}><X className="size-4" /> Ver todos</button>}
        </div>
        {d.scan?.status === 'failed' && <div className="mt-4"><Notice>El último análisis falló: {d.scan.error}</Notice></div>}
        <div className="mt-4 grid gap-3">
          {shown.length === 0 && <div className="panel p-6 text-ink-2">{d.findings.length ? 'Nada que mejorar aquí. ' : 'Todavía no hay resultados. '}</div>}
          {shown.filter((f) => f.severity !== 'leve').map((f) => (
            <article key={f.id} className="panel p-4 md:p-5">
              <div className="flex flex-wrap items-center gap-2">
                <Severity s={f.severity} />
                {!pillar && <span className="text-[12.5px] text-ink-3">{PILLAR_LABEL[f.pillar]}</span>}
                {f.new && <span className="text-[12px] font-medium text-cobalt">Nuevo desde el último análisis</span>}
              </div>
              <h3 className="mt-2 font-medium text-[16px]">{f.title}</h3>
              <dl className="mt-2 grid gap-1.5 text-[14px] md:grid-cols-[120px_minmax(0,1fr)]">
                <dt className="text-ink-3">Qué riesgo tiene</dt>
                <dd className="text-ink-2">{f.risk}</dd>
                <dt className="text-ink-3">Cómo se arregla</dt>
                <dd className="text-ink-2">{f.fix}</dd>
                {f.evidence && (
                  <>
                    <dt className="text-ink-3">Lo que se ha visto</dt>
                    <dd className="code text-ink-2 break-all">{f.evidence}</dd>
                  </>
                )}
              </dl>
              {can('operator') && f.price && (
                <div className="mt-3 flex items-center gap-3 text-[14px]">
                  {requested.has(f.key) ? (
                    <span className="inline-flex items-center gap-1 text-ok"><Check className="size-4" /> Arreglo apuntado</span>
                  ) : (
                    <button className="btn btn-line h-8 text-[13px]" onClick={() => askFix(f.key)}>Apuntar arreglo · {money(f.price)}</button>
                  )}
                </div>
              )}
            </article>
          ))}
        </div>
        {shown.some((f) => f.severity === 'leve') && (
          <details className="mt-3 panel">
            <summary className="cursor-pointer px-4 md:px-5 py-3.5 font-medium">Detalles leves ({shown.filter((f) => f.severity === 'leve').length}) <span className="font-normal text-ink-3">· no corren prisa</span></summary>
            <ul className="divide-y divide-line border-t border-line">
              {shown
                .filter((f) => f.severity === 'leve')
                .map((f) => (
                  <li key={f.id} className="px-4 md:px-5 py-3 grid gap-2 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                    <div className="min-w-0">
                      <p className="font-medium text-[14.5px]">{f.title}</p>
                      <p className="text-[13.5px] text-ink-2">{f.fix}{f.evidence ? <span className="code text-ink-3"> · {f.evidence}</span> : null}</p>
                    </div>
                    {can('operator') && f.price && (requested.has(f.key) ? (
                      <span className="inline-flex items-center gap-1 text-[13px] text-ok"><Check className="size-4" /> Apuntado</span>
                    ) : (
                      <button className="btn btn-ghost h-8 text-[13px] justify-self-start" onClick={() => askFix(f.key)}>Apuntar · {money(f.price)}</button>
                    ))}
                  </li>
                ))}
            </ul>
          </details>
        )}
        {good.filter((f) => !pillar || f.pillar === pillar).length > 0 && (
          <details className="mt-3 panel">
            <summary className="cursor-pointer px-4 md:px-5 py-3.5 font-medium">Lo que está bien ({good.filter((f) => !pillar || f.pillar === pillar).length})</summary>
            <ul className="px-4 md:px-5 pb-4 grid gap-2 md:grid-cols-2">
              {good
                .filter((f) => !pillar || f.pillar === pillar)
                .map((f) => (
                  <li key={f.id} className="flex gap-2 text-[14px]">
                    <Check className="size-4 text-ok mt-0.5 shrink-0" />
                    <span><span className="font-medium">{f.title}.</span> <span className="text-ink-2">{f.risk}</span></span>
                  </li>
                ))}
            </ul>
          </details>
        )}
        {d.scan?.unchecked?.length ? (
          <details className="mt-3 panel">
            <summary className="cursor-pointer px-4 md:px-5 py-3.5 font-medium">No se ha podido comprobar ({d.scan.unchecked.length})</summary>
            <ul className="px-4 md:px-5 pb-4 grid gap-1.5 text-[14px]">
              {d.scan.unchecked.map((u) => (
                <li key={u.what}><span className="font-medium">{u.what}:</span> <span className="text-ink-2">{u.why}</span></li>
              ))}
            </ul>
          </details>
        ) : null}
      </section>

      <AiVisibility d={d} reload={load} can={can} />
      <ReadyForAi siteId={id} can={can('operator')} />
      <Seal d={d} reload={load} can={can('editor')} />
      {can('editor') && <Settings d={d} reload={load} />}
    </div>
  );
}

// ---------------------------------------------------------------- visibilidad en IA
function AiVisibility({ d, reload, can }: { d: Detail; reload: () => void; can: (r: 'operator' | 'editor') => boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const city = d.site.city ?? 'tu ciudad';
  // Plantillas: «…» es lo que vende el negocio (se completa al elegirla).
  const ideas = d.site.is_shop
    ? [`¿Dónde comprar … en ${city}?`, `¿Qué tiendas de … recomiendas en ${city}?`, `¿Cuál es la mejor tienda online de … en España?`]
    : [`¿Qué empresa de … recomiendas en ${city}?`, `¿Quién hace … en ${city}?`, `Mejores profesionales de … cerca de ${city}`];
  const total = d.questions.flatMap((x) => x.last ?? []).filter((r) => !r.error);
  const hits = total.filter((r) => r.mentioned).length;

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!q.trim()) return;
    try {
      await api('POST', `/v1/pulso/sites/${d.site.id}/questions`, { question: q });
      setQ('');
      reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  async function measure() {
    setBusy(true);
    setError('');
    try {
      await api('POST', `/v1/pulso/sites/${d.site.id}/ai/measure`);
      reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="px-5 md:px-10 mt-12">
      <h2 className="text-[19px] font-semibold">¿Te recomienda la IA?</h2>
      <p className="text-ink-2 text-[14px] max-w-[70ch]">
        Hacemos a los asistentes las preguntas que haría un cliente de la zona y miramos si nombran a {d.site.name}, en qué puesto y a qué competidores.
      </p>
      <div className="mt-4 panel">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 md:px-5 py-3.5 border-b border-line">
          <div className="text-[14px]">
            {total.length ? (
              <>
                Te nombran en <strong>{hits} de {total.length}</strong> respuestas
              </>
            ) : (
              <span className="text-ink-2">Sin medir todavía</span>
            )}
            <span className="text-ink-3"> · {d.providers.length ? d.providers.map((p) => p.label).join(', ') : 'ningún asistente configurado'}</span>
          </div>
          {can('operator') && (
            <button className="btn btn-line h-8 text-[13px]" onClick={measure} disabled={busy || !d.questions.length || !d.providers.length}>
              <RefreshCw className={`size-3.5 ${busy ? 'animate-spin motion-reduce:animate-none' : ''}`} /> {busy ? 'Preguntando…' : 'Medir ahora'}
            </button>
          )}
        </div>
        {!d.providers.length && (
          <p className="px-4 md:px-5 py-3 text-[14px] text-ink-2 border-b border-line">
            Para medir, guarda en <a href="#/secretos" className="text-cobalt underline">Secretos</a> la clave de al menos un asistente: <span className="code">OPENAI_API_KEY</span>, <span className="code">ANTHROPIC_API_KEY</span>, <span className="code">GEMINI_API_KEY</span> o <span className="code">PERPLEXITY_API_KEY</span>.
          </p>
        )}
        {error && <div className="px-4 md:px-5 pt-3"><Notice>{error}</Notice></div>}
        <ul className="divide-y divide-line">
          {d.questions.map((x) => (
            <li key={x.id} className="px-4 md:px-5 py-3.5">
              <div className="flex items-start justify-between gap-3">
                <p className="font-medium">«{x.question}»</p>
                {can('editor') && (
                  <button className="btn btn-ghost px-2 h-7" aria-label={`Quitar la pregunta ${x.question}`} onClick={() => api('DELETE', `/v1/pulso/questions/${x.id}`).then(reload)}>
                    <Trash2 className="size-3.5" />
                  </button>
                )}
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                {(x.last ?? []).map((r) => (
                  <span
                    key={r.provider}
                    title={r.error ?? r.excerpt ?? ''}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 h-7 text-[13px] ${r.error ? 'border-line text-ink-3' : r.mentioned ? 'border-ok/50 text-ok' : 'border-err/40 text-err'}`}
                  >
                    {r.error ? <X className="size-3.5" /> : r.mentioned ? <Check className="size-3.5" /> : <X className="size-3.5" />}
                    {PROVIDER[r.provider] ?? r.provider}
                    {r.mentioned && r.position ? ` · ${r.position}.º` : ''}
                    {!r.error && Object.entries(r.competitors).filter(([, v]) => v).length > 0 && (
                      <span className="text-ink-3">· nombra a {Object.entries(r.competitors).filter(([, v]) => v).map(([k]) => k).join(', ')}</span>
                    )}
                  </span>
                ))}
                {!x.last?.length && <span className="text-[13px] text-ink-3">Sin medir</span>}
              </div>
            </li>
          ))}
        </ul>
        {can('editor') && (
          <form onSubmit={add} className="px-4 md:px-5 py-3.5 border-t border-line">
            <label className="label" htmlFor="ai-q">Añadir pregunta</label>
            <div className="flex gap-2">
              <input id="ai-q" className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="¿Dónde comprar ropa infantil en tu ciudad?" maxLength={240} />
              <button className="btn btn-primary" disabled={q.trim().length < 8 || q.includes('…')}>Añadir</button>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {ideas.map((i) => (
                <button
                  type="button"
                  key={i}
                  className="rounded-full bg-sunken px-2.5 h-7 text-[12.5px] text-ink-2 hover:text-ink"
                  onClick={() => {
                    setQ(i);
                    // Se coloca el cursor en «…» para escribir lo que vende.
                    requestAnimationFrame(() => {
                      const el = document.getElementById('ai-q') as HTMLInputElement | null;
                      const at = i.indexOf('…');
                      el?.focus();
                      if (el && at >= 0) el.setSelectionRange(at, at + 1);
                    });
                  }}
                >
                  {i}
                </button>
              ))}
            </div>
          </form>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- tienda lista para IA
function ReadyForAi({ siteId, can }: { siteId: string; can: boolean }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  if (!can) return null;
  return (
    <section className="px-5 md:px-10 mt-12">
      <h2 className="text-[19px] font-semibold">Guía para asistentes de IA (llms.txt)</h2>
      <p className="text-ink-2 text-[14px] max-w-[70ch]">
        Un fichero corto en la raíz de la web que resume qué ofrece y dónde está cada cosa. Generamos un borrador con las páginas reales; revísalo antes de subirlo como <span className="code">/llms.txt</span>.
      </p>
      <div className="mt-4 panel p-4 md:p-5">
        {!text ? (
          <button
            className="btn btn-line"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setError('');
              api<{ text: string }>('POST', `/v1/pulso/sites/${siteId}/llms-txt`)
                .then((r) => setText(r.text))
                .catch((e) => setError(e.message))
                .finally(() => setBusy(false));
            }}
          >
            {busy ? 'Leyendo la web…' : 'Generar borrador'}
          </button>
        ) : (
          <>
            <textarea className="textarea code h-64" value={text} onChange={(e) => setText(e.target.value)} aria-label="Borrador de llms.txt" />
            <button
              className="btn btn-line mt-3"
              onClick={() => {
                void navigator.clipboard?.writeText(text);
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              }}
            >
              {copied ? <Check className="size-4" /> : <Copy className="size-4" />} {copied ? 'Copiado' : 'Copiar'}
            </button>
          </>
        )}
        {error && <div className="mt-3"><Notice>{error}</Notice></div>}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- sello
function Seal({ d, reload, can }: { d: Detail; reload: () => void; can: boolean }) {
  const [status, setStatus] = useState<{ status: string; checks: { label: string; ok: boolean }[] } | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const t = d.seal_url?.split('/sello/')[1];
    if (t) fetch(`/v1/seal/${t}`).then((r) => (r.ok ? r.json() : null)).then(setStatus).catch(() => {});
  }, [d.seal_url, d.site.last_scan_at]);
  const code = d.seal_url && d.badge_url ? `<a href="${d.seal_url}" target="_blank" rel="noopener"><img src="${d.badge_url}" alt="Web verificada por Nodaria Pulso" width="220" height="56"></a>` : '';
  return (
    <section className="px-5 md:px-10 mt-12">
      <h2 className="text-[19px] font-semibold">Sello «Web verificada»</h2>
      <p className="text-ink-2 text-[14px] max-w-[70ch]">
        Un distintivo para la web del cliente que enlaza a una página pública con su estado real. Solo dice «verificada» si no hay avisos graves de seguridad y el último análisis es reciente.
      </p>
      <div className="mt-4 panel p-4 md:p-5 grid gap-4 md:grid-cols-[240px_minmax(0,1fr)]">
        <div>
          {d.badge_url ? <img src={`${d.badge_url}?v=${d.site.last_scan_at ?? ''}`} alt="Vista previa del distintivo" width={220} height={56} /> : <div className="h-14 w-[220px] rounded-[10px] border border-dashed border-line grid place-items-center text-[13px] text-ink-3">Sello desactivado</div>}
          {can && (
            <button className="btn btn-line mt-3" onClick={() => api('PATCH', `/v1/pulso/sites/${d.site.id}`, { seal_enabled: !d.site.seal_enabled }).then(reload)}>
              {d.site.seal_enabled ? 'Desactivar el sello' : 'Activar el sello'}
            </button>
          )}
        </div>
        {d.site.seal_enabled && (
          <div className="min-w-0">
            {status && status.status !== 'verified' && (
              <p className="mb-3 text-[14px] text-ink-2">
                Ahora mismo la página pública dice <strong className="text-ink">«En revisión»</strong>, sin detallar qué falla. Se pondrá en verde cuando no queden avisos críticos ni altos de seguridad.
              </p>
            )}
            {status && status.checks.length > 0 && (
              <ul className="grid gap-1 text-[14px] mb-3">
                {status.checks.map((c) => (
                  <li key={c.label} className="flex gap-2">
                    {c.ok ? <Check className="size-4 text-ok mt-0.5" /> : <X className="size-4 text-err mt-0.5" />}
                    <span className={c.ok ? '' : 'text-err'}>{c.label}</span>
                  </li>
                ))}
              </ul>
            )}
            <label className="label" htmlFor="seal-code">Código para pegar en el pie de la web</label>
            <textarea id="seal-code" readOnly className="textarea code h-20" value={code} />
            <div className="mt-2 flex gap-2">
              <button className="btn btn-line h-8 text-[13px]" onClick={() => { void navigator.clipboard?.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>
                {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? 'Copiado' : 'Copiar código'}
              </button>
              {d.seal_url && <a className="btn btn-ghost h-8 text-[13px]" href={d.seal_url} target="_blank" rel="noreferrer">Ver página pública <ExternalLink className="size-3.5" /></a>}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- ajustes
function Settings({ d, reload }: { d: Detail; reload: () => void }) {
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const s = d.site;
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const list = (k: string) => String(f.get(k) ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    const v = String(f.get('verifactu'));
    try {
      await api('PATCH', `/v1/pulso/sites/${s.id}`, {
        name: f.get('name'),
        city: f.get('city') || null,
        is_shop: f.get('is_shop') === 'on',
        authorized: f.get('authorized') === 'on',
        brand_names: list('brand_names'),
        competitors: list('competitors'),
        verifactu_ready: v === 'si' ? true : v === 'no' ? false : null,
        scan_interval_days: Number(f.get('interval')),
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
      reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <section className="px-5 md:px-10 mt-12">
      <details className="panel">
        <summary className="cursor-pointer px-4 md:px-5 py-3.5 font-medium">Ajustes de esta web</summary>
        <form onSubmit={save} className="px-4 md:px-5 pb-5 grid gap-4 md:grid-cols-2">
          <div>
            <label className="label" htmlFor="st-name">Nombre</label>
            <input id="st-name" name="name" className="input" defaultValue={s.name} required />
          </div>
          <div>
            <label className="label" htmlFor="st-city">Ciudad o zona</label>
            <input id="st-city" name="city" className="input" defaultValue={s.city ?? ''} />
          </div>
          <div>
            <label className="label" htmlFor="st-brand">Cómo la llama la gente</label>
            <input id="st-brand" name="brand_names" className="input" defaultValue={s.brand_names.join(', ')} />
          </div>
          <div>
            <label className="label" htmlFor="st-comp">Competidores</label>
            <input id="st-comp" name="competitors" className="input" defaultValue={s.competitors.join(', ')} />
          </div>
          <div>
            <label className="label" htmlFor="st-vf">Facturación lista para Verifactu</label>
            <select id="st-vf" name="verifactu" className="input" defaultValue={s.verifactu_ready === true ? 'si' : s.verifactu_ready === false ? 'no' : ''}>
              <option value="">Sin revisar</option>
              <option value="si">Sí, revisada por Nodaria</option>
              <option value="no">No está preparada</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="st-int">Analizar cada</label>
            <select id="st-int" name="interval" className="input" defaultValue={String(s.scan_interval_days)}>
              {[1, 3, 7, 14, 30].map((n) => <option key={n} value={n}>{n === 1 ? 'día' : `${n} días`}</option>)}
            </select>
          </div>
          <label className="flex items-start gap-3 text-[14px]">
            <input type="checkbox" name="is_shop" defaultChecked={s.is_shop} className="mt-1 size-4" /> Es una tienda online
          </label>
          <label className="flex items-start gap-3 text-[14px]">
            <input type="checkbox" name="authorized" defaultChecked={s.authorized} className="mt-1 size-4" />
            <span>
              Comprobaciones de seguridad autorizadas por contrato
              {s.authorized_at && <span className="block text-[12.5px] text-ink-3">Desde el {dateTime(s.authorized_at)} · {s.authorized_by}</span>}
            </span>
          </label>
          {error && <div className="md:col-span-2"><Notice>{error}</Notice></div>}
          <div className="md:col-span-2 flex flex-wrap justify-between gap-2">
            <button
              type="button"
              className="btn btn-ghost text-err"
              onClick={() => confirm(`¿Quitar ${s.name} de Pulso? Se borran sus análisis.`) && api('DELETE', `/v1/pulso/sites/${s.id}`).then(() => go('pulso'))}
            >
              <Trash2 className="size-4" /> Quitar de Pulso
            </button>
            <button className="btn btn-primary">{saved ? 'Guardado' : 'Guardar'}</button>
          </div>
        </form>
      </details>
    </section>
  );
}
