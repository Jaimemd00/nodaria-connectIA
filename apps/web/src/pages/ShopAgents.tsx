import { ArrowLeft, Check, Copy, MessageCircle, Plus, RefreshCw, Send, Trash2, UserRound } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { roleAtLeast } from '@nodaria/connect-shared';
import { Empty, Notice, PageHeader } from '../components/ui';
import { api, useAuth } from '../lib/api';
import { ago, money } from '../lib/format';
import { onLive } from '../lib/live';
import { go } from '../lib/router';

interface AgentListRow {
  id: string;
  client: string;
  name: string;
  provider: 'basic' | 'anthropic' | 'openai';
  enabled: boolean;
  catalog_count: number;
  catalog_synced_at: string | null;
  catalog_error: string | null;
  color: string;
  conversations_month: number;
  waiting: number;
  cost_month: number;
}
const MODE = { basic: 'Básico (sin IA)', anthropic: 'IA · Claude', openai: 'IA · ChatGPT' };

export default function ShopAgents({ id, conversation }: { id?: string; conversation?: string }) {
  return id ? <AgentDetail id={id} conversation={conversation} /> : <AgentList />;
}

// ---------------------------------------------------------------- lista y alta
function AgentList() {
  const role = useAuth((s) => s.session!.role);
  const [list, setList] = useState<AgentListRow[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ agents: AgentListRow[] }>('GET', '/v1/shop-agents').then((r) => setList(r.agents)).catch((e) => setError(e.message));
  }, []);
  return (
    <>
      <PageHeader
        title="Agente Connect"
        description="El asistente que atiende en la web de cada tienda: tallas, stock, envíos y pedidos. Lo delicado (descuentos, devoluciones) lo aprueba el dueño desde el móvil."
        actions={roleAtLeast(role, 'admin') ? <button className="btn btn-primary" onClick={() => setAdding(true)}><Plus className="size-4" /> Crear agente</button> : undefined}
      />
      <div className="px-5 md:px-10 pb-16 grid gap-4">
        {error && <Notice>{error}</Notice>}
        {adding && <AgentForm onDone={(newId) => go(`agente/${newId}`)} onCancel={() => setAdding(false)} />}
        {list?.length === 0 && !adding && (
          <div className="panel">
            <Empty title="Ningún agente todavía">
              Crea uno para una tienda: lo pruebas aquí mismo y, cuando te guste, se instala con una línea en su web.
            </Empty>
          </div>
        )}
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {list?.map((a) => (
            <a key={a.id} href={`#/agente/${a.id}`} className="panel p-5 hover:border-ink-3 block">
              <div className="flex items-center gap-3">
                <span className="size-10 rounded-full grid place-items-center text-white shrink-0" style={{ background: a.color }}>
                  <MessageCircle className="size-5" />
                </span>
                <div className="min-w-0">
                  <h2 className="font-medium truncate">{a.name} · {a.client}</h2>
                  <p className="text-[13px] text-ink-3">{MODE[a.provider]}{a.enabled ? '' : ' · desactivado'}</p>
                </div>
              </div>
              <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
                <div><dt className="text-[12px] text-ink-3">Este mes</dt><dd className="text-[20px] font-semibold tabular-nums">{a.conversations_month}</dd></div>
                <div><dt className="text-[12px] text-ink-3">Esperan persona</dt><dd className={`text-[20px] font-semibold tabular-nums ${a.waiting ? 'text-err' : ''}`}>{a.waiting}</dd></div>
                <div><dt className="text-[12px] text-ink-3">Coste IA</dt><dd className="text-[20px] font-semibold tabular-nums">{money(a.cost_month)}</dd></div>
              </dl>
              <p className={`mt-3 text-[13px] ${a.catalog_error ? 'text-err' : 'text-ink-3'}`}>
                {a.catalog_error ? `Catálogo: ${a.catalog_error}` : a.catalog_synced_at ? `${a.catalog_count} productos · leído ${ago(a.catalog_synced_at)}` : 'Sin catálogo'}
              </p>
            </a>
          ))}
        </div>
      </div>
    </>
  );
}

interface AgentFull {
  id: string;
  client: string;
  name: string;
  public_key: string;
  allowed_origins: string[];
  greeting: string;
  knowledge: string;
  handoff_text: string;
  provider: 'basic' | 'anthropic' | 'openai';
  model: string | null;
  secret_name: string | null;
  catalog_url: string | null;
  order_webhook_url: string | null;
  notify_url: string | null;
  inbox_token_hint: string | null;
  color: string;
  enabled: boolean;
  retention_days: number;
  monthly_cap_eur: number;
  catalog_synced_at: string | null;
  catalog_count: number;
  catalog_error: string | null;
}

function AgentForm({ agent, onDone, onCancel }: { agent?: AgentFull; onDone: (id: string) => void; onCancel?: () => void }) {
  const [error, setError] = useState('');
  const [provider, setProvider] = useState(agent?.provider ?? 'basic');
  const [saved, setSaved] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const get = (k: string) => String(f.get(k) ?? '').trim();
    const body = {
      client: get('client'),
      name: get('name'),
      greeting: get('greeting') || undefined,
      knowledge: get('knowledge'),
      handoff_text: get('handoff_text'),
      provider,
      model: provider === 'basic' ? null : get('model') || null,
      secret_name: provider === 'basic' ? null : get('secret_name') || null,
      catalog_url: get('catalog_url') || null,
      order_webhook_url: get('order_webhook_url') || null,
      notify_url: get('notify_url') || null,
      allowed_origins: get('allowed_origins').split(/[\s,]+/).filter(Boolean),
      color: get('color'),
      retention_days: Number(get('retention_days')),
      monthly_cap_eur: Number(get('monthly_cap_eur')),
      enabled: f.get('enabled') === 'on',
    };
    try {
      if (agent) {
        await api('PATCH', `/v1/shop-agents/${agent.id}`, body);
        setSaved(true);
        setTimeout(() => setSaved(false), 2500);
        onDone(agent.id);
      } else {
        const r = await api<{ id: string }>('POST', '/v1/shop-agents', body);
        onDone(r.id);
      }
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <form onSubmit={submit} className="panel p-5 grid gap-4 md:grid-cols-2" aria-label={agent ? 'Configuración del agente' : 'Crear agente'}>
      <div>
        <label className="label" htmlFor="a-client">Tienda (cliente)</label>
        <input id="a-client" name="client" className="input" required defaultValue={agent?.client} placeholder="Globo Moda Infantil" />
      </div>
      <div>
        <label className="label" htmlFor="a-name">Nombre del asistente</label>
        <input id="a-name" name="name" className="input" required defaultValue={agent?.name ?? 'Lola'} />
      </div>
      <div className="md:col-span-2">
        <label className="label" htmlFor="a-greet">Saludo <span className="text-ink-3 font-normal">(debe decir que es un asistente virtual)</span></label>
        <input id="a-greet" name="greeting" className="input" defaultValue={agent?.greeting} placeholder="¡Hola! Soy Lola, la asistente virtual de la tienda. ¿Qué buscas?" />
      </div>
      <div className="md:col-span-2">
        <label className="label" htmlFor="a-know">Lo que debe saber de la tienda <span className="text-ink-3 font-normal">(un tema por párrafo: horario, envíos, devoluciones, dirección, pagos)</span></label>
        <textarea id="a-know" name="knowledge" className="textarea h-36" defaultValue={agent?.knowledge} placeholder={'Envíos: 24-48 h con GLS, gratis desde 50 €.\n\nDevoluciones: 30 días para devolver o cambiar.\n\nHorario: de lunes a sábado, de 10:00 a 14:00 y de 17:30 a 20:30.'} />
      </div>
      <div>
        <label className="label" htmlFor="a-cat">Catálogo <span className="text-ink-3 font-normal">(JSON, WooCommerce o sitemap)</span></label>
        <input id="a-cat" name="catalog_url" type="url" className="input" defaultValue={agent?.catalog_url ?? ''} placeholder="https://tienda.es/wp-json/wc/store/v1/products" />
      </div>
      <div>
        <label className="label" htmlFor="a-order">Estado de pedidos <span className="text-ink-3 font-normal">(webhook de n8n, opcional)</span></label>
        <input id="a-order" name="order_webhook_url" type="url" className="input" defaultValue={agent?.order_webhook_url ?? ''} placeholder="https://n8n.cliente.es/webhook/pedido" />
      </div>
      <div className="md:col-span-2">
        <label className="label" htmlFor="a-notify">Aviso a la web de la tienda <span className="text-ink-3 font-normal">(opcional: si tiene bandeja propia)</span></label>
        <input id="a-notify" name="notify_url" type="url" className="input" defaultValue={agent?.notify_url ?? ''} placeholder="https://tienda.es/api/connect/aviso-chat" />
      </div>
      <div>
        <label className="label" htmlFor="a-orig">Webs donde puede funcionar <span className="text-ink-3 font-normal">(separadas por comas)</span></label>
        <input id="a-orig" name="allowed_origins" className="input" defaultValue={agent?.allowed_origins.join(', ')} placeholder="https://modaglobo.es, https://www.modaglobo.es" />
      </div>
      <fieldset className="md:col-span-2">
        <legend className="label">Cómo responde</legend>
        <div className="grid gap-2 md:grid-cols-3">
          {(['basic', 'anthropic', 'openai'] as const).map((p) => (
            <label key={p} className={`rounded-md border p-3 text-[14px] cursor-pointer ${provider === p ? 'border-cobalt bg-cobalt-soft' : 'border-line'}`}>
              <input type="radio" name="provider" value={p} checked={provider === p} onChange={() => setProvider(p)} className="sr-only" />
              <span className="font-medium block">{MODE[p]}</span>
              <span className="text-ink-2 text-[13px]">{p === 'basic' ? 'Busca en el catálogo y la información. Sin coste de IA.' : p === 'anthropic' ? 'Conversación natural con Claude.' : 'Conversación natural con ChatGPT.'}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {provider !== 'basic' && (
        <>
          <div>
            <label className="label" htmlFor="a-secret">Secreto con la clave de IA</label>
            <input id="a-secret" name="secret_name" className="input" required defaultValue={agent?.secret_name ?? (provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY')} />
          </div>
          <div>
            <label className="label" htmlFor="a-model">Modelo <span className="text-ink-3 font-normal">(vacío: el recomendado)</span></label>
            <input id="a-model" name="model" className="input" defaultValue={agent?.model ?? ''} placeholder={provider === 'anthropic' ? 'claude-haiku-5-5' : 'gpt-4o-mini'} />
          </div>
          <div>
            <label className="label" htmlFor="a-cap">Gasto máximo de IA al mes (€)</label>
            <input id="a-cap" name="monthly_cap_eur" type="number" min="0" step="1" className="input" defaultValue={agent?.monthly_cap_eur ?? 30} />
            <p className="mt-1 text-[12.5px] text-ink-3">Al llegar al límite sigue en modo básico hasta el mes siguiente.</p>
          </div>
        </>
      )}
      {provider === 'basic' && <input type="hidden" name="monthly_cap_eur" value={agent?.monthly_cap_eur ?? 30} />}
      <div>
        <label className="label" htmlFor="a-ret">Guardar conversaciones durante</label>
        <select id="a-ret" name="retention_days" className="input" defaultValue={String(agent?.retention_days ?? 30)}>
          {[7, 30, 90, 180].map((n) => <option key={n} value={n}>{n} días</option>)}
        </select>
      </div>
      <div>
        <label className="label" htmlFor="a-hand">Mensaje al pasar con una persona</label>
        <input id="a-hand" name="handoff_text" className="input" defaultValue={agent?.handoff_text} placeholder="Aviso a la tienda: te contestan aquí en horario de apertura." />
      </div>
      <div className="flex items-end gap-4">
        <div>
          <label className="label" htmlFor="a-color">Color</label>
          <input id="a-color" name="color" type="color" className="h-9 w-14 rounded-md border border-line bg-surface" defaultValue={agent?.color ?? '#2c47e8'} />
        </div>
        <label className="flex items-center gap-2 text-[14px] h-9">
          <input type="checkbox" name="enabled" defaultChecked={agent?.enabled ?? true} className="size-4" /> Activo
        </label>
      </div>
      {error && <div className="md:col-span-2"><Notice>{error}</Notice></div>}
      <div className="md:col-span-2 flex justify-end gap-2">
        {onCancel && <button type="button" className="btn btn-ghost" onClick={onCancel}>Cancelar</button>}
        <button className="btn btn-primary">{agent ? (saved ? 'Guardado' : 'Guardar cambios') : 'Crear y probar'}</button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- detalle
interface Detail {
  agent: AgentFull;
  stats: { conversations: number; solved_alone: number; handoffs: number; messages: number; products_shown: number; ai_cost: number; approvals: number };
  conversations: { id: string; status: 'open' | 'resolved' | 'handoff'; messages: number; page: string | null; started_at: string; last_at: string; first_question: string | null }[];
  products: { sku: string; name: string; price: number | null; sizes: string[]; available: boolean }[];
  snippet: string;
}
interface Msg {
  id: number;
  role: 'visitor' | 'agent' | 'system' | 'owner';
  content: string;
  at: string;
}

function Bubble({ m }: { m: Pick<Msg, 'role' | 'content'> }) {
  const mine = m.role === 'visitor';
  return (
    <div className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-[14px] whitespace-pre-wrap ${mine ? 'self-end bg-cobalt text-white rounded-br-sm' : m.role === 'system' ? 'self-start bg-ok/10 border border-ok/30 rounded-bl-sm' : m.role === 'owner' ? 'self-start bg-surface border border-cobalt rounded-bl-sm' : 'self-start bg-surface border border-line rounded-bl-sm'}`}>
      {m.role === 'owner' && <span className="block text-[12px] font-medium text-cobalt">Tienda</span>}
      {m.content}
    </div>
  );
}

function AgentDetail({ id, conversation }: { id: string; conversation?: string }) {
  const role = useAuth((s) => s.session!.role);
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [copied, setCopied] = useState(false);
  const load = () => api<Detail>('GET', `/v1/shop-agents/${id}`).then(setD).catch((e) => setError(e.message));
  useEffect(() => {
    load();
    return onLive((e) => {
      if (e.type === 'agent.message' && e.agentId === id) load();
    });
  }, [id]);
  if (!d) return <div className="p-10">{error ? <Notice>{error}</Notice> : <span className="text-ink-3">Cargando…</span>}</div>;
  const a = d.agent;
  const s = d.stats;
  const alone = s.conversations ? Math.round((s.solved_alone / s.conversations) * 100) : null;

  return (
    <div className="pb-20">
      <div className="px-5 md:px-10 pt-6 md:pt-8">
        <a href="#/agente" className="inline-flex items-center gap-1.5 text-[14px] text-ink-2 hover:text-ink"><ArrowLeft className="size-4" /> Todos los agentes</a>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <span className="size-11 rounded-full grid place-items-center text-white" style={{ background: a.color }}><MessageCircle className="size-5" /></span>
          <div>
            <h1 className="text-[26px] font-semibold tracking-tight">{a.name} · {a.client}</h1>
            <p className="text-ink-2 text-[14px]">{MODE[a.provider]}{a.enabled ? '' : ' · desactivado'}</p>
          </div>
        </div>
        {error && <div className="mt-4"><Notice>{error}</Notice></div>}
        <dl className="mt-6 grid grid-cols-2 md:grid-cols-5 gap-px overflow-hidden rounded-lg border border-line bg-line [&>*:last-child]:col-span-2 md:[&>*:last-child]:col-span-1">
          {[
            ['Conversaciones este mes', String(s.conversations)],
            ['Resueltas sin persona', alone === null ? '—' : `${alone} %`],
            ['Pasadas a persona', String(s.handoffs)],
            ['Peticiones al dueño', String(s.approvals)],
            ['Coste de IA', money(s.ai_cost)],
          ].map(([k, v]) => (
            <div key={k} className="bg-surface px-4 py-3">
              <dt className="text-[12.5px] text-ink-3">{k}</dt>
              <dd className="text-[22px] font-semibold">{v}</dd>
            </div>
          ))}
        </dl>
      </div>

      <div className="px-5 md:px-10 mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 grid gap-8 content-start">
          <Conversations agentId={id} list={d.conversations} open={conversation} canReply={roleAtLeast(role, 'operator')} reload={load} />
          <section>
            <h2 className="text-[19px] font-semibold">Catálogo</h2>
            <div className="mt-3 panel p-4 md:p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className={`text-[14px] ${a.catalog_error ? 'text-err' : 'text-ink-2'}`}>
                  {a.catalog_error ?? (a.catalog_synced_at ? `${a.catalog_count} productos · leído ${ago(a.catalog_synced_at)}` : a.catalog_url ? 'Sin leer todavía' : 'Indica la dirección del catálogo en la configuración')}
                </p>
                {a.catalog_url && roleAtLeast(role, 'editor') && (
                  <button className="btn btn-line h-8 text-[13px]" disabled={syncing} onClick={() => { setSyncing(true); api('POST', `/v1/shop-agents/${id}/sync`).then(load).catch((e) => setError(e.message)).finally(() => setSyncing(false)); }}>
                    <RefreshCw className={`size-3.5 ${syncing ? 'animate-spin motion-reduce:animate-none' : ''}`} /> Volver a leer
                  </button>
                )}
              </div>
              {d.products.length > 0 && (
                <ul className="mt-3 grid gap-1.5 text-[14px] md:grid-cols-2">
                  {d.products.map((p) => (
                    <li key={p.sku} className="flex justify-between gap-3 border-b border-line py-1.5">
                      <span className="truncate">{p.name}{!p.available && <span className="text-ink-3"> · agotado</span>}</span>
                      <span className="text-ink-2 shrink-0">{p.price !== null ? money(p.price) : ''}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
          {roleAtLeast(role, 'admin') && (
            <section>
              <details className="panel">
                <summary className="cursor-pointer px-4 md:px-5 py-3.5 font-medium">Configuración</summary>
                <div className="p-2 md:p-3"><AgentForm agent={a} onDone={() => load()} /></div>
                <div className="px-4 md:px-5 pb-4">
                  <button className="btn btn-ghost text-err" onClick={() => confirm(`¿Borrar el agente ${a.name}? Se borran sus conversaciones.`) && api('DELETE', `/v1/shop-agents/${id}`).then(() => go('agente'))}>
                    <Trash2 className="size-4" /> Borrar agente
                  </button>
                </div>
              </details>
            </section>
          )}
        </div>

        <aside className="grid gap-8 content-start">
          <Preview agent={a} />
          {roleAtLeast(role, 'admin') && <Bandeja agentId={a.id} hint={a.inbox_token_hint} notifyUrl={a.notify_url} reload={load} />}
          <section>
            <h2 className="text-[19px] font-semibold">Instalar en la web</h2>
            <p className="text-[14px] text-ink-2">Pega esta línea antes de <span className="code">&lt;/body&gt;</span>. Solo funciona en las webs autorizadas{a.allowed_origins.length ? `: ${a.allowed_origins.join(', ')}` : ' (ninguna todavía: añádelas en la configuración)'}.</p>
            <pre className="code mt-3 panel p-3 whitespace-pre-wrap break-all">{d.snippet}</pre>
            <button className="btn btn-line h-8 text-[13px] mt-2" onClick={() => { void navigator.clipboard?.writeText(d.snippet); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? 'Copiado' : 'Copiar'}
            </button>
          </section>
        </aside>
      </div>
    </div>
  );
}

const CONV_STATUS = { open: 'Atendida por el agente', resolved: 'Cerrada', handoff: 'Espera a una persona' };

function Conversations({ agentId, list, open, canReply, reload }: { agentId: string; list: Detail['conversations']; open?: string; canReply: boolean; reload: () => void }) {
  const [msgs, setMsgs] = useState<Msg[] | null>(null);
  const [text, setText] = useState('');
  const current = list.find((c) => c.id === open);
  const load = () => open && api<{ messages: Msg[] }>('GET', `/v1/shop-agents/${agentId}/conversations/${open}`).then((r) => setMsgs(r.messages)).catch(() => {});
  useEffect(() => {
    setMsgs(null);
    load();
    return onLive((e) => {
      if (e.type === 'agent.message' && e.conversationId === open) load();
    });
  }, [open]);
  async function reply(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    await api('POST', `/v1/shop-agents/${agentId}/conversations/${open}/reply`, { text });
    setText('');
    load();
    reload();
  }
  return (
    <section>
      <h2 className="text-[19px] font-semibold">Conversaciones</h2>
      <p className="text-[14px] text-ink-2">Las que esperan a una persona salen primero. Se borran solas pasado el plazo de conservación.</p>
      <div className="mt-3 panel overflow-hidden md:grid md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <ul className={`divide-y divide-line md:border-r md:border-line max-h-[520px] overflow-y-auto ${open ? 'hidden md:block' : ''}`}>
          {list.length === 0 && <li className="p-5 text-ink-3 text-[14px]">Aún no ha hablado con nadie. Pruébalo en «Probar el agente».</li>}
          {list.map((c) => (
            <li key={c.id}>
              <a href={`#/agente/${agentId}/${c.id}`} aria-current={c.id === open ? 'true' : undefined} className={`block px-4 py-3 ${c.id === open ? 'bg-cobalt-soft' : 'hover:bg-sunken'}`}>
                <span className="flex items-center justify-between gap-2 text-[12.5px]">
                  <span className={c.status === 'handoff' ? 'text-err font-medium' : 'text-ink-3'}>{CONV_STATUS[c.status]}</span>
                  <span className="text-ink-3">{ago(c.last_at)}</span>
                </span>
                <span className="block mt-0.5 text-[14px] truncate">{c.first_question ?? 'Sin preguntas'}</span>
              </a>
            </li>
          ))}
        </ul>
        <div className={`${open ? '' : 'hidden md:grid'} min-h-[320px] grid grid-rows-[auto_1fr_auto]`}>
          {current ? (
            <>
              <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5">
                <a href={`#/agente/${agentId}`} className="md:hidden btn btn-ghost px-2 h-8"><ArrowLeft className="size-4" /></a>
                <span className="text-[13px] text-ink-2 truncate">{CONV_STATUS[current.status]} · {current.page ?? 'web'}</span>
                {canReply && current.status !== 'resolved' && (
                  <button className="btn btn-ghost h-8 text-[13px]" onClick={() => api('POST', `/v1/shop-agents/${agentId}/conversations/${current.id}/resolve`).then(reload)}>Cerrar</button>
                )}
              </div>
              <div className="flex flex-col gap-2 overflow-y-auto bg-sunken p-4 max-h-[420px]">
                {msgs?.map((m) => <Bubble key={m.id} m={m} />)}
              </div>
              {canReply && (
                <form onSubmit={reply} className="flex gap-2 border-t border-line p-3">
                  <label htmlFor="own-reply" className="sr-only">Responder como la tienda</label>
                  <input id="own-reply" className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder="Responder como la tienda…" />
                  <button className="btn btn-primary" aria-label="Enviar"><Send className="size-4" /></button>
                </form>
              )}
            </>
          ) : (
            <div className="row-span-3 grid place-items-center p-6 text-center text-ink-3 text-[14px]">
              <span><UserRound className="size-6 mx-auto mb-2" />Elige una conversación para leerla o contestar.</span>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

/** Chat de prueba dentro del panel: el mismo agente, sin instalarlo en ninguna web. */
function Preview({ agent }: { agent: AgentFull }) {
  const [log, setLog] = useState<{ role: Msg['role']; content: string; products?: { name: string; price: number | null }[] }[]>([{ role: 'agent', content: agent.greeting }]);
  const [conv, setConv] = useState<{ conversationId: string; token: string } | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [log]);
  async function send(e: FormEvent) {
    e.preventDefault();
    const m = text.trim();
    if (!m || busy) return;
    setText('');
    setLog((l) => [...l, { role: 'visitor', content: m }]);
    setBusy(true);
    try {
      const r = await api<{ conversationId: string; token: string | null; reply: string; products: { name: string; price: number | null }[] }>('POST', `/v1/shop-agents/${agent.id}/preview`, { message: m, conversationId: conv?.conversationId, token: conv?.token });
      if (r.token) setConv({ conversationId: r.conversationId, token: r.token });
      setLog((l) => [...l, { role: 'agent', content: r.reply, products: r.products }]);
    } catch (err) {
      setLog((l) => [...l, { role: 'system', content: (err as Error).message }]);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <h2 className="text-[19px] font-semibold">Probar el agente</h2>
      <div className="mt-3 panel overflow-hidden">
        <div className="px-4 py-3 text-white" style={{ background: agent.color }}>
          <div className="font-semibold">{agent.name}</div>
          <div className="text-[12.5px] opacity-90">Asistente virtual{agent.provider === 'basic' ? '' : ' con IA'} de {agent.client}</div>
        </div>
        <div ref={box} className="flex flex-col gap-2 bg-sunken p-3 h-[340px] overflow-y-auto" aria-live="polite">
          {log.map((m, i) => (
            <div key={i} className="contents">
              <Bubble m={m} />
              {m.products && m.products.length > 0 && (
                <div className="flex gap-2 overflow-x-auto">
                  {m.products.map((p) => (
                    <span key={p.name} className="shrink-0 rounded-xl border border-line bg-surface px-3 py-2 text-[13px]">
                      <b className="block font-medium">{p.name}</b>
                      {p.price !== null && money(p.price)}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
          {busy && <span className="text-[13px] text-ink-3">Escribiendo…</span>}
        </div>
        <form onSubmit={send} className="flex gap-2 border-t border-line p-3">
          <label htmlFor="pv-msg" className="sr-only">Escribe como si fueras un cliente</label>
          <input id="pv-msg" className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder="¿Tenéis vestidos en talla 6?" />
          <button className="btn btn-primary" disabled={busy} aria-label="Enviar"><Send className="size-4" /></button>
        </form>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {['¿Tenéis vestidos en talla 6?', '¿Cuánto tarda el envío?', '¿Me hacéis un descuento?', 'Quiero hablar con una persona'].map((q) => (
          <button key={q} type="button" className="rounded-full bg-sunken px-2.5 h-7 text-[12.5px] text-ink-2 hover:text-ink" onClick={() => setText(q)}>{q}</button>
        ))}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- bandeja en la web de la tienda
/** Clave para que la web de la propia tienda lea y conteste las conversaciones de ESTE agente (y nada más). */
function Bandeja({ agentId, hint, notifyUrl, reload }: { agentId: string; hint: string | null; notifyUrl: string | null; reload: () => void }) {
  const [token, setToken] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  async function crear() {
    if (hint && !confirm('La clave actual dejará de funcionar. ¿Crear otra?')) return;
    try {
      const r = await api<{ token: string }>('POST', `/v1/shop-agents/${agentId}/inbox-token`);
      setToken(r.token);
      reload();
    } catch (e) { setError((e as Error).message); }
  }
  async function revocar() {
    if (!confirm('La web de la tienda dejará de ver las conversaciones. ¿Revocar la clave?')) return;
    await api('DELETE', `/v1/shop-agents/${agentId}/inbox-token`).catch((e) => setError(e.message));
    setToken('');
    reload();
  }
  return (
    <section>
      <h2 className="text-[19px] font-semibold">Bandeja en la web de la tienda</h2>
      <p className="text-[14px] text-ink-2">Para que la tienda conteste sus mensajes desde su propio panel, sin entrar en Connect IA. La clave solo da acceso a las conversaciones de este agente.</p>
      {error && <div className="mt-2"><Notice>{error}</Notice></div>}
      {token ? (
        <div className="mt-3 panel p-3">
          <p className="text-[13px] text-ink-2">Cópiala ahora: no se vuelve a mostrar.</p>
          <pre className="code mt-2 whitespace-pre-wrap break-all">{token}</pre>
          <button className="btn btn-line h-8 text-[13px] mt-2" onClick={() => { void navigator.clipboard?.writeText(token); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>
            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? 'Copiada' : 'Copiar'}
          </button>
        </div>
      ) : (
        <p className="mt-3 text-[14px]">{hint ? <>Clave activa: <span className="code">inb_…{hint}</span></> : 'Sin clave todavía.'}</p>
      )}
      <p className="mt-2 text-[13px] text-ink-3">{notifyUrl ? `Avisos a: ${notifyUrl}` : 'Sin dirección de aviso: ponla en la configuración para que la tienda reciba un email cuando alguien pida hablar con una persona.'}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button className="btn btn-line h-8 text-[13px]" onClick={crear}><Plus className="size-3.5" /> {hint ? 'Crear otra clave' : 'Crear clave de bandeja'}</button>
        {hint && <button className="btn btn-ghost h-8 text-[13px] text-err" onClick={revocar}><Trash2 className="size-3.5" /> Revocar</button>}
      </div>
    </section>
  );
}
