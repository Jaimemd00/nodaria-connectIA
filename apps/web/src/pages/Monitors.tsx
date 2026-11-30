import { Pause, Play, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { daysUntil, roleAtLeast } from '@nodaria/connect-shared';
import { Empty, Notice, PageHeader, StatusDot } from '../components/ui';
import { api, useAuth } from '../lib/api';
import { ago } from '../lib/format';
import { onLive } from '../lib/live';

export interface MonitorRow {
  id: string;
  client: string;
  name: string;
  url: string;
  keyword: string | null;
  interval_s: number;
  paused: boolean;
  status: 'up' | 'down' | 'degraded' | 'unknown';
  latency_ms: number | null;
  last_error: string | null;
  last_checked_at: string | null;
  last_change_at: string | null;
  cert_expires_at: string | null;
  cert_issuer: string | null;
  uptime_24h: number | null;
  uptime_30d: number | null;
  recent: { ok: boolean; ms: number | null; at: string }[];
}

export const MON_LABEL = { up: 'Funciona', down: 'Caída', degraded: 'Lenta', unknown: 'Sin comprobar' };
const DOT = { up: 'online', down: 'offline', degraded: 'waiting', unknown: 'unknown' };

/** Últimas comprobaciones como barras: altura = tiempo de respuesta, rojo = fallo. */
function Bars({ recent }: { recent: MonitorRow['recent'] }) {
  const max = Math.max(300, ...recent.map((r) => r.ms ?? 0));
  return (
    <div className="flex items-end gap-[2px] h-7" aria-hidden="true">
      {recent.map((r, i) => (
        <span
          key={i}
          className={`w-[4px] rounded-sm ${r.ok ? 'bg-ok/70' : 'bg-err'}`}
          style={{ height: r.ok ? `${Math.max(12, ((r.ms ?? 0) / max) * 100)}%` : '100%' }}
        />
      ))}
    </div>
  );
}

function CertBadge({ m }: { m: MonitorRow }) {
  const d = daysUntil(m.cert_expires_at);
  if (d === null) return <span className="text-ink-3">{m.url.startsWith('https') ? '—' : 'Sin SSL'}</span>;
  const cls = d < 7 ? 'text-err' : d < 21 ? 'text-ink' : 'text-ink-2';
  return <span className={cls} title={m.cert_issuer ?? undefined}>{d < 0 ? 'Caducado' : `${d} días`}</span>;
}

export default function Monitors() {
  const role = useAuth((s) => s.session!.role);
  const canEdit = roleAtLeast(role, 'editor');
  const [list, setList] = useState<MonitorRow[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const load = () => api<{ monitors: MonitorRow[] }>('GET', '/v1/monitors').then((r) => setList(r.monitors)).catch((e) => setMsg({ tone: 'error', text: e.message }));
  useEffect(() => {
    load();
    let t: ReturnType<typeof setTimeout> | null = null;
    return onLive((e) => {
      if (e.type !== 'monitor.updated') return;
      t ??= setTimeout(() => {
        t = null;
        load();
      }, 800);
    });
  }, []);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = Object.fromEntries(new FormData(form)) as Record<string, string>;
    try {
      await api('POST', '/v1/monitors', f);
      form.reset();
      setAdding(false);
      setMsg({ tone: 'ok', text: `Vigilando ${f.name}. La primera comprobación tarda unos segundos.` });
      setTimeout(load, 2500);
    } catch (err) {
      setMsg({ tone: 'error', text: (err as Error).message });
    }
  }

  const groups = Object.entries(
    (list ?? []).reduce<Record<string, MonitorRow[]>>((acc, m) => {
      (acc[m.client] ??= []).push(m);
      return acc;
    }, {}),
  );
  const down = (list ?? []).filter((m) => m.status === 'down' && !m.paused).length;

  return (
    <div className="pb-10">
      <PageHeader
        title="Webs y APIs"
        description="Comprueba cada minuto que las webs, tiendas y APIs de tus clientes responden, cuánto tardan y cuándo caduca su certificado SSL."
        actions={
          canEdit && (
            <button className="btn btn-primary" onClick={() => setAdding(true)}>
              <Plus className="size-4" /> Vigilar una web
            </button>
          )
        }
      />
      <div className="px-5 md:px-10 space-y-4">
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
        {down > 0 && <Notice>{down === 1 ? 'Hay 1 web caída.' : `Hay ${down} webs caídas.`}</Notice>}
        {adding && (
          <form onSubmit={save} className="panel p-4 grid gap-3 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="m-client">Cliente</label>
              <input className="input" id="m-client" name="client" required placeholder="Globo Moda Infantil" list="clientes" />
            </div>
            <div>
              <label className="label" htmlFor="m-name">Nombre</label>
              <input className="input" id="m-name" name="name" required placeholder="Tienda online" />
            </div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="m-url">URL</label>
              <input className="input code" id="m-url" name="url" type="url" required placeholder="https://modaglobo.es" />
            </div>
            <div>
              <label className="label" htmlFor="m-kw">Texto que debe aparecer (opcional)</label>
              <input className="input" id="m-kw" name="keyword" placeholder="Añadir al carrito" />
              <p className="mt-1 text-[12px] text-ink-3">Detecta webs que responden pero muestran un error o la página de mantenimiento.</p>
            </div>
            <div>
              <label className="label" htmlFor="m-int">Cada cuánto</label>
              <select className="input" id="m-int" name="interval_s" defaultValue="60">
                <option value="30">30 segundos</option>
                <option value="60">1 minuto</option>
                <option value="300">5 minutos</option>
                <option value="900">15 minutos</option>
              </select>
            </div>
            <div className="sm:col-span-2 flex justify-end gap-2">
              <button type="button" className="btn btn-ghost" onClick={() => setAdding(false)}>Cancelar</button>
              <button className="btn btn-primary">Empezar a vigilar</button>
            </div>
          </form>
        )}

        {list === null ? (
          <div className="panel"><Empty title="Cargando…" /></div>
        ) : list.length === 0 ? (
          <div className="panel">
            <Empty title="Aún no vigilas ninguna web">Empieza por las tiendas en producción: si se caen, te enterarás antes que el cliente.</Empty>
          </div>
        ) : (
          groups.map(([client, items]) => (
            <section key={client} className="panel overflow-x-auto">
              <h2 className="px-4 pt-3 pb-1 font-semibold">{client}</h2>
              <table className="table md:table-fixed">
                <thead>
                  <tr>
                    <th className="md:w-[42%]">Web</th>
                    <th className="hidden lg:table-cell lg:w-[22%]">Últimas comprobaciones</th>
                    <th className="hidden sm:table-cell md:w-[14%]">Disponibilidad</th>
                    <th className="hidden md:table-cell md:w-[11%]">SSL</th>
                    <th className="md:w-[132px]" />
                  </tr>
                </thead>
                <tbody>
                  {items.map((m) => (
                    <tr key={m.id} className={m.paused ? 'opacity-60' : ''}>
                      <td>
                        <div className="flex items-center gap-2">
                          <StatusDot status={DOT[m.status]} />
                          <span className="font-medium">{m.name}</span>
                        </div>
                        <div className="text-[13px] text-ink-3 truncate max-w-[34ch]">{m.url.replace(/^https?:\/\//, '')}</div>
                        <div className={`text-[13px] ${m.status === 'down' ? 'text-err' : 'text-ink-2'}`}>
                          {m.paused ? 'En pausa' : MON_LABEL[m.status]}
                          {m.latency_ms !== null && m.status !== 'down' && ` · ${m.latency_ms} ms`}
                          {m.last_error && m.status !== 'up' && ` · ${m.last_error}`}
                          {m.last_checked_at && ` · ${ago(m.last_checked_at)}`}
                        </div>
                      </td>
                      <td className="hidden lg:table-cell"><Bars recent={m.recent} /></td>
                      <td className="hidden sm:table-cell tabular-nums">
                        <div>{m.uptime_24h === null ? '—' : `${m.uptime_24h.toLocaleString('es-ES')} %`}</div>
                        <div className="text-[13px] text-ink-3">30 días: {m.uptime_30d === null ? '—' : `${m.uptime_30d.toLocaleString('es-ES')} %`}</div>
                      </td>
                      <td className="hidden md:table-cell"><CertBadge m={m} /></td>
                      <td className="text-right whitespace-nowrap">
                        <button className="btn btn-ghost px-2" aria-label={`Comprobar ${m.name} ahora`} onClick={() => api('POST', `/v1/monitors/${m.id}/check`).then(load)}>
                          <RefreshCw className="size-4" />
                        </button>
                        {canEdit && (
                          <>
                            <button
                              className="btn btn-ghost px-2"
                              aria-label={m.paused ? `Reanudar ${m.name}` : `Pausar ${m.name}`}
                              onClick={() => api('PATCH', `/v1/monitors/${m.id}`, { paused: !m.paused }).then(load)}
                            >
                              {m.paused ? <Play className="size-4" /> : <Pause className="size-4" />}
                            </button>
                            <button
                              className="btn btn-ghost px-2 hover:text-err"
                              aria-label={`Dejar de vigilar ${m.name}`}
                              onClick={async () => {
                                if (!confirm(`¿Dejar de vigilar ${m.name}? Se borra su historial.`)) return;
                                await api('DELETE', `/v1/monitors/${m.id}`);
                                load();
                              }}
                            >
                              <Trash2 className="size-4" />
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ))
        )}
        <datalist id="clientes">
          {[...new Set((list ?? []).map((m) => m.client))].map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      </div>
    </div>
  );
}
