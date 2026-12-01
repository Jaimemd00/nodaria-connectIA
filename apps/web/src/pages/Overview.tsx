import { useEffect, useState } from 'react';
import { Empty, ExecStatus, Notice, PageHeader, StatusDot } from '../components/ui';
import { api, type Instance } from '../lib/api';
import { ago, dateTime, INSTANCE_LABEL, money } from '../lib/format';
import { onLive } from '../lib/live';
import { go } from '../lib/router';
import { Counts, PulseLine, Score } from '../components/pulso';
import type { SiteRow } from './Pulso';

interface Overview {
  totals: {
    instances: number;
    instances_online: number;
    workflows: number;
    active_workflows: number;
    agents: number;
    executions_24h: number;
    errors_24h: number;
    running: number;
    monitors: number;
    monitors_up: number;
    incidents_open: number;
    incidents_critical: number;
    signals_24h: number;
    hours_saved_month: number;
    ai_cost_month: number;
    hourly_rate: number;
  };
  failures: { instance_id: string; client: string; id: string; workflow_id: string; workflow_name: string; status: string; started_at: string }[];
  hourly: { hour_ms: string; ok: number; error: number }[];
}

export default function OverviewPage() {
  const [data, setData] = useState<Overview | null>(null);
  const [instances, setInstances] = useState<Instance[]>([]);
  const [error, setError] = useState('');
  const [sites, setSites] = useState<SiteRow[]>([]);
  useEffect(() => {
    api<{ sites: SiteRow[] }>('GET', '/v1/pulso/sites').then((r) => setSites(r.sites)).catch(() => {});
  }, []);

  const load = () =>
    Promise.all([api<Overview>('GET', '/v1/overview'), api<{ instances: Instance[] }>('GET', '/v1/instances')])
      .then(([o, i]) => {
        setData(o);
        setInstances(i.instances);
      })
      .catch((e) => setError(e.message));

  useEffect(() => {
    load();
    let t: number | undefined;
    const off = onLive((e) => {
      if (e.type === 'execution.updated' || e.type === 'instance.health' || e.type === 'incident.updated' || (e.type === 'monitor.updated' && e.changed)) {
        clearTimeout(t);
        t = window.setTimeout(load, 400);
      }
    });
    return () => {
      off();
      clearTimeout(t);
    };
  }, []);

  const t = data?.totals;
  const summary = t
    ? [
        `${t.instances_online} de ${t.instances} n8n conectados`,
        `${t.active_workflows} ${t.active_workflows === 1 ? 'workflow activo' : 'workflows activos'}`,
        `${t.agents} ${t.agents === 1 ? 'agente IA' : 'agentes IA'}`,
        `${t.executions_24h} ejecuciones en 24\u00a0h${t.errors_24h ? `, ${t.errors_24h} con error` : ''}`,
      ].join(' · ')
    : '';

  return (
    <div className="pb-10">
      <PageHeader title="Panel" description={summary || 'El estado de los n8n de tus clientes, en un vistazo.'} />
      <div className="px-5 md:px-10 space-y-8">
        {error && <Notice>{error}</Notice>}

        {t && (
          <section aria-label="Estado general" className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Tile
              href="#/avisos"
              label="Incidencias abiertas"
              value={t.incidents_open}
              tone={t.incidents_critical ? 'err' : t.incidents_open ? 'wait' : 'ok'}
              note={t.incidents_open ? (t.incidents_critical ? `${t.incidents_critical} ${t.incidents_critical === 1 ? 'crítica' : 'críticas'}` : 'Ninguna crítica') : 'Todo en orden'}
            />
            <Tile
              href="#/monitores"
              label="Webs y APIs funcionando"
              value={t.monitors ? `${t.monitors_up}/${t.monitors}` : '—'}
              tone={t.monitors && t.monitors_up < t.monitors ? 'err' : 'ok'}
              note={t.monitors ? (t.monitors_up < t.monitors ? `${t.monitors - t.monitors_up} ${t.monitors - t.monitors_up === 1 ? 'caída' : 'caídas'}` : 'Todas responden') : 'Añade la primera'}
            />
            <Tile
              href="#/instancias"
              label="n8n conectados"
              value={`${t.instances_online}/${t.instances}`}
              tone={t.instances && t.instances_online < t.instances ? 'err' : 'ok'}
              note={`${t.active_workflows} workflows activos`}
            />
            <Tile
              href="#/informes"
              label="Tiempo ahorrado este mes"
              value={`${t.hours_saved_month.toLocaleString('es-ES')} h`}
              tone="none"
              note={t.hours_saved_month ? `≈ ${money(t.hours_saved_month * t.hourly_rate)}${t.ai_cost_month ? ` · IA ${money(t.ai_cost_month)}` : ''}` : 'Indica cuánto ahorra cada workflow'}
            />
          </section>
        )}

        {sites.some((x) => x.score !== null) && (
          <section>
            <div className="flex items-end justify-between mb-3">
              <h2 className="text-[18px] font-semibold">Webs que necesitan atención</h2>
              <a href="#/pulso" className="text-[14px] text-cobalt">Ver todas en Pulso</a>
            </div>
            <ul className="grid gap-3 md:grid-cols-3">
              {sites
                .filter((x) => x.score !== null)
                .slice(0, 3)
                .map((x) => (
                  <li key={x.id}>
                    <a href={`#/pulso/${x.id}`} className="panel p-4 flex items-center gap-4 hover:border-ink-3">
                      <Score score={x.score} size="sm" />
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium truncate">{x.name}</span>
                        <span className="block text-[13px] truncate"><Counts counts={x.counts} /></span>
                        <PulseLine pillars={x.pillars} score={x.score} width={180} height={26} className="mt-1 w-full h-[26px]" />
                      </span>
                    </a>
                  </li>
                ))}
            </ul>
          </section>
        )}

        <section>
          <div className="flex items-end justify-between mb-3">
            <h2 className="text-[18px] font-semibold">Actividad de las últimas 24 horas</h2>
            {t && t.running > 0 && (
              <span className="inline-flex items-center gap-2 text-[14px]">
                <StatusDot status="running" pulse /> {t.running} en curso
              </span>
            )}
          </div>
          <div className="panel p-4">{data ? <Activity hourly={data.hourly} /> : <div className="h-[120px]" />}</div>
        </section>

        <section>
          <h2 className="text-[18px] font-semibold mb-3">Clientes</h2>
          <div className="panel overflow-x-auto">
            {instances.length === 0 ? (
              <Empty title="Todavía no hay ningún n8n conectado">
                Conecta el primero en <a className="text-cobalt underline" href="#/instancias">Clientes n8n</a>: solo necesitas su URL y una clave de API.
              </Empty>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>Cliente</th>
                    <th>Estado</th>
                    <th className="hidden sm:table-cell">Workflows activos</th>
                    <th>24 h</th>
                    <th className="hidden md:table-cell">Última lectura</th>
                  </tr>
                </thead>
                <tbody>
                  {instances.map((i) => (
                    <tr key={i.id} className="hover:bg-sunken cursor-pointer" onClick={() => go(`workflows?instance=${i.id}`)}>
                      <td>
                        <div className="font-medium">{i.client}</div>
                        <div className="text-[13px] text-ink-3">{i.name}</div>
                      </td>
                      <td>
                        <span className="inline-flex items-center gap-2">
                          <StatusDot status={i.status} /> {INSTANCE_LABEL[i.status]}
                          {i.status === 'online' && i.latency_ms != null && <span className="text-ink-3 tabular-nums">{i.latency_ms} ms</span>}
                        </span>
                      </td>
                      <td className="hidden sm:table-cell tabular-nums">
                        {i.active_workflows} <span className="text-ink-3">de {i.workflows}</span>
                      </td>
                      <td className="tabular-nums">
                        {i.executions_24h} {i.errors_24h > 0 && <span className="text-err">· {i.errors_24h} con error</span>}
                      </td>
                      <td className="hidden md:table-cell text-ink-2">{ago(i.last_sync_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>

        <section>
          <h2 className="text-[18px] font-semibold mb-3">Fallos recientes</h2>
          <div className="panel overflow-x-auto">
            {!data || data.failures.length === 0 ? (
              <Empty title="Sin fallos recientes" />
            ) : (
              <table className="table">
                <tbody>
                  {data.failures.map((f) => (
                    <tr key={`${f.instance_id}-${f.id}`} className="hover:bg-sunken cursor-pointer" onClick={() => go(`workflows/${f.instance_id}/${f.workflow_id}?exec=${f.id}`)}>
                      <td className="w-[140px] text-ink-2 tabular-nums whitespace-nowrap">{dateTime(f.started_at)}</td>
                      <td>
                        <div className="font-medium">{f.workflow_name}</div>
                        <div className="text-[13px] text-ink-3">{f.client}</div>
                      </td>
                      <td className="w-[160px]"><ExecStatus status={f.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

/** Barras por hora: correctas en verde, con error en rojo encima. */
function Activity({ hourly }: { hourly: Overview['hourly'] }) {
  const now = new Date();
  now.setMinutes(0, 0, 0);
  const hours = Array.from({ length: 24 }, (_, i) => {
    const d = new Date(now.getTime() - (23 - i) * 3600_000);
    const row = hourly.find((h) => Number(h.hour_ms) === d.getTime());
    return { d, ok: row?.ok ?? 0, error: row?.error ?? 0 };
  });
  const max = Math.max(1, ...hours.map((h) => h.ok + h.error));
  const total = hours.reduce((a, h) => a + h.ok + h.error, 0);
  return (
    <figure>
      <div className="flex items-end gap-[3px] h-[110px]" role="img" aria-label={`${total} ejecuciones en las últimas 24 horas`}>
        {hours.map((h) => (
          <div key={h.d.toISOString()} className="flex-1 flex flex-col justify-end h-full" title={`${h.d.getHours()}:00 · ${h.ok} correctas, ${h.error} con error`}>
            {h.error > 0 && <div className="bg-err rounded-t-[2px]" style={{ height: `${(h.error / max) * 100}%` }} />}
            {h.ok > 0 && <div className={`bg-ok ${h.error ? '' : 'rounded-t-[2px]'}`} style={{ height: `${(h.ok / max) * 100}%` }} />}
            {h.ok + h.error === 0 && <div className="bg-line h-[2px]" />}
          </div>
        ))}
      </div>
      <figcaption className="flex justify-between mt-2 text-[12px] text-ink-3 tabular-nums">
        <span>{hours[0].d.getHours()}:00</span>
        <span className="inline-flex gap-4">
          <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-sm bg-ok" /> Correctas</span>
          <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-sm bg-err" /> Con error</span>
        </span>
        <span>ahora</span>
      </figcaption>
    </figure>
  );
}

function Tile({ href, label, value, note, tone }: { href: string; label: string; value: number | string; note: string; tone: 'ok' | 'err' | 'wait' | 'none' }) {
  const bar = { ok: 'bg-ok', err: 'bg-err', wait: 'bg-wait', none: 'bg-line' }[tone];
  return (
    <a href={href} className="panel p-4 relative overflow-hidden hover:border-ink-3">
      <span className={`absolute left-0 top-0 bottom-0 w-1 ${bar}`} aria-hidden="true" />
      <div className="text-[13px] text-ink-2">{label}</div>
      <div className="mt-1 text-[28px] font-semibold tabular-nums leading-none">{value}</div>
      <div className={`mt-2 text-[13px] ${tone === 'err' ? 'text-err' : 'text-ink-3'}`}>{note}</div>
    </a>
  );
}
