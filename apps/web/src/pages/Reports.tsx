import { Printer } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { PILLAR_LABEL, type Pillar, type PulsoSeverity } from '@nodaria/connect-shared';
import { PulseLine, Score as PulsoScore, Severity } from '../components/pulso';
import { Empty, Notice, PageHeader } from '../components/ui';
import { api } from '../lib/api';
import { money, pct } from '../lib/format';
import { hashQuery } from '../lib/router';

export interface MonthlyReport {
  client: { name: string; contact_name: string | null; monthly_fee: number | null };
  company: { name: string; legal_name: string | null; website: string | null; contact_email: string | null; currency: string; hourly_rate: number };
  period: { month: string; label: string };
  totals: { runs: number; ok: number; errors: number; success_rate: number | null; hours_saved: number; value: number; ai_cost: number; tokens: number; roi: number | null; uptime: number | null; incidents: number; signals: number };
  previous: { runs: number; hours_saved: number; value: number; signals: number };
  trend: { runs: number | null; hours_saved: number | null; signals: number | null };
  workflows: { workflow_id: string; name: string; runs: number; ok: number; errors: number; minutes_per_run: number; unit: string | null; hours_saved: number; value: number; ai_cost: number }[];
  daily: { day: string; ok: number; errors: number }[];
  webs: { id: string; name: string; url: string; uptime: number | null; avg_ms: number | null; checks: number; cert_expires_at: string | null }[];
  incidents: { title: string; severity: string; opened_at: string; resolved_at: string | null; minutes: number | null }[];
  mttr_minutes: number | null;
  signals: { source: string; event: string; count: number; sum: number | null }[];
  pulso?: { sites: { name: string; url: string; score: number | null; previous: number | null; pillars: Partial<Record<Pillar, number>> | null; counts: Record<string, number> | null; top: { title: string; severity: PulsoSeverity; pillar: Pillar }[] }[] };
  agent?: { conversations: number; solved_alone: number; handoffs: number; products_shown: number; approvals: number; ai_cost: number; minutes_saved: number } | null;
}

/** El informe abre con el Pulso: la nota de cada web, cómo ha cambiado y lo más urgente. */
function PulsoReport({ sites }: { sites: NonNullable<MonthlyReport['pulso']>['sites'] }) {
  const shown = sites.filter((s) => s.score !== null);
  if (!shown.length) return null;
  return (
    <section className="break-inside-avoid space-y-4">
      {shown.map((s) => {
        const delta = s.previous !== null && s.score !== null ? s.score - s.previous : null;
        return (
          <div key={s.url} className="rounded-lg border border-line p-5 grid gap-4 md:grid-cols-[170px_minmax(0,1fr)] md:items-center">
            <div>
              <div className="text-[13px] text-ink-2">Pulso de {s.name}</div>
              <PulsoScore score={s.score} size="lg" />
              {delta !== null && (
                <div className={`mt-1 text-[13px] ${delta > 0 ? 'text-ok' : delta < 0 ? 'text-err' : 'text-ink-2'}`}>
                  {delta > 0 ? `+${delta} puntos` : delta < 0 ? `${delta} puntos` : 'Igual'} respecto al mes anterior
                </div>
              )}
            </div>
            <div className="min-w-0">
              <PulseLine pillars={s.pillars} score={s.score} width={560} height={80} labels className="w-full h-[100px]" />
              {s.top.length > 0 && (
                <ul className="mt-3 grid gap-1.5 text-[14px]">
                  {s.top.slice(0, 3).map((f) => (
                    <li key={f.title} className="flex items-start gap-2">
                      <Severity s={f.severity} />
                      <span>{f.title} <span className="text-ink-3">· {PILLAR_LABEL[f.pillar]}</span></span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        );
      })}
    </section>
  );
}

const nf = (n: number) => n.toLocaleString('es-ES', { maximumFractionDigits: 1 });
const months = () => {
  const out: string[] = [];
  const d = new Date();
  d.setDate(1); // sin esto, el 31 de un mes «salta» meses al restar
  for (let i = 0; i < 12; i++) {
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    d.setMonth(d.getMonth() - 1);
  }
  return out;
};
const monthName = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  const s = new Date(y, mo - 1, 15).toLocaleDateString('es-ES', { month: 'long', year: 'numeric' });
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const duration = (min: number | null) => (min === null ? '—' : min < 60 ? `${min} min` : `${nf(min / 60)} h`);

export default function Reports() {
  const q = hashQuery();
  const [clients, setClients] = useState<string[] | null>(null);
  const [client, setClient] = useState(q.get('cliente') ?? '');
  const [month, setMonth] = useState(q.get('mes') ?? months()[0]);
  const [report, setReport] = useState<MonthlyReport | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    api<{ clients: { name: string }[] }>('GET', '/v1/clients').then((r) => {
      setClients(r.clients.map((c) => c.name));
      if (!client && r.clients[0]) setClient(r.clients[0].name);
    });
  }, []);
  useEffect(() => {
    if (!client) return;
    history.replaceState(null, '', `#/informes?cliente=${encodeURIComponent(client)}&mes=${month}`);
    setReport(null);
    api<MonthlyReport>('GET', `/v1/reports/${encodeURIComponent(client)}?month=${month}`).then(setReport).catch((e) => setErr(e.message));
  }, [client, month]);

  return (
    <div className="pb-10">
      <div className="no-print">
        <PageHeader
          title="Informes"
          description="El resumen mensual de cada cliente: lo que han hecho sus automatizaciones, cuánto tiempo le han ahorrado y cómo han ido sus webs. Imprímelo o guárdalo en PDF para enviárselo."
        />
      </div>
      <div className="px-5 md:px-10 space-y-4">
        <div className="no-print flex flex-wrap items-end gap-3">
          <div>
            <label className="label" htmlFor="r-client">Cliente</label>
            <select className="input min-w-[220px]" id="r-client" value={client} onChange={(e) => setClient(e.target.value)}>
              {(clients ?? []).map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="r-month">Mes</label>
            <select className="input" id="r-month" value={month} onChange={(e) => setMonth(e.target.value)}>
              {months().map((m) => (
                <option key={m} value={m}>{monthName(m)}</option>
              ))}
            </select>
          </div>
          <button className="btn btn-primary" onClick={() => print()} disabled={!report}>
            <Printer className="size-4" /> Imprimir o guardar PDF
          </button>
        </div>
        {err && <Notice>{err}</Notice>}
        {clients?.length === 0 && (
          <div className="panel"><Empty title="Aún no hay clientes">Conecta un n8n, una web o una fuente de señales y su cliente aparecerá aquí.</Empty></div>
        )}
        {report && <ReportView r={report} />}
      </div>
    </div>
  );
}

function Trend({ value }: { value: number | null }) {
  if (value === null) return null;
  const up = value >= 0;
  return <span className={`text-[13px] ${up ? 'text-ok' : 'text-err'}`}>{up ? '▲' : '▼'} {Math.abs(value)} % vs. mes anterior</span>;
}

function Figure({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) {
  return (
    <div className="rounded-lg border border-line p-4 break-inside-avoid">
      <div className="text-[13px] text-ink-2">{label}</div>
      <div className="mt-1 text-[26px] font-semibold tabular-nums leading-tight">{value}</div>
      {note && <div className="mt-1">{note}</div>}
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="break-inside-avoid">
      <h3 className="text-[16px] font-semibold mb-2">{title}</h3>
      {children}
    </section>
  );
}

/** El informe en sí: pensado para leerse en pantalla y para imprimirse en A4. */
export function ReportView({ r }: { r: MonthlyReport }) {
  const t = r.totals;
  const cur = r.company.currency;
  const max = useMemo(() => Math.max(1, ...r.daily.map((d) => d.ok + d.errors)), [r.daily]);
  const days = useMemo(() => {
    const [y, m] = r.period.month.split('-').map(Number);
    const n = new Date(y, m, 0).getDate();
    return Array.from({ length: n }, (_, i) => {
      const day = `${r.period.month}-${String(i + 1).padStart(2, '0')}`;
      return r.daily.find((d) => d.day === day) ?? { day, ok: 0, errors: 0 };
    });
  }, [r]);

  return (
    <article className="report panel p-6 md:p-10 space-y-8 bg-surface">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-6">
        <div>
          <div className="text-[13px] text-ink-2">Informe mensual · {r.period.label}</div>
          <h2 className="text-[30px] font-semibold tracking-tight leading-tight">{r.client.name}</h2>
          {r.client.contact_name && <div className="text-ink-2">Para {r.client.contact_name}</div>}
        </div>
        <div className="text-right text-[13px] text-ink-2">
          <div className="text-[15px] font-semibold text-ink">{r.company.name}</div>
          {r.company.website && <div>{r.company.website.replace(/^https?:\/\//, '')}</div>}
          {r.company.contact_email && <div>{r.company.contact_email}</div>}
        </div>
      </header>

      {r.pulso && <PulsoReport sites={r.pulso.sites} />}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Figure label="Tareas automáticas realizadas" value={t.ok.toLocaleString('es-ES')} note={<Trend value={r.trend.runs} />} />
        <Figure
          label="Tiempo ahorrado"
          value={`${nf(t.hours_saved)} h`}
          note={t.value > 0 ? <span className="text-[13px] text-ink-2">≈ {money(t.value, cur)} a {money(r.company.hourly_rate, cur)}/h</span> : <Trend value={r.trend.hours_saved} />}
        />
        <Figure label="Disponibilidad de las webs" value={pct(t.uptime)} note={<span className="text-[13px] text-ink-2">{r.webs.length ? `${r.webs.length} ${r.webs.length === 1 ? 'vigilada' : 'vigiladas'} cada minuto` : 'Sin webs vigiladas'}</span>} />
        <Figure label="Incidencias" value={t.incidents} note={<span className="text-[13px] text-ink-2">Tiempo medio de solución: {duration(r.mttr_minutes)}</span>} />
      </div>

      {r.agent && r.agent.conversations > 0 && (
        <section className="break-inside-avoid">
          <h3 className="text-[18px] font-semibold">Tu asistente en la web</h3>
          <div className="mt-3 grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Figure label="Conversaciones atendidas" value={r.agent.conversations.toLocaleString('es-ES')} />
            <Figure label="Resueltas sin intervención" value={`${Math.round((r.agent.solved_alone / r.agent.conversations) * 100)} %`} note={<span className="text-[13px] text-ink-2">≈ {nf(r.agent.minutes_saved / 60)} h de atención ahorradas</span>} />
            <Figure label="Pasadas a una persona" value={r.agent.handoffs} note={<span className="text-[13px] text-ink-2">{r.agent.approvals} peticiones aprobadas por ti</span>} />
            <Figure label="Productos recomendados" value={r.agent.products_shown.toLocaleString('es-ES')} note={<span className="text-[13px] text-ink-2">Coste de IA: {money(r.agent.ai_cost, cur)}</span>} />
          </div>
        </section>
      )}

      {t.roi !== null && t.roi >= 1 && (
        <div className="rounded-lg bg-cobalt-soft p-5 break-inside-avoid">
          <p className="text-[17px]">
            Este mes las automatizaciones han generado un valor de <strong>{money(t.value, cur)}</strong> frente a una cuota de mantenimiento de{' '}
            <strong>{money(r.client.monthly_fee, cur)}</strong>: <strong>{nf(t.roi)} veces</strong> lo invertido.
          </p>
        </div>
      )}

      <Block title="Actividad diaria">
        {t.runs === 0 ? (
          <p className="text-ink-3">Sin ejecuciones este mes.</p>
        ) : (
          <figure>
            <div className="flex items-end gap-[3px] h-[110px]" role="img" aria-label={`${t.runs} ejecuciones en el mes`}>
              {days.map((d) => (
                <div key={d.day} className="flex-1 flex flex-col justify-end h-full" title={`${Number(d.day.slice(8))}: ${d.ok} correctas, ${d.errors} con error`}>
                  {d.errors > 0 && <div className="bg-err rounded-t-[2px]" style={{ height: `${(d.errors / max) * 100}%` }} />}
                  {d.ok > 0 && <div className={`bg-ok ${d.errors ? '' : 'rounded-t-[2px]'}`} style={{ height: `${(d.ok / max) * 100}%` }} />}
                  {d.ok + d.errors === 0 && <div className="bg-line h-[2px]" />}
                </div>
              ))}
            </div>
            <figcaption className="flex justify-between mt-1 text-[12px] text-ink-3">
              <span>Día 1</span>
              <span>{t.success_rate === null ? '' : `${pct(t.success_rate)} correctas`}</span>
              <span>Día {days.length}</span>
            </figcaption>
          </figure>
        )}
      </Block>

      {r.workflows.length > 0 && (
        <Block title="Automatizaciones">
          <table className="table">
            <thead>
              <tr>
                <th>Automatización</th>
                <th className="text-right">Realizadas</th>
                <th className="text-right hidden sm:table-cell">Con error</th>
                <th className="text-right">Tiempo ahorrado</th>
                {t.ai_cost > 0 && <th className="text-right hidden sm:table-cell">IA</th>}
              </tr>
            </thead>
            <tbody>
              {r.workflows.map((w) => (
                <tr key={w.workflow_id}>
                  <td>
                    <div className="font-medium">{w.name}</div>
                    {w.unit && <div className="text-[13px] text-ink-3">{w.ok.toLocaleString('es-ES')} {w.unit}</div>}
                  </td>
                  <td className="text-right tabular-nums">{w.ok.toLocaleString('es-ES')}</td>
                  <td className={`text-right tabular-nums hidden sm:table-cell ${w.errors ? 'text-err' : 'text-ink-3'}`}>{w.errors}</td>
                  <td className="text-right tabular-nums">{w.minutes_per_run ? `${nf(w.hours_saved)} h` : '—'}</td>
                  {t.ai_cost > 0 && <td className="text-right tabular-nums hidden sm:table-cell">{money(w.ai_cost, cur)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
          {t.ai_cost > 0 && <p className="mt-2 text-[13px] text-ink-3">Coste de los modelos de IA en el mes: {money(t.ai_cost, cur)} ({t.tokens.toLocaleString('es-ES')} tokens).</p>}
        </Block>
      )}

      {r.signals.length > 0 && (
        <Block title="Actividad del negocio">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {r.signals.map((s) => (
              <div key={`${s.source}-${s.event}`} className="rounded-lg border border-line p-3">
                <div className="text-[13px] text-ink-2 capitalize">{s.event.replace(/[_.-]/g, ' ')}</div>
                <div className="text-[22px] font-semibold tabular-nums">{s.count.toLocaleString('es-ES')}</div>
                {s.sum !== null && <div className="text-[13px] text-ink-2">Total {s.sum.toLocaleString('es-ES', { maximumFractionDigits: 2 })}</div>}
                <div className="text-[12px] text-ink-3">{s.source}</div>
              </div>
            ))}
          </div>
        </Block>
      )}

      {r.webs.length > 0 && (
        <Block title="Webs y servicios">
          <table className="table">
            <thead>
              <tr>
                <th>Web</th>
                <th className="text-right">Disponibilidad</th>
                <th className="text-right hidden sm:table-cell">Tiempo de respuesta</th>
                <th className="text-right">Certificado SSL</th>
              </tr>
            </thead>
            <tbody>
              {r.webs.map((w) => {
                const days = w.cert_expires_at ? Math.floor((new Date(w.cert_expires_at).getTime() - Date.now()) / 86_400_000) : null;
                return (
                  <tr key={w.id}>
                    <td>
                      <div className="font-medium">{w.name}</div>
                      <div className="text-[13px] text-ink-3">{w.url.replace(/^https?:\/\//, '')}</div>
                    </td>
                    <td className="text-right tabular-nums">{pct(w.uptime)}</td>
                    <td className="text-right tabular-nums hidden sm:table-cell">{w.avg_ms === null ? '—' : `${w.avg_ms} ms`}</td>
                    <td className="text-right">{days === null ? '—' : days < 0 ? 'Caducado' : `Válido ${days} días más`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Block>
      )}

      {r.incidents.length > 0 && (
        <Block title="Incidencias del mes">
          <ul className="divide-y divide-line">
            {r.incidents.slice(0, 10).map((i, n) => (
              <li key={n} className="py-2 flex flex-wrap justify-between gap-2 text-[14px]">
                <span>{i.title}</span>
                <span className="text-ink-2">
                  {new Date(i.opened_at).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' })} · {i.resolved_at ? `resuelta en ${duration(i.minutes)}` : 'abierta'}
                </span>
              </li>
            ))}
          </ul>
        </Block>
      )}

      <footer className="border-t border-line pt-4 text-[12px] text-ink-3 flex flex-wrap justify-between gap-2">
        <span>Preparado por {r.company.legal_name ?? r.company.name} con Nodaria Connect IA.</span>
        <span>Datos medidos automáticamente. No incluye el contenido de los pedidos ni de los mensajes.</span>
      </footer>
    </article>
  );
}
