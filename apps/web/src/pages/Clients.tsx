import { Copy, FileBarChart, Link2, Pencil, Plus } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { roleAtLeast } from '@nodaria/connect-shared';
import { Empty, Notice, PageHeader } from '../components/ui';
import { api, useAuth } from '../lib/api';
import { money } from '../lib/format';

export interface ClientRow {
  id: string;
  name: string;
  contact_name: string | null;
  contact_email: string | null;
  monthly_fee: number | null;
  notes: string | null;
  portal_hint: string | null;
  portal_created_at: string | null;
  instances: number;
  monitors: number;
  sources: number;
  open_incidents: number;
  runs_month: number;
}

export default function Clients() {
  const canEdit = roleAtLeast(useAuth((s) => s.session!.role), 'editor');
  const [list, setList] = useState<ClientRow[] | null>(null);
  const [editing, setEditing] = useState<ClientRow | 'new' | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const load = () => api<{ clients: ClientRow[] }>('GET', '/v1/clients').then((r) => setList(r.clients)).catch((e) => setMsg({ tone: 'error', text: e.message }));
  useEffect(() => {
    load();
  }, []);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try {
      if (editing === 'new') await api('POST', '/v1/clients', f);
      else if (editing) await api('PATCH', `/v1/clients/${editing.id}`, { contact_name: f.contact_name, contact_email: f.contact_email, monthly_fee: f.monthly_fee, notes: f.notes });
      setEditing(null);
      setMsg({ tone: 'ok', text: 'Cliente guardado' });
      load();
    } catch (err) {
      setMsg({ tone: 'error', text: (err as Error).message });
    }
  }

  const [portal, setPortal] = useState<{ client: string; url: string } | null>(null);
  const isAdmin = roleAtLeast(useAuth((s) => s.session!.role), 'admin');
  async function newPortal(c: ClientRow) {
    if (c.portal_hint && !confirm(`${c.name} ya tiene un enlace. Si creas otro, el anterior deja de funcionar. ¿Seguir?`)) return;
    const r = await api<{ url: string }>('POST', `/v1/clients/${c.id}/portal`);
    setPortal({ client: c.name, url: r.url });
    load();
  }
  async function revokePortal(c: ClientRow) {
    if (!confirm(`¿Desactivar el portal de ${c.name}? El enlace dejará de funcionar.`)) return;
    await api('DELETE', `/v1/clients/${c.id}/portal`);
    load();
  }

  const fee = (list ?? []).reduce((a, c) => a + (c.monthly_fee ?? 0), 0);

  return (
    <div className="pb-10">
      <PageHeader
        title="Clientes"
        description={
          list?.length
            ? `${list.length} clientes${fee ? ` · ${money(fee)} al mes en mantenimiento` : ''}. Cada uno con sus n8n, webs, señales e informe mensual.`
            : 'Cada cliente con sus n8n, webs, señales e informe mensual.'
        }
        actions={
          canEdit && (
            <button className="btn btn-primary" onClick={() => setEditing('new')}>
              <Plus className="size-4" /> Nuevo cliente
            </button>
          )
        }
      />
      <div className="px-5 md:px-10 space-y-4">
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
        {portal && (
          <div className="panel p-4 border-cobalt space-y-2">
            <p className="font-medium">Portal de {portal.client}</p>
            <p className="text-[14px] text-ink-2">
              Envíaselo a tu cliente: verá en tiempo real si sus webs y automatizaciones funcionan, y su informe mensual. Es privado y se puede desactivar cuando quieras. Cópialo ahora: no se volverá a mostrar.
            </p>
            <div className="flex gap-2">
              <code className="code flex-1 break-all rounded-md bg-sunken px-3 py-2">{portal.url}</code>
              <button className="btn btn-line" aria-label="Copiar enlace" onClick={() => navigator.clipboard?.writeText(portal.url)}>
                <Copy className="size-4" />
              </button>
            </div>
            <div className="text-right"><button className="btn btn-ghost" onClick={() => setPortal(null)}>Hecho</button></div>
          </div>
        )}
        {editing && (
          <form onSubmit={save} className="panel p-4 grid gap-3 sm:grid-cols-2" key={editing === 'new' ? 'new' : editing.id}>
            <div className="sm:col-span-2 font-medium">{editing === 'new' ? 'Nuevo cliente' : editing.name}</div>
            {editing === 'new' && (
              <div className="sm:col-span-2">
                <label className="label" htmlFor="c-name">Nombre</label>
                <input className="input" id="c-name" name="name" required placeholder="Pinturas Civisol" />
                <p className="mt-1 text-[12px] text-ink-3">Usa el mismo nombre al conectar su n8n, sus webs o sus señales.</p>
              </div>
            )}
            <div>
              <label className="label" htmlFor="c-contact">Persona de contacto</label>
              <input className="input" id="c-contact" name="contact_name" defaultValue={editing === 'new' ? '' : (editing.contact_name ?? '')} />
            </div>
            <div>
              <label className="label" htmlFor="c-email">Email</label>
              <input className="input" id="c-email" name="contact_email" type="email" defaultValue={editing === 'new' ? '' : (editing.contact_email ?? '')} />
            </div>
            <div>
              <label className="label" htmlFor="c-fee">Cuota mensual de mantenimiento (€)</label>
              <input className="input" id="c-fee" name="monthly_fee" type="number" min={0} step="1" defaultValue={editing === 'new' ? '' : (editing.monthly_fee ?? '')} />
              <p className="mt-1 text-[12px] text-ink-3">El informe la compara con el valor que generan sus automatizaciones.</p>
            </div>
            <div>
              <label className="label" htmlFor="c-notes">Notas internas</label>
              <input className="input" id="c-notes" name="notes" defaultValue={editing === 'new' ? '' : (editing.notes ?? '')} />
            </div>
            <div className="sm:col-span-2 flex justify-end gap-2">
              <button type="button" className="btn btn-ghost" onClick={() => setEditing(null)}>Cancelar</button>
              <button className="btn btn-primary">Guardar</button>
            </div>
          </form>
        )}
        {list === null ? (
          <div className="panel"><Empty title="Cargando…" /></div>
        ) : list.length === 0 ? (
          <div className="panel"><Empty title="Aún no hay clientes">Créalos aquí o conecta su n8n: la ficha se crea sola.</Empty></div>
        ) : (
          <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {list.map((c) => (
              <li key={c.id} className="panel p-4 flex flex-col gap-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-[16px] truncate">{c.name}</div>
                    <div className="text-[13px] text-ink-3 truncate">{c.contact_name ?? c.contact_email ?? 'Sin contacto'}</div>
                  </div>
                  {c.open_incidents > 0 ? (
                    <a href="#/avisos" className="rounded bg-err/15 text-err px-2 py-0.5 text-[12px] font-medium whitespace-nowrap">
                      {c.open_incidents} {c.open_incidents === 1 ? 'incidencia' : 'incidencias'}
                    </a>
                  ) : (
                    <span className="rounded bg-ok/15 text-ok px-2 py-0.5 text-[12px] font-medium">Todo bien</span>
                  )}
                </div>
                <dl className="grid grid-cols-4 gap-2 text-center">
                  {[
                    ['n8n', c.instances],
                    ['Webs', c.monitors],
                    ['Señales', c.sources],
                    ['Este mes', c.runs_month],
                  ].map(([l, v]) => (
                    <div key={l as string} className="rounded-md bg-sunken py-1.5">
                      <dd className="font-semibold tabular-nums">{(v as number).toLocaleString('es-ES')}</dd>
                      <dt className="text-[12px] text-ink-3">{l}</dt>
                    </div>
                  ))}
                </dl>
                {isAdmin && (
                  <div className="flex items-center justify-between gap-2 text-[13px]">
                    <span className={c.portal_hint ? 'text-ok' : 'text-ink-3'}>{c.portal_hint ? 'Portal activo' : 'Sin portal'}</span>
                    <span className="flex gap-3 whitespace-nowrap">
                      {c.portal_hint && <button className="text-ink-2 hover:text-err" onClick={() => revokePortal(c)}>Desactivar</button>}
                      <button className="inline-flex items-center gap-1 text-cobalt hover:underline" onClick={() => newPortal(c)}>
                        <Link2 className="size-3.5" /> {c.portal_hint ? 'Otro enlace' : 'Crear portal'}
                      </button>
                    </span>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2 mt-auto">
                  <span className="text-[14px] text-ink-2">{c.monthly_fee ? `${money(c.monthly_fee)}/mes` : 'Sin cuota'}</span>
                  <div className="flex gap-1.5">
                    {canEdit && (
                      <button className="btn btn-ghost px-2" aria-label={`Editar ${c.name}`} onClick={() => setEditing(c)}>
                        <Pencil className="size-4" />
                      </button>
                    )}
                    <a className="btn btn-line" href={`#/informes?cliente=${encodeURIComponent(c.name)}`}>
                      <FileBarChart className="size-4" /> Informe
                    </a>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
