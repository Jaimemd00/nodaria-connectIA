import { Check, CheckCircle2, CircleAlert } from 'lucide-react';
import { PILLAR_LABEL, type Pillar, type PulsoSeverity } from '@nodaria/connect-shared';
import { PulseLine, Score, Severity, Trend } from '../components/pulso';
import { money } from '../lib/format';
import { useEffect, useState } from 'react';
import { Logo } from '../components/Logo';
import { ago } from '../lib/format';
import { ReportView, type MonthlyReport } from './Reports';

interface PortalData {
  client: string;
  status: 'ok' | 'issues';
  checked_at: string;
  webs: { name: string; url: string; status: string; latency_ms: number | null; cert_expires_at: string | null; uptime_30d: number | null }[];
  automations: { name: string; last_status: string | null; last_run: string | null; ok_24h: number }[];
  incidents: { title: string; status: string; opened_at: string; resolved_at: string | null }[];
  report: MonthlyReport | null;
  pulso?: { sites: PortalSite[] };
}
interface PortalSite {
  name: string;
  url: string;
  score: number | null;
  pillars: Partial<Record<Pillar, number>> | null;
  last_scan_at: string | null;
  history: { score: number; at: string }[];
  counts: Partial<Record<PulsoSeverity, number>>;
  actions: { key: string; pillar: Pillar; severity: PulsoSeverity; title: string; risk: string; fix: string; price: number | null; requested: boolean }[];
  good: { pillar: Pillar; title: string }[];
  seal_url: string | null;
}

/** El Pulso de cada web, explicado para el dueño, con el botón para pedir el arreglo. */
function PortalPulso({ sites, token, company, reload }: { sites: PortalSite[]; token: string; company: string; reload: () => void }) {
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  async function ask(i: number, key: string) {
    setBusy(key);
    setErr('');
    const r = await fetch(`/v1/portal/${encodeURIComponent(token)}/fix`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ site: i, key }) });
    if (!r.ok) setErr((await r.json().catch(() => ({}))).error ?? 'No se ha podido pedir');
    setBusy('');
    reload();
  }
  return (
    <>
      {sites.map((s, i) => (
        <section key={s.url} className="panel overflow-hidden">
          <div className="p-5 grid gap-4 md:grid-cols-[150px_minmax(0,1fr)] md:items-center">
            <div>
              <div className="text-[13px] text-ink-3">Pulso de {s.name}</div>
              <div className="mt-1 flex items-end gap-3">
                <Score score={s.score} size="lg" />
              </div>
              {s.history.length > 1 && <div className="mt-2"><Trend points={s.history} width={90} height={26} /></div>}
            </div>
            <PulseLine pillars={s.pillars} score={s.score} width={600} height={90} labels className="w-full h-[110px]" />
          </div>
          {s.actions.length > 0 && (
            <div className="border-t border-line">
              <h3 className="px-5 pt-4 font-semibold">Lo que te recomendamos mejorar</h3>
              <ol className="divide-y divide-line">
                {s.actions.map((a) => (
                  <li key={a.key} className="px-5 py-4 grid gap-2 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Severity s={a.severity} />
                        <span className="text-[12.5px] text-ink-3">{PILLAR_LABEL[a.pillar]}</span>
                      </div>
                      <p className="mt-1.5 font-medium">{a.title}</p>
                      <p className="text-[14px] text-ink-2">{a.risk}</p>
                    </div>
                    <div className="no-print">
                      {a.requested ? (
                        <span className="inline-flex items-center gap-1.5 text-[14px] text-ok"><Check className="size-4" /> Pedido a {company}</span>
                      ) : (
                        <button className="btn btn-primary w-full md:w-auto" disabled={busy === a.key} onClick={() => ask(i, a.key)}>
                          ¿Lo arregla {company}?{a.price ? ` · ${money(a.price)}` : ''}
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          )}
          {s.good.length > 0 && (
            <div className="border-t border-line px-5 py-4">
              <h3 className="font-semibold text-[15px]">Lo que ya está bien</h3>
              <ul className="mt-2 grid gap-1 md:grid-cols-2 text-[14px] text-ink-2">
                {s.good.map((g) => (
                  <li key={g.title} className="flex gap-2"><Check className="size-4 text-ok mt-0.5 shrink-0" />{g.title}</li>
                ))}
              </ul>
            </div>
          )}
          {err && <p role="alert" className="px-5 pb-4 text-err text-[14px]">{err}</p>}
          {s.seal_url && (
            <a href={s.seal_url} target="_blank" rel="noreferrer" className="block border-t border-line px-5 py-3 text-[14px] text-cobalt">Ver la página pública del sello «Web verificada»</a>
          )}
        </section>
      ))}
    </>
  );
}

const months = () => {
  const out: string[] = [];
  const d = new Date();
  d.setDate(1);
  for (let i = 0; i < 6; i++) {
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    d.setMonth(d.getMonth() - 1);
  }
  return out;
};
const label = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  const s = new Date(y, mo - 1, 15).toLocaleDateString('es-ES', { month: 'long', year: 'numeric' });
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** Portal del cliente: página pública de solo lectura, con el enlace privado que le da Nodaria. */
export default function Portal({ token }: { token: string }) {
  const [month, setMonth] = useState(months()[0]);
  const [data, setData] = useState<PortalData | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const load = () =>
      fetch(`/v1/portal/${encodeURIComponent(token)}?month=${month}`)
        .then(async (r) => {
          const d = await r.json();
          if (!r.ok) throw new Error(d.error ?? 'No disponible');
          setData(d);
          document.title = `${d.client} · Estado de tus servicios`;
        })
        .catch((e) => setErr(e.message));
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [token, month, tick]);

  if (err) return <div className="min-h-full grid place-items-center p-6 text-center text-ink-2 max-w-[44ch] mx-auto">{err}</div>;
  if (!data) return <div className="min-h-full grid place-items-center text-ink-3">Cargando…</div>;
  const ok = data.status === 'ok';
  const company = data.report?.company.name ?? 'tu proveedor';

  return (
    <div className="min-h-full overflow-y-auto">
      <div className="max-w-[960px] mx-auto px-4 md:px-8 py-8 space-y-6">
        <header className="flex items-center justify-between gap-3">
          <div>
            <div className="text-[13px] text-ink-3">Estado de tus servicios</div>
            <h1 className="text-[26px] font-semibold tracking-tight">{data.client}</h1>
          </div>
          <div className="flex items-center gap-2 text-[13px] text-ink-2">
            <Logo className="size-6" /> {company}
          </div>
        </header>

        <section className={`panel p-5 flex items-center gap-4 ${ok ? '' : 'border-err/50'}`} aria-live="polite">
          {ok ? <CheckCircle2 className="size-9 text-ok shrink-0" /> : <CircleAlert className="size-9 text-err shrink-0" />}
          <div>
            <div className="text-[18px] font-semibold">{ok ? 'Todo funciona con normalidad' : 'Estamos revisando una incidencia'}</div>
            <div className="text-[14px] text-ink-2">
              {ok ? 'Tus webs responden y tus automatizaciones están trabajando.' : `${company} ya lo sabe y está trabajando en ello.`} Comprobado {ago(data.checked_at)}.
            </div>
          </div>
        </section>

        <div className="grid gap-4 md:grid-cols-2">
          {data.webs.length > 0 && (
            <section className="panel p-4">
              <h2 className="font-semibold mb-2">Webs</h2>
              <ul className="divide-y divide-line">
                {data.webs.map((w) => (
                  <li key={w.name} className="py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate">{w.name}</div>
                      <div className="text-[13px] text-ink-3 truncate">{w.url.replace(/^https?:\/\//, '')}</div>
                    </div>
                    <div className="text-right text-[13px]">
                      <div className={w.status === 'down' ? 'text-err font-medium' : 'text-ok font-medium'}>{w.status === 'down' ? 'Sin servicio' : 'Funciona'}</div>
                      <div className="text-ink-3">{w.uptime_30d === null ? '' : `${w.uptime_30d.toLocaleString('es-ES')} % en 30 días`}</div>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {data.automations.length > 0 && (
            <section className="panel p-4">
              <h2 className="font-semibold mb-2">Automatizaciones</h2>
              <ul className="divide-y divide-line">
                {data.automations.map((a) => (
                  <li key={a.name} className="py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate">{a.name}</div>
                      <div className="text-[13px] text-ink-3">Última vez {ago(a.last_run)}</div>
                    </div>
                    <div className="text-right text-[13px] text-ink-2 tabular-nums">{a.ok_24h} hoy</div>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        {data.pulso && data.pulso.sites.length > 0 && <PortalPulso sites={data.pulso.sites} token={token} company={company} reload={() => setTick((x) => x + 1)} />}

        {data.incidents.length > 0 && (
          <section className="panel p-4">
            <h2 className="font-semibold mb-2">Últimos 7 días</h2>
            <ul className="divide-y divide-line text-[14px]">
              {data.incidents.map((i, n) => (
                <li key={n} className="py-2 flex flex-wrap justify-between gap-2">
                  <span>{i.title}</span>
                  <span className={i.status === 'resolved' ? 'text-ok' : 'text-err'}>{i.status === 'resolved' ? `Resuelta ${ago(i.resolved_at)}` : 'En revisión'}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 className="text-[20px] font-semibold">Informe del mes</h2>
            <div className="flex gap-2 no-print">
              <select className="input w-auto" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Mes">
                {months().map((m) => (
                  <option key={m} value={m}>{label(m)}</option>
                ))}
              </select>
              <button className="btn btn-line" onClick={() => print()}>Descargar PDF</button>
            </div>
          </div>
          {data.report && <ReportView r={data.report} />}
        </section>
        <p className="text-center text-[12px] text-ink-3 no-print">Este enlace es privado: no lo compartas fuera de tu empresa.</p>
      </div>
    </div>
  );
}
