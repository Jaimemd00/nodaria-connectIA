import { Copy, KeyRound, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { roleAtLeast } from '@nodaria/connect-shared';
import { Empty, Notice, PageHeader } from '../components/ui';
import { api, useAuth } from '../lib/api';
import { ago, dateTime } from '../lib/format';
import { onLive } from '../lib/live';

interface Source {
  id: string;
  client: string;
  name: string;
  token_hint: string;
  last_event_at: string | null;
  created_at: string;
  last_24h: { event: string; count: number; sum: number | null }[];
}
interface SignalEvent {
  id: string;
  source_id: string;
  client: string;
  source: string;
  event: string;
  value: number | null;
  label: string | null;
  at: string;
}

const num = (n: number) => n.toLocaleString('es-ES', { maximumFractionDigits: 2 });

/** Ejemplos de cómo enviar una señal desde cada plataforma. */
function Recipes({ url }: { url: string }) {
  const [tab, setTab] = useState('n8n');
  const recipes: Record<string, { title: string; body: string }> = {
    n8n: {
      title: 'n8n (nodo HTTP Request al final del flujo)',
      body: `Método: POST\nURL: ${url}\nBody (JSON): { "event": "pedido", "value": {{ $json.total }}, "label": "web" }`,
    },
    woo: {
      title: 'WooCommerce (Ajustes → Avanzado → Webhooks)',
      body: `Tema: Pedido creado\nURL de entrega: ${url}?event=pedido&value_from=total&label_from=billing.city\nSolo se guardan el evento, el total y la ciudad; el resto del pedido se descarta.`,
    },
    presta: {
      title: 'PrestaShop, Shopify, Stripe o cualquier webhook',
      body: `URL: ${url}?event=pedido&value_from=<campo del importe>\nEjemplos de campo: Shopify «total_price», Stripe «data.object.amount».`,
    },
    cron: {
      title: 'Copias, cron o scripts (latido)',
      body: `curl -fsS "${url}?event=backup" > /dev/null\nCrea una regla «Deja de llegar una señal» para enterarte si deja de ejecutarse.`,
    },
  };
  return (
    <div className="mt-3">
      <div className="flex flex-wrap gap-1">
        {Object.entries({ n8n: 'n8n', woo: 'WooCommerce', presta: 'Otros webhooks', cron: 'Cron / copias' }).map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} className={`btn h-8 ${tab === k ? 'btn-primary' : 'btn-line'}`}>{l}</button>
        ))}
      </div>
      <p className="mt-2 text-[13px] text-ink-2">{recipes[tab].title}</p>
      <pre className="code mt-1 whitespace-pre-wrap break-all rounded-md bg-sunken p-3">{recipes[tab].body}</pre>
    </div>
  );
}

export default function Signals() {
  const role = useAuth((s) => s.session!.role);
  const canEdit = roleAtLeast(role, 'editor');
  const [sources, setSources] = useState<Source[] | null>(null);
  const [events, setEvents] = useState<SignalEvent[]>([]);
  const [adding, setAdding] = useState(false);
  const [created, setCreated] = useState<{ name: string; url: string } | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const load = () =>
    Promise.all([api<{ sources: Source[] }>('GET', '/v1/signals/sources'), api<{ events: SignalEvent[] }>('GET', '/v1/signals/events?limit=30')])
      .then(([s, e]) => {
        setSources(s.sources);
        setEvents(e.events);
      })
      .catch((e) => setMsg({ tone: 'error', text: e.message }));
  useEffect(() => {
    load();
    let t: ReturnType<typeof setTimeout> | null = null;
    return onLive((e) => {
      if (e.type !== 'signal.received') return;
      t ??= setTimeout(() => {
        t = null;
        load();
      }, 500);
    });
  }, []);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try {
      const r = await api<{ url: string }>('POST', '/v1/signals/sources', f);
      setCreated({ name: f.name, url: r.url });
      setAdding(false);
      load();
    } catch (err) {
      setMsg({ tone: 'error', text: (err as Error).message });
    }
  }

  return (
    <div className="pb-10">
      <PageHeader
        title="Señales"
        description="Cualquier plataforma puede avisar a Connect IA de lo que pasa en el negocio: un pedido, un lead, una copia hecha. Así ves la actividad real de cada cliente y te enteras si se para."
        actions={
          canEdit && (
            <button className="btn btn-primary" onClick={() => setAdding(true)}>
              <Plus className="size-4" /> Nueva fuente
            </button>
          )
        }
      />
      <div className="px-5 md:px-10 space-y-4">
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
        {adding && (
          <form onSubmit={save} className="panel p-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <div>
              <label className="label" htmlFor="s-client">Cliente</label>
              <input className="input" id="s-client" name="client" required placeholder="Globo Moda Infantil" />
            </div>
            <div>
              <label className="label" htmlFor="s-name">Fuente</label>
              <input className="input" id="s-name" name="name" required placeholder="Tienda online" />
            </div>
            <div className="flex gap-2">
              <button type="button" className="btn btn-ghost" onClick={() => setAdding(false)}>Cancelar</button>
              <button className="btn btn-primary">Crear</button>
            </div>
          </form>
        )}
        {created && (
          <div className="panel p-4 border-cobalt">
            <div className="font-medium">URL de «{created.name}»</div>
            <p className="text-[14px] text-ink-2">Cópiala ahora: por seguridad no se volverá a mostrar. Si la pierdes, genera otra.</p>
            <div className="mt-2 flex gap-2">
              <code className="code flex-1 break-all rounded-md bg-sunken px-3 py-2">{created.url}</code>
              <button className="btn btn-line" onClick={() => navigator.clipboard?.writeText(created.url)} aria-label="Copiar URL">
                <Copy className="size-4" />
              </button>
            </div>
            <Recipes url={created.url} />
            <div className="mt-3 text-right">
              <button className="btn btn-ghost" onClick={() => setCreated(null)}>Hecho</button>
            </div>
          </div>
        )}

        <div className="panel overflow-x-auto">
          {sources === null ? (
            <Empty title="Cargando…" />
          ) : sources.length === 0 ? (
            <Empty title="Sin fuentes">Crea una por sistema que quieras escuchar: la tienda de un cliente, su CRM, el cron de copias…</Empty>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Fuente</th>
                  <th>Últimas 24 h</th>
                  <th className="hidden sm:table-cell">Última señal</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {sources.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <div className="font-medium">{s.name}</div>
                      <div className="text-[13px] text-ink-3">{s.client} · token …{s.token_hint}</div>
                    </td>
                    <td>
                      {s.last_24h.length === 0 ? (
                        <span className="text-ink-3">Nada</span>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {s.last_24h.map((e) => (
                            <span key={e.event} className="rounded bg-sunken px-2 py-0.5 text-[13px]">
                              <span className="code">{e.event}</span> × {e.count}
                              {e.sum !== null && <span className="text-ink-2"> · {num(e.sum)}</span>}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="hidden sm:table-cell text-ink-2">{ago(s.last_event_at)}</td>
                    <td className="text-right whitespace-nowrap">
                      {canEdit && (
                        <>
                          <button
                            className="btn btn-ghost px-2"
                            aria-label={`Generar otra URL para ${s.name}`}
                            title="Generar otra URL (la anterior deja de funcionar)"
                            onClick={async () => {
                              if (!confirm('La URL actual dejará de funcionar. ¿Generar otra?')) return;
                              const r = await api<{ url: string }>('POST', `/v1/signals/sources/${s.id}/rotate`);
                              setCreated({ name: s.name, url: r.url });
                            }}
                          >
                            <KeyRound className="size-4" />
                          </button>
                          <button
                            className="btn btn-ghost px-2 hover:text-err"
                            aria-label={`Borrar ${s.name}`}
                            onClick={async () => {
                              if (!confirm(`¿Borrar ${s.name} y todas sus señales?`)) return;
                              await api('DELETE', `/v1/signals/sources/${s.id}`);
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
          )}
        </div>

        {events.length > 0 && (
          <section className="panel">
            <h2 className="px-4 pt-3 font-semibold">Últimas señales</h2>
            <ul className="divide-y divide-line">
              {events.map((e) => (
                <li key={e.id} className="px-4 py-2 flex flex-wrap gap-x-3 text-[14px]">
                  <span className="text-ink-3 tabular-nums w-[92px]">{dateTime(e.at)}</span>
                  <span className="code">{e.event}</span>
                  {e.value !== null && <span className="font-medium tabular-nums">{num(e.value)}</span>}
                  {e.label && <span className="text-ink-2">{e.label}</span>}
                  <span className="text-ink-3 ml-auto">{e.client} · {e.source}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
