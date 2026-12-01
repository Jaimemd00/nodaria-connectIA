import { Check, Copy, KeyRound, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { roleAtLeast } from '@nodaria/connect-shared';
import { Empty, Notice, PageHeader } from '../components/ui';
import { api, useAuth } from '../lib/api';
import { ago } from '../lib/format';
import { onLive } from '../lib/live';

interface HostRow {
  id: string;
  client: string;
  name: string;
  token_hint: string;
  hostname: string | null;
  os: string | null;
  cpus: number | null;
  disk_pct: number | null;
  disk_free_gb: number | null;
  mem_pct: number | null;
  load1: number | null;
  uptime_s: number | null;
  last_report_at: string | null;
  history: { at: string; disk: number; mem: number }[];
}

const tone = (v: number | null) => (v === null ? 'var(--c-ink-3)' : v >= 90 ? 'var(--c-err)' : v >= 80 ? 'var(--c-run)' : 'var(--c-ok)');
const silent = (h: HostRow) => !h.last_report_at || Date.now() - new Date(h.last_report_at).getTime() > 15 * 60_000;

/** Barra de uso: el color cambia al 80 % y al 90 %, que es cuando se avisa. */
function Meter({ label, value, detail }: { label: string; value: number | null; detail?: string }) {
  return (
    <div>
      <div className="flex items-baseline justify-between text-[13px]">
        <span className="text-ink-2">{label}</span>
        <span className="tabular-nums font-medium" style={{ color: tone(value) }}>{value === null ? '—' : `${Math.round(value)} %`}</span>
      </div>
      <div className="mt-1 h-2 rounded-full bg-sunken overflow-hidden" role="meter" aria-label={label} aria-valuenow={value ?? 0} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full rounded-full" style={{ width: `${Math.min(100, value ?? 0)}%`, background: tone(value) }} />
      </div>
      {detail && <div className="mt-1 text-[12px] text-ink-3">{detail}</div>}
    </div>
  );
}

function Spark({ points, k }: { points: HostRow['history']; k: 'disk' | 'mem' }) {
  if (points.length < 2) return null;
  const w = 120;
  const h = 26;
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${(i / (points.length - 1)) * w} ${h - 2 - (p[k] / 100) * (h - 4)}`).join(' ');
  return (
    <svg width={w} height={h} aria-hidden="true">
      <path d={d} fill="none" stroke="var(--c-ink-3)" strokeWidth="1.5" />
    </svg>
  );
}

function Install({ install, token }: { install: string; token: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-4 rounded-md bg-sunken p-4">
      <p className="text-[14px]">
        <strong className="font-medium">Ejecuta esto como root en el servidor.</strong> <span className="text-ink-2">Cada minuto enviará el disco, la memoria y la carga. No abre puertos ni acepta órdenes.</span>
      </p>
      <pre className="code mt-3 whitespace-pre-wrap break-all rounded bg-surface border border-line p-3">{install}</pre>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <button className="btn btn-line h-8 text-[13px]" onClick={() => { void navigator.clipboard?.writeText(install); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? 'Copiado' : 'Copiar'}
        </button>
        <span className="text-[13px] text-ink-3">El token (…{token.slice(-4)}) solo se enseña ahora; si lo pierdes, genera otro.</span>
      </div>
    </div>
  );
}

export default function Hosts() {
  const role = useAuth((s) => s.session!.role);
  const admin = roleAtLeast(role, 'admin');
  const [list, setList] = useState<HostRow[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [fresh, setFresh] = useState<{ id: string; token: string; install: string } | null>(null);
  const [error, setError] = useState('');
  const load = () => api<{ hosts: HostRow[] }>('GET', '/v1/hosts').then((r) => setList(r.hosts)).catch((e) => setError(e.message));
  useEffect(() => {
    load();
    let t: number | undefined;
    const off = onLive((e) => {
      if (e.type === 'host.updated') {
        clearTimeout(t);
        t = window.setTimeout(load, 1000);
      }
    });
    return () => {
      off();
      clearTimeout(t);
    };
  }, []);

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget));
    try {
      const r = await api<{ id: string; token: string; install: string }>('POST', '/v1/hosts', f);
      setFresh(r);
      setAdding(false);
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <>
      <PageHeader
        title="Servidores VPS"
        description="Disco, memoria y carga de los servidores de los clientes. Avisa antes de que el disco se llene o si un servidor deja de responder."
        actions={admin ? <button className="btn btn-primary" onClick={() => setAdding(true)}><Plus className="size-4" /> Añadir servidor</button> : undefined}
      />
      <div className="px-5 md:px-10 pb-16 grid gap-4">
        {error && <Notice>{error}</Notice>}
        {adding && (
          <form onSubmit={add} className="panel p-5 grid gap-4 md:grid-cols-[1fr_1fr_auto] md:items-end">
            <div>
              <label className="label" htmlFor="h-client">Cliente</label>
              <input id="h-client" name="client" className="input" required placeholder="Globo Moda Infantil" />
            </div>
            <div>
              <label className="label" htmlFor="h-name">Nombre del servidor</label>
              <input id="h-name" name="name" className="input" required placeholder="VPS tienda (DigitalOcean)" />
            </div>
            <div className="flex gap-2">
              <button type="button" className="btn btn-ghost" onClick={() => setAdding(false)}>Cancelar</button>
              <button className="btn btn-primary">Crear</button>
            </div>
          </form>
        )}
        {list?.length === 0 && !adding && (
          <div className="panel">
            <Empty title="Sin servidores todavía">Añade un servidor y pega dos líneas en él: en un minuto verás su disco y su memoria.</Empty>
          </div>
        )}
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {list?.map((h) => (
            <article key={h.id} className="panel p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="font-medium truncate">{h.name}</h2>
                  <p className="text-[13px] text-ink-3 truncate">{h.client}{h.hostname ? ` · ${h.hostname}` : ''}</p>
                </div>
                <span className={`shrink-0 inline-flex items-center gap-1.5 text-[13px] ${silent(h) ? 'text-err' : 'text-ok'}`}>
                  <span className={`size-2 rounded-full ${silent(h) ? 'bg-err' : 'bg-ok'}`} />
                  {h.last_report_at ? (silent(h) ? 'Sin informar' : 'Informando') : 'Esperando'}
                </span>
              </div>
              <div className="mt-4 grid gap-3">
                <Meter label="Disco" value={h.disk_pct} detail={h.disk_free_gb !== null ? `${h.disk_free_gb.toLocaleString('es-ES', { maximumFractionDigits: 1 })} GB libres` : undefined} />
                <Meter label="Memoria" value={h.mem_pct} />
              </div>
              <div className="mt-3 flex items-center justify-between text-[12.5px] text-ink-3">
                <span>
                  {h.load1 !== null ? `Carga ${h.load1.toLocaleString('es-ES')}${h.cpus ? ` / ${h.cpus} CPU` : ''}` : ''}
                  {h.uptime_s ? ` · encendido ${Math.floor(h.uptime_s / 86400)} días` : ''}
                </span>
                <Spark points={h.history} k="disk" />
              </div>
              <div className="mt-1 text-[12.5px] text-ink-3">{h.last_report_at ? `Último informe ${ago(h.last_report_at)}` : 'Aún no ha enviado datos'}{h.os ? ` · ${h.os}` : ''}</div>
              {fresh?.id === h.id && <Install install={fresh.install} token={fresh.token} />}
              {admin && (
                <div className="mt-4 flex gap-1 border-t border-line pt-3">
                  <button className="btn btn-ghost h-8 text-[13px]" onClick={() => api<{ token: string; install: string }>('POST', `/v1/hosts/${h.id}/token`).then((r) => setFresh({ id: h.id, ...r }))}>
                    <KeyRound className="size-3.5" /> Nuevo token
                  </button>
                  <button className="btn btn-ghost h-8 text-[13px] text-err ml-auto" onClick={() => confirm(`¿Quitar ${h.name}?`) && api('DELETE', `/v1/hosts/${h.id}`).then(load)}>
                    <Trash2 className="size-3.5" /> Quitar
                  </button>
                </div>
              )}
            </article>
          ))}
        </div>
      </div>
    </>
  );
}
