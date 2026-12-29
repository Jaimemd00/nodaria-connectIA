import { Check, Copy, KeyRound, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { roleAtLeast } from '@nodaria/connect-shared';
import { Empty, Notice, PageHeader } from '../components/ui';
import { api, useAuth } from '../lib/api';
import type { ClientRow } from './Clients';

type Status = 'pending' | 'trial' | 'active' | 'past_due' | 'paused' | 'canceled';
interface PlanRow {
  id: string;
  client: string;
  name: string;
  amount: number;
  currency: string;
  starts_on: string | null;
  return_url: string;
  token_hint: string | null;
  status: Status;
  next_charge_at: string | null;
  ends_at: string | null;
  payment_method: string | null;
  dispute_open: boolean;
  payments: { amount: number; currency: string; status: 'pending' | 'paid' | 'failed' | 'void'; at: string }[];
}
interface Settings {
  key: boolean;
  webhook: boolean;
  live: boolean | null;
  webhook_url: string;
}

const STATUS: Record<Status, { label: string; cls: string }> = {
  pending: { label: 'Sin activar', cls: 'bg-sunken text-ink-2' },
  trial: { label: 'Meses gratis', cls: 'bg-cobalt-soft text-cobalt' },
  active: { label: 'Al día', cls: 'bg-ok/15 text-ok' },
  past_due: { label: 'Pago pendiente', cls: 'bg-err/15 text-err' },
  paused: { label: 'En pausa', cls: 'bg-sunken text-ink-2' },
  canceled: { label: 'Cancelado', cls: 'bg-sunken text-ink-2' },
};
const PAY: Record<string, { label: string; cls: string }> = {
  paid: { label: 'Pagado', cls: 'text-ok' },
  failed: { label: 'Fallido', cls: 'text-err' },
  pending: { label: 'En curso', cls: 'text-ink-2' },
  void: { label: 'Anulado', cls: 'text-ink-3' },
};
const eur = (n: number, currency = 'EUR') => n.toLocaleString('es-ES', { style: 'currency', currency });
const day = (iso: string) => new Date(iso).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
const live = (s: Status) => s === 'trial' || s === 'active' || s === 'past_due' || s === 'paused';

/** Qué pasa después: próximo cobro, primer cobro o fin. */
function when(p: PlanRow): string {
  if (p.ends_at) return `${p.status === 'canceled' ? 'Terminó' : 'Termina'} el ${day(p.ends_at)}`;
  if (p.next_charge_at) return `${p.status === 'trial' ? 'Primer' : 'Próximo'} cobro el ${day(p.next_charge_at)}`;
  if (p.status === 'pending') return p.starts_on && new Date(p.starts_on) > new Date() ? `Primer cobro el ${day(p.starts_on)}, cuando lo active` : 'Se cobra al activarlo';
  return '';
}

function CopyLine({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="flex gap-2">
      <code className="code flex-1 min-w-0 break-all rounded-md bg-sunken px-3 py-2">{value}</code>
      <button className="btn btn-line shrink-0" aria-label={label} onClick={() => { void navigator.clipboard?.writeText(value); setDone(true); setTimeout(() => setDone(false), 2000); }}>
        {done ? <Check className="size-4" /> : <Copy className="size-4" />}
      </button>
    </div>
  );
}

/** Pasos para conectar Stripe; desaparece cuando ya cobra de verdad y todo está puesto. */
function Setup({ s, test }: { s: Settings; test: () => void }) {
  const step = (ok: boolean, n: number) => (
    <span className={`mt-0.5 grid size-6 shrink-0 place-items-center rounded-full text-[13px] font-medium ${ok ? 'bg-ok/15 text-ok' : 'bg-sunken text-ink-2'}`}>{ok ? <Check className="size-3.5" /> : n}</span>
  );
  return (
    <section className="panel p-5 space-y-4">
      <h2 className="font-semibold">Conectar Stripe</h2>
      <ol className="space-y-4 text-[14px]">
        <li className="flex gap-3">
          {step(s.key, 1)}
          <div>
            Guarda la clave secreta de la cuenta de Stripe de tu empresa en <a className="text-cobalt hover:underline" href="#/secretos">Secretos</a> con el nombre <code className="code">STRIPE_SECRET_KEY</code>. Empieza con la de pruebas (<code className="code">sk_test_</code>).
          </div>
        </li>
        <li className="flex gap-3">
          {step(s.webhook, 2)}
          <div className="min-w-0 flex-1 space-y-2">
            <p>
              En Stripe → Webhooks, crea un destino de tipo «Snapshot» con esta dirección y guarda su clave (<code className="code">whsec_</code>) en Secretos como <code className="code">STRIPE_WEBHOOK_SECRET</code>.
            </p>
            <CopyLine value={s.webhook_url} label="Copiar dirección del webhook" />
            <p className="text-ink-3 text-[13px] break-words">
              Eventos: checkout.session.completed, customer.subscription.created, customer.subscription.updated, customer.subscription.deleted, invoice.paid, invoice.payment_failed, invoice.voided, charge.dispute.created
            </p>
          </div>
        </li>
      </ol>
      {s.key && <button className="btn btn-line" onClick={test}>Probar conexión</button>}
    </section>
  );
}

export default function Billing() {
  const admin = roleAtLeast(useAuth((s) => s.session!.role), 'admin');
  const [data, setData] = useState<{ settings: Settings; plans: PlanRow[] } | null>(null);
  const [clients, setClients] = useState<ClientRow[]>([]);
  const [editing, setEditing] = useState<PlanRow | 'new' | null>(null);
  const [picked, setPicked] = useState('');
  const [fresh, setFresh] = useState<{ client: string; token: string } | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => api<{ settings: Settings; plans: PlanRow[] }>('GET', '/v1/billing').then(setData);
  /** Hace algo, enseña el resultado y recarga. */
  async function run(fn: () => Promise<unknown>, ok?: string) {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      if (ok) setMsg({ tone: 'ok', text: ok });
      await load();
    } catch (e) {
      setMsg({ tone: 'error', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!admin) return;
    void run(async () => setClients((await api<{ clients: ClientRow[] }>('GET', '/v1/clients')).clients));
  }, []);

  if (!admin) return <PageHeader title="Cobros" description="Solo los administradores pueden ver los cobros." />;

  const free = clients.filter((c) => !data?.plans.some((p) => p.client === c.name));
  const current = editing !== 'new' ? editing : null;
  const locked = current ? live(current.status) : false;
  const monthly = (data?.plans ?? []).filter((p) => p.status === 'active').reduce((a, p) => a + p.amount, 0);

  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    void run(async () => {
      if (current) await api('PATCH', `/v1/billing/plans/${current.id}`, f);
      else await api('POST', '/v1/billing/plans', f);
      setEditing(null);
    }, 'Plan guardado');
  }
  const newToken = (p: PlanRow) => {
    if (p.token_hint && !confirm(`${p.client} ya tiene una clave. Si creas otra, la anterior deja de funcionar. ¿Seguir?`)) return;
    void run(async () => setFresh({ client: p.client, token: (await api<{ token: string }>('POST', `/v1/billing/plans/${p.id}/token`)).token }));
  };

  return (
    <div className="pb-10">
      <PageHeader
        title="Cobros"
        description={monthly ? `${eur(monthly)} al mes en mantenimientos activos.` : 'El mantenimiento de cada tienda, cobrado solo cada mes en la cuenta de tu empresa.'}
        actions={<button className="btn btn-primary" disabled={!free.length} onClick={() => { setPicked(''); setEditing('new'); }}><Plus className="size-4" /> Nuevo plan</button>}
      />
      <div className="px-5 md:px-10 space-y-4">
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
        {data?.settings.live === false && <Notice tone="info">Modo de pruebas: no se mueve dinero real. Para cobrar de verdad, cambia las dos claves por las reales en Secretos; cada tienda tendrá que activar su mantenimiento de nuevo.</Notice>}
        {data && (!data.settings.key || !data.settings.webhook || !data.settings.live) && (
          <Setup s={data.settings} test={() => void run(() => api('POST', '/v1/billing/test'), 'Stripe responde correctamente')} />
        )}

        {fresh && (
          <div className="panel p-4 border-cobalt space-y-2">
            <p className="font-medium">Clave de {fresh.client}</p>
            <p className="text-[14px] text-ink-2">Ponla en el servidor de la tienda como <code className="code">CONNECT_MNT_TOKEN</code>, nunca en el código que ve el navegador. Cópiala ahora: no se volverá a mostrar.</p>
            <CopyLine value={fresh.token} label="Copiar clave" />
            <div className="text-right"><button className="btn btn-ghost" onClick={() => setFresh(null)}>Hecho</button></div>
          </div>
        )}

        {editing && (
          <form onSubmit={save} className="panel p-4 grid gap-3 sm:grid-cols-2" key={current?.id ?? `new-${picked}`}>
            <div className="sm:col-span-2 font-medium">{current ? `Plan de ${current.client}` : 'Nuevo plan'}</div>
            {!current && (
              <div className="sm:col-span-2">
                <label className="label" htmlFor="b-client">Cliente</label>
                <select className="input" id="b-client" name="client_id" required value={picked} onChange={(e) => setPicked(e.target.value)}>
                  <option value="" disabled>Elige un cliente</option>
                  {free.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
            )}
            <div>
              <label className="label" htmlFor="b-name">Nombre del plan</label>
              <input className="input" id="b-name" name="name" required minLength={2} maxLength={80} defaultValue={current?.name ?? 'Mantenimiento web'} />
            </div>
            <div>
              <label className="label" htmlFor="b-amount">Importe al mes, IVA incluido (€)</label>
              <input className="input" id="b-amount" name="amount" type="number" min={1} step="0.01" required readOnly={locked} defaultValue={current?.amount ?? clients.find((c) => c.id === picked)?.monthly_fee ?? ''} />
              <p className="mt-1 text-[12px] text-ink-3">Es exactamente lo que se cobrará.</p>
            </div>
            <div>
              <label className="label" htmlFor="b-start">Primer cobro</label>
              <input className="input" id="b-start" name="starts_on" type="date" readOnly={locked} defaultValue={current?.starts_on ?? ''} />
              <p className="mt-1 text-[12px] text-ink-3">Tras los meses gratis. Vacío: al activarlo.</p>
            </div>
            <div>
              <label className="label" htmlFor="b-url">Página del panel de la tienda</label>
              <input className="input" id="b-url" name="return_url" type="url" required placeholder="https://mitienda.com/panel/mantenimiento" defaultValue={current?.return_url ?? ''} />
              <p className="mt-1 text-[12px] text-ink-3">Ahí vuelve la clienta después de pagar.</p>
            </div>
            {locked && <p className="sm:col-span-2 text-[13px] text-ink-3">Ya está activo: el importe y la fecha se cambian en Stripe y aquí se actualizan solos.</p>}
            <div className="sm:col-span-2 flex justify-end gap-2">
              <button type="button" className="btn btn-ghost" onClick={() => setEditing(null)}>Cancelar</button>
              <button className="btn btn-primary" disabled={busy}>Guardar</button>
            </div>
          </form>
        )}

        {!data ? (
          <div className="panel"><Empty title="Cargando…" /></div>
        ) : data.plans.length === 0 ? (
          <div className="panel"><Empty title="Aún no hay planes">Crea el plan de un cliente, genera su clave y ponla en su tienda.</Empty></div>
        ) : (
          <ul className="grid gap-3 lg:grid-cols-2">
            {data.plans.map((p) => (
              <li key={p.id} className="panel p-4 flex flex-col gap-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-[16px] truncate">{p.client}</div>
                    <div className="text-[13px] text-ink-3 truncate">{p.name}</div>
                  </div>
                  <span className={`rounded px-2 py-0.5 text-[12px] font-medium whitespace-nowrap ${STATUS[p.status].cls}`}>{STATUS[p.status].label}</span>
                </div>
                <div>
                  <span className="text-[22px] font-semibold tabular-nums">{eur(p.amount, p.currency)}</span> <span className="text-ink-3">al mes</span>
                  <div className="text-[14px] text-ink-2">
                    {[when(p), p.payment_method].filter(Boolean).join(' · ')}
                  </div>
                </div>
                {p.dispute_open && (
                  <div role="alert" className="rounded-md bg-err/10 px-3 py-2 text-[14px] text-err flex flex-wrap items-center justify-between gap-2">
                    Un recibo ha sido devuelto. Revísalo en Stripe.
                    <button className="underline" onClick={() => void run(() => api('POST', `/v1/billing/plans/${p.id}/dispute-reviewed`))}>Ya está revisado</button>
                  </div>
                )}
                {p.payments.length > 0 && (
                  <ul className="divide-y divide-line border-y border-line text-[14px]">
                    {p.payments.map((x) => (
                      <li key={x.at} className="flex justify-between gap-3 py-1.5">
                        <span className="text-ink-2">{day(x.at)}</span>
                        <span className="tabular-nums">{eur(x.amount, x.currency)}</span>
                        <span className={PAY[x.status].cls}>{PAY[x.status].label}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
                  <span className={`text-[13px] ${p.token_hint ? 'text-ok' : 'text-ink-3'}`}>{p.token_hint ? `Clave creada (…${p.token_hint})` : 'Sin clave de tienda'}</span>
                  <div className="flex gap-1">
                    <button className="btn btn-ghost px-2" disabled={busy} aria-label={`Actualizar ${p.client} desde Stripe`} onClick={() => void run(() => api('POST', `/v1/billing/plans/${p.id}/refresh`), 'Actualizado desde Stripe')}><RefreshCw className="size-4" /></button>
                    <button className="btn btn-ghost px-2" aria-label={`Editar ${p.client}`} onClick={() => setEditing(p)}><Pencil className="size-4" /></button>
                    {!live(p.status) && (
                      <button className="btn btn-ghost px-2 hover:text-err" aria-label={`Borrar el plan de ${p.client}`} onClick={() => confirm(`¿Borrar el plan de ${p.client} y su historial de cobros?`) && void run(() => api('DELETE', `/v1/billing/plans/${p.id}`))}><Trash2 className="size-4" /></button>
                    )}
                    <button className="btn btn-line" disabled={busy} onClick={() => newToken(p)}><KeyRound className="size-4" /> {p.token_hint ? 'Otra clave' : 'Crear clave'}</button>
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
