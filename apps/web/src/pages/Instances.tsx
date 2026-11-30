import { Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { N8N_API_SCOPES, roleAtLeast } from '@nodaria/connect-shared';
import { Empty, Notice, PageHeader, StatusDot } from '../components/ui';
import { api, useAuth, type Instance } from '../lib/api';
import { ago, INSTANCE_LABEL } from '../lib/format';
import { onLive } from '../lib/live';

export default function Instances() {
  const role = useAuth((s) => s.session!.role);
  const isAdmin = roleAtLeast(role, 'admin');
  const [rows, setRows] = useState<Instance[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'error' | 'ok'; text: string } | null>(null);

  const load = () => api<{ instances: Instance[] }>('GET', '/v1/instances').then((r) => setRows(r.instances)).catch((e) => setMsg({ tone: 'error', text: e.message }));
  useEffect(() => {
    load();
    return onLive((e) => {
      if (e.type === 'instance.health' || e.type === 'workflows.synced')
        setRows((rs) => rs?.map((r) => (e.type === 'instance.health' && r.id === e.instanceId ? { ...r, status: e.status, latency_ms: e.latencyMs ?? r.latency_ms, last_error: e.error ?? null, last_sync_at: e.status === 'online' ? e.at : r.last_sync_at } : r)) ?? rs);
    });
  }, []);

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = Object.fromEntries(new FormData(form)) as Record<string, string>;
    setBusy('new');
    setMsg(null);
    try {
      const r = await api<{ status: string; error: string | null }>('POST', '/v1/instances', f);
      form.reset();
      setAdding(false);
      setMsg(r.status === 'online' ? { tone: 'ok', text: `${f.client} conectado. Workflows y ejecuciones sincronizados.` } : { tone: 'error', text: `Guardado, pero n8n no responde bien: ${r.error}` });
      load();
    } catch (err) {
      setMsg({ tone: 'error', text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="pb-10">
      <PageHeader
        title="Clientes n8n"
        description="Cada cliente tiene su propio n8n en su servidor. Connect IA se conecta a cada uno con una clave de API de permisos mínimos, guardada cifrada."
        actions={
          isAdmin && (
            <button className="btn btn-primary" onClick={() => setAdding(true)}>
              <Plus className="size-4" /> Conectar n8n
            </button>
          )
        }
      />
      <div className="px-5 md:px-10 space-y-4">
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
        {adding && (
          <form onSubmit={add} className="panel p-5 grid gap-4 md:grid-cols-2" autoComplete="off">
            <div>
              <label className="label" htmlFor="i-client">Cliente</label>
              <input className="input" id="i-client" name="client" placeholder="Everest Financial" required />
            </div>
            <div>
              <label className="label" htmlFor="i-name">Nombre de la instancia</label>
              <input className="input" id="i-name" name="name" placeholder="n8n producción" required />
            </div>
            <div>
              <label className="label" htmlFor="i-url">URL de n8n</label>
              <input className="input code" id="i-url" name="baseUrl" type="url" placeholder="https://n8n.everestfinancial.es" required />
            </div>
            <div>
              <label className="label" htmlFor="i-key">Clave de API</label>
              <input className="input code" id="i-key" name="apiKey" type="password" required minLength={20} />
            </div>
            <div className="md:col-span-2 rounded-md bg-sunken p-3 text-[13.5px] text-ink-2 space-y-1.5">
              <p>
                En n8n, ve a <span className="text-ink">Settings → n8n API → Create an API key</span> y marca solo estos permisos:
              </p>
              <p className="flex flex-wrap gap-1.5">{N8N_API_SCOPES.map((s) => <span key={s} className="code rounded bg-surface border border-line px-1.5">{s}</span>)}</p>
              <p>Así Connect IA puede ver, activar, reintentar y parar, pero nunca crear ni borrar workflows ni leer credenciales. Recomendado: en el Nginx del cliente, permite <span className="code">/api/v1</span> solo desde la IP de Connect IA.</p>
            </div>
            <div className="md:col-span-2 flex justify-end gap-2">
              <button type="button" className="btn btn-ghost" onClick={() => setAdding(false)}>Cancelar</button>
              <button className="btn btn-primary" disabled={busy === 'new'}>{busy === 'new' ? 'Conectando…' : 'Conectar y sincronizar'}</button>
            </div>
          </form>
        )}

        <div className="panel overflow-x-auto">
          {rows === null ? (
            <Empty title="Cargando…" />
          ) : rows.length === 0 ? (
            <Empty title="Ningún n8n conectado">Conecta el primero para ver sus workflows, agentes y ejecuciones.</Empty>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Cliente</th>
                  <th>Estado</th>
                  <th className="hidden md:table-cell">Workflows</th>
                  <th className="hidden md:table-cell">Última lectura</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((i) => (
                  <tr key={i.id}>
                    <td>
                      <a className="font-medium hover:text-cobalt" href={`#/workflows?instance=${i.id}`}>{i.client}</a>
                      <div className="text-[13px] text-ink-3">{i.name} · <span className="code">{i.base_url}</span></div>
                    </td>
                    <td>
                      <span className="inline-flex items-center gap-2">
                        <StatusDot status={i.status} /> {INSTANCE_LABEL[i.status]}
                        {i.status === 'online' && i.latency_ms != null && <span className="text-ink-3 tabular-nums">{i.latency_ms} ms</span>}
                      </span>
                      {i.status !== 'online' && i.last_error && <div className="text-[12.5px] text-err max-w-[320px]">{i.last_error}</div>}
                    </td>
                    <td className="hidden md:table-cell tabular-nums">{i.active_workflows} activos de {i.workflows}</td>
                    <td className="hidden md:table-cell text-ink-2">{ago(i.last_sync_at)}</td>
                    <td className="text-right whitespace-nowrap">
                      <button
                        className="btn btn-ghost px-2"
                        title="Sincronizar ahora"
                        aria-label={`Sincronizar ${i.client}`}
                        disabled={busy === i.id}
                        onClick={async () => {
                          setBusy(i.id);
                          await api('POST', `/v1/instances/${i.id}/sync`).catch((e) => setMsg({ tone: 'error', text: e.message }));
                          await load();
                          setBusy(null);
                        }}
                      >
                        <RefreshCw className={`size-4 ${busy === i.id ? 'animate-spin' : ''}`} />
                      </button>
                      {isAdmin && (
                        <button
                          className="btn btn-ghost px-2 hover:text-err"
                          aria-label={`Desconectar ${i.client}`}
                          onClick={async () => {
                            if (!confirm(`¿Desconectar el n8n de ${i.client}? Su n8n sigue funcionando; Connect IA deja de verlo y borra su clave.`)) return;
                            await api('DELETE', `/v1/instances/${i.id}`);
                            load();
                          }}
                        >
                          <Trash2 className="size-4" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
