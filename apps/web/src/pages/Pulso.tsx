import { Plus, RefreshCw } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { roleAtLeast, type Pillar, type PulsoSeverity } from '@nodaria/connect-shared';
import { Counts, PulseLine, Score, scoreColor, Trend } from '../components/pulso';
import { Empty, Notice, PageHeader } from '../components/ui';
import { api, useAuth } from '../lib/api';
import { ago, money } from '../lib/format';
import { onLive } from '../lib/live';
import { go } from '../lib/router';

export interface SiteRow {
  id: string;
  client: string;
  name: string;
  url: string;
  authorized: boolean;
  is_shop: boolean;
  score: number | null;
  pillars: Partial<Record<Pillar, number>> | null;
  last_scan_at: string | null;
  next_scan_at: string;
  seal_enabled: boolean;
  counts: Partial<Record<PulsoSeverity, number>> | null;
  scan_status: 'running' | 'done' | 'failed' | null;
  history: { score: number; at: string }[] | null;
  running: boolean;
}

const TABS = [
  { key: '', label: 'Webs' },
  { key: 'arreglos', label: 'Arreglos pedidos' },
  { key: 'contactos', label: 'Contactos del escáner' },
];

export default function Pulso({ tab = '' }: { tab?: string }) {
  const role = useAuth((s) => s.session!.role);
  return (
    <>
      <PageHeader
        title="Pulso"
        description="La nota de cada web de 0 a 100: si funciona, si es segura, si carga rápido, si sale en Google, si cumple la ley y si la recomienda la IA."
        actions={tab === '' && roleAtLeast(role, 'editor') ? <AddSiteButton /> : undefined}
      />
      <nav className="px-5 md:px-10 -mt-2 mb-5 flex gap-1 overflow-x-auto" aria-label="Secciones de Pulso">
        {TABS.filter((t) => t.key !== 'contactos' || roleAtLeast(role, 'admin')).map((t) => (
          <a
            key={t.key}
            href={`#/pulso${t.key ? `/${t.key}` : ''}`}
            aria-current={tab === t.key ? 'page' : undefined}
            className={`shrink-0 rounded-full px-3.5 h-8 inline-flex items-center text-[14px] ${tab === t.key ? 'bg-ink text-surface' : 'text-ink-2 hover:bg-sunken'}`}
          >
            {t.label}
          </a>
        ))}
      </nav>
      {tab === '' && <SiteList />}
      {tab === 'arreglos' && <FixRequests />}
      {tab === 'contactos' && <Leads />}
    </>
  );
}

// ---------------------------------------------------------------- añadir web
let openAdd: (() => void) | null = null;
function AddSiteButton() {
  return (
    <button className="btn btn-primary" onClick={() => openAdd?.()}>
      <Plus className="size-4" /> Añadir web
    </button>
  );
}

function AddSite({ onDone, onCancel }: { onDone: (id: string) => void; onCancel: () => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [clients, setClients] = useState<string[]>([]);
  useEffect(() => {
    api<{ clients: { name: string }[] }>('GET', '/v1/clients').then((r) => setClients(r.clients.map((c) => c.name))).catch(() => {});
  }, []);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const list = (k: string) => String(f.get(k) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    setBusy(true);
    setError('');
    try {
      const r = await api<{ id: string }>('POST', '/v1/pulso/sites', {
        client: f.get('client'),
        name: f.get('name'),
        url: f.get('url'),
        city: f.get('city') || undefined,
        is_shop: f.get('is_shop') === 'on',
        authorized: f.get('authorized') === 'on',
        brand_names: list('brand_names'),
        competitors: list('competitors'),
      });
      onDone(r.id);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="panel mx-5 md:mx-10 mb-6 p-5 md:p-6 grid gap-4 md:grid-cols-2" aria-label="Añadir una web a Pulso">
      <div>
        <label className="label" htmlFor="s-client">Cliente</label>
        <input className="input" id="s-client" name="client" required list="s-clients" placeholder="Globo Moda Infantil" />
        <datalist id="s-clients">{clients.map((c) => <option key={c} value={c} />)}</datalist>
      </div>
      <div>
        <label className="label" htmlFor="s-name">Nombre de la web</label>
        <input className="input" id="s-name" name="name" required placeholder="Tienda online" />
      </div>
      <div className="md:col-span-2">
        <label className="label" htmlFor="s-url">Dirección</label>
        <input className="input" id="s-url" name="url" type="url" required placeholder="https://modaglobo.es" />
      </div>
      <div>
        <label className="label" htmlFor="s-city">Ciudad o zona</label>
        <input className="input" id="s-city" name="city" placeholder="Écija" />
      </div>
      <div>
        <label className="label" htmlFor="s-brand">Cómo la llama la gente <span className="text-ink-3 font-normal">(separado por comas)</span></label>
        <input className="input" id="s-brand" name="brand_names" placeholder="Globo, Globo Moda Infantil" />
      </div>
      <div className="md:col-span-2">
        <label className="label" htmlFor="s-comp">Competidores de la zona <span className="text-ink-3 font-normal">(para compararla en la IA)</span></label>
        <input className="input" id="s-comp" name="competitors" placeholder="Tienda A, Tienda B" />
      </div>
      <label className="flex items-start gap-3 md:col-span-2 text-[14px]">
        <input type="checkbox" name="is_shop" className="mt-1 size-4 accent-[var(--c-cobalt)]" />
        <span>Es una tienda online <span className="text-ink-3">(se revisan productos, condiciones de venta y accesibilidad)</span></span>
      </label>
      <label className="flex items-start gap-3 md:col-span-2 rounded-md bg-sunken p-3 text-[14px]">
        <input type="checkbox" name="authorized" className="mt-1 size-4 accent-[var(--c-cobalt)]" />
        <span>
          <strong className="font-medium">El cliente ha autorizado por contrato las comprobaciones de seguridad.</strong>{' '}
          <span className="text-ink-2">
            Así se buscan ficheros sensibles a la vista (copias, contraseñas) y se rastrea la web entera. Sin autorización solo se hace lo que haría un buscador.
          </span>
        </span>
      </label>
      {error && <div className="md:col-span-2"><Notice>{error}</Notice></div>}
      <div className="md:col-span-2 flex gap-2 justify-end">
        <button type="button" className="btn btn-ghost" onClick={onCancel}>Cancelar</button>
        <button className="btn btn-primary" disabled={busy}>{busy ? 'Añadiendo…' : 'Añadir y analizar'}</button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- lista
function SiteList() {
  const [sites, setSites] = useState<SiteRow[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const load = () => api<{ sites: SiteRow[] }>('GET', '/v1/pulso/sites').then((r) => setSites(r.sites)).catch((e) => setError(e.message));
  useEffect(() => {
    openAdd = () => setAdding(true);
    load();
    const off = onLive((e) => {
      if (e.type === 'pulso.updated') load();
    });
    return () => {
      openAdd = null;
      off();
    };
  }, []);

  const measured = (sites ?? []).filter((s) => s.score !== null);
  const avg = measured.length ? Math.round(measured.reduce((a, s) => a + s.score!, 0) / measured.length) : null;
  const critical = (sites ?? []).reduce((a, s) => a + (s.counts?.critica ?? 0), 0);
  const atRisk = measured.filter((s) => s.score! < 50).length;

  return (
    <div className="px-5 md:px-10 pb-16">
      {adding && (
        <div className="-mx-5 md:-mx-10">
          <AddSite onCancel={() => setAdding(false)} onDone={(id) => go(`pulso/${id}`)} />
        </div>
      )}
      {error && <Notice>{error}</Notice>}
      {sites && sites.length > 0 && (
        <dl className="mb-6 grid grid-cols-3 gap-px overflow-hidden rounded-lg border border-line bg-line">
          {[
            ['Pulso medio', avg === null ? '—' : String(avg)],
            ['Webs en riesgo', String(atRisk)],
            ['Problemas críticos', String(critical)],
          ].map(([k, v]) => (
            <div key={k} className="bg-surface px-4 py-3">
              <dt className="text-[13px] text-ink-3">{k}</dt>
              <dd className={`text-[24px] font-semibold tabular-nums ${k !== 'Pulso medio' && v !== '0' ? 'text-err' : ''}`} style={k === 'Pulso medio' ? { color: scoreColor(avg) } : undefined}>{v}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="panel overflow-hidden">
        {!sites && <div className="p-6 text-ink-3">Cargando…</div>}
        {sites?.length === 0 && (
          <Empty title="Todavía no hay webs en Pulso">
            Añade la web de un cliente: en un par de minutos tendrás su nota, sus avisos de seguridad y las 5 mejoras más rentables.
            <div className="mt-4">
              <button className="btn btn-primary" onClick={() => setAdding(true)}>
                <Plus className="size-4" /> Añadir la primera web
              </button>
            </div>
          </Empty>
        )}
        <ul className="divide-y divide-line">
          {sites?.map((s) => (
            <li key={s.id}>
              <a href={`#/pulso/${s.id}`} className="grid grid-cols-[64px_1fr] md:grid-cols-[72px_minmax(0,1.3fr)_200px_minmax(0,1fr)_150px] items-center gap-x-4 gap-y-2 px-4 md:px-5 py-4 hover:bg-sunken">
                <span className="row-span-2 md:row-span-1">
                  {s.running && s.score === null ? <RefreshCw className="size-6 text-ink-3 animate-spin motion-reduce:animate-none" aria-label="Analizando" /> : <Score score={s.score} size="sm" />}
                </span>
                <span className="min-w-0">
                  <span className="block font-medium truncate">{s.name}</span>
                  <span className="block text-[13px] text-ink-3 truncate">
                    {s.client} · {s.url.replace(/^https?:\/\//, '')}
                  </span>
                </span>
                <span className="hidden md:block">
                  <PulseLine pillars={s.pillars} score={s.score} width={200} height={36} className="w-[200px] h-9" />
                </span>
                <span className="text-[14px] col-start-2 md:col-start-auto">
                  {s.running ? <span className="text-ink-2">Analizando ahora…</span> : <Counts counts={s.counts} />}
                </span>
                <span className="hidden md:flex flex-col items-end gap-0.5 text-[13px] text-ink-3">
                  {s.history && <Trend points={s.history} width={80} height={24} />}
                  {s.last_scan_at ? `Analizada ${ago(s.last_scan_at)}` : 'Sin analizar'}
                </span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- peticiones de arreglo
interface FixRow {
  id: string;
  site_id: string;
  site: string;
  client: string;
  title: string;
  price: number | null;
  via: 'panel' | 'portal';
  status: 'new' | 'accepted' | 'done' | 'rejected';
  created_at: string;
}
const FIX_STATUS = { new: 'Nueva', accepted: 'Aceptada', done: 'Hecha', rejected: 'Descartada' };

function FixRequests() {
  const role = useAuth((s) => s.session!.role);
  const [list, setList] = useState<FixRow[] | null>(null);
  const [error, setError] = useState('');
  const load = () => api<{ requests: FixRow[] }>('GET', '/v1/pulso/fix-requests').then((r) => setList(r.requests)).catch((e) => setError(e.message));
  useEffect(() => void load(), []);
  const set = (id: string, status: FixRow['status']) => api('PATCH', `/v1/pulso/fix-requests/${id}`, { status }).then(load).catch((e) => setError(e.message));
  const open = (list ?? []).filter((r) => r.status === 'new' || r.status === 'accepted');
  const total = open.reduce((a, r) => a + (r.price ?? 0), 0);
  return (
    <div className="px-5 md:px-10 pb-16">
      {error && <Notice>{error}</Notice>}
      {open.length > 0 && (
        <p className="mb-4 text-ink-2">
          {open.length} arreglo{open.length === 1 ? '' : 's'} pendiente{open.length === 1 ? '' : 's'} por <strong className="text-ink">{money(total)}</strong>.
        </p>
      )}
      <div className="panel overflow-hidden">
        {list?.length === 0 && <Empty title="Nadie ha pedido arreglos todavía">Cuando un cliente pulse «¿Lo arregla Nodaria?» en su portal, o lo pidas desde una web, aparecerá aquí.</Empty>}
        <ul className="divide-y divide-line">
          {list?.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 px-4 md:px-5 py-3.5">
              <div className="min-w-0 flex-1">
                <a href={`#/pulso/${r.site_id}`} className="font-medium hover:text-cobalt">{r.title}</a>
                <div className="text-[13px] text-ink-3">
                  {r.client} · {r.site} · {r.via === 'portal' ? 'lo pidió el cliente' : 'desde el panel'} {ago(r.created_at)}
                </div>
              </div>
              <span className="tabular-nums">{r.price ? money(r.price) : 'A presupuestar'}</span>
              {roleAtLeast(role, 'editor') ? (
                <select className="input w-auto" value={r.status} onChange={(e) => set(r.id, e.target.value as FixRow['status'])} aria-label={`Estado de «${r.title}»`}>
                  {Object.entries(FIX_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              ) : (
                <span className="text-ink-2">{FIX_STATUS[r.status]}</span>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- contactos del escáner
interface Lead {
  id: string;
  url: string;
  email: string | null;
  score: number | null;
  top: { title: string }[];
  status: 'new' | 'contacted' | 'client' | 'discarded';
  created_at: string;
}
const LEAD_STATUS = { new: 'Nuevo', contacted: 'Contactado', client: 'Cliente', discarded: 'Descartado' };

function Leads() {
  const [list, setList] = useState<Lead[] | null>(null);
  const [all, setAll] = useState(false);
  const [error, setError] = useState('');
  const load = () => api<{ leads: Lead[] }>('GET', '/v1/pulso/leads').then((r) => setList(r.leads)).catch((e) => setError(e.message));
  useEffect(() => void load(), []);
  const shown = (list ?? []).filter((l) => all || l.email);
  const scannerUrl = `${location.origin}/#/escaner`;
  return (
    <div className="px-5 md:px-10 pb-16">
      {error && <Notice>{error}</Notice>}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 text-[14px]">
        <p className="text-ink-2">
          El escáner gratuito está en <a className="text-cobalt underline" href={scannerUrl} target="_blank" rel="noreferrer">{scannerUrl.replace(/^https?:\/\//, '')}</a>. Enlázalo desde nodariatech.es.
        </p>
        <label className="flex items-center gap-2 text-ink-2">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} className="size-4" /> Ver también los análisis sin email
        </label>
      </div>
      <div className="panel overflow-hidden">
        {list && shown.length === 0 && <Empty title="Sin contactos todavía">Cuando alguien analice su web y deje su email, aparecerá aquí con su nota y sus 3 problemas.</Empty>}
        <ul className="divide-y divide-line">
          {shown.map((l) => (
            <li key={l.id} className="grid gap-2 px-4 md:px-5 py-3.5 md:grid-cols-[56px_1fr_auto] md:items-center">
              <Score score={l.score} size="sm" />
              <div className="min-w-0">
                <div className="font-medium truncate">{l.url.replace(/^https?:\/\//, '')}</div>
                <div className="text-[13px] text-ink-3 truncate">
                  {l.email ? <a className="text-cobalt" href={`mailto:${l.email}`}>{l.email}</a> : 'Sin email'} · {ago(l.created_at)}
                  {l.top[0] && ` · ${l.top[0].title}`}
                </div>
              </div>
              <select
                className="input w-auto"
                value={l.status}
                aria-label={`Estado del contacto ${l.url}`}
                onChange={(e) => api('PATCH', `/v1/pulso/leads/${l.id}`, { status: e.target.value }).then(load).catch((er) => setError(er.message))}
              >
                {Object.entries(LEAD_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
