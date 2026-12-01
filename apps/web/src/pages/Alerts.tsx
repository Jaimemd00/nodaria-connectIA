import { BellRing, Check, CheckCheck, Plus, Send, Trash2, Wand2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { RULE_KINDS, RULE_LABEL, roleAtLeast, type RuleKind } from '@nodaria/connect-shared';
import { Empty, Notice, PageHeader } from '../components/ui';
import { api, useAuth } from '../lib/api';
import { ago } from '../lib/format';
import { onLive } from '../lib/live';
import { hashQuery } from '../lib/router';
import { PushToggle } from './Profile';

interface Incident {
  id: string;
  kind: string;
  title: string;
  detail: string | null;
  client: string | null;
  link: string | null;
  severity: 'info' | 'warning' | 'critical';
  status: 'open' | 'acknowledged' | 'resolved';
  occurrences: number;
  opened_at: string;
  last_seen_at: string;
  acknowledged_by: string | null;
  resolved_at: string | null;
  diagnosis: { summary: string; facts: string[]; suggestion: string | null; approvalId: string | null; by: 'reglas' | 'ia' } | null;
}
interface Rule {
  id: string;
  name: string;
  kind: RuleKind;
  scope: Record<string, unknown>;
  severity: string;
  channels: string[];
  enabled: boolean;
}
interface Channel {
  id: string;
  kind: 'push' | 'telegram' | 'webhook';
  name: string;
  config: { chat_id?: string; url?: string };
  secret_name: string | null;
  enabled: boolean;
  last_error: string | null;
  last_sent_at: string | null;
}

const SEV: Record<string, { label: string; cls: string }> = {
  critical: { label: 'Crítico', cls: 'bg-err/15 text-err' },
  warning: { label: 'Aviso', cls: 'bg-wait/20 text-ink' },
  info: { label: 'Info', cls: 'bg-sunken text-ink-2' },
};
const STATUS_LABEL = { open: 'Abierta', acknowledged: 'Vista', resolved: 'Resuelta' };
const CHANNEL_LABEL = { push: 'Notificación en el móvil', telegram: 'Telegram', webhook: 'Webhook (n8n, Slack, email…)' };
const TABS = [
  { key: 'incidencias', label: 'Incidencias' },
  { key: 'reglas', label: 'Reglas' },
  { key: 'canales', label: 'Canales' },
] as const;

export default function Alerts() {
  const [tab, setTab] = useState<string>(hashQuery().get('tab') ?? 'incidencias');
  const choose = (t: string) => {
    setTab(t);
    history.replaceState(null, '', `#/avisos?tab=${t}`);
  };
  return (
    <div className="pb-10">
      <PageHeader
        title="Avisos"
        description="Connect IA vigila los n8n, las webs y las señales de tus clientes y te avisa cuando algo falla. Se resuelven solos cuando vuelve a funcionar."
      />
      <div className="px-5 md:px-10">
        <div role="tablist" className="flex gap-1 border-b border-line mb-5">
          {TABS.map((t) => (
            <button
              key={t.key}
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => choose(t.key)}
              className={`px-3 h-10 -mb-px border-b-2 text-[14px] ${tab === t.key ? 'border-cobalt text-ink font-medium' : 'border-transparent text-ink-2 hover:text-ink'}`}
            >
              {t.label}
            </button>
          ))}
        </div>
        {tab === 'incidencias' && <Incidents />}
        {tab === 'reglas' && <Rules />}
        {tab === 'canales' && <Channels />}
      </div>
    </div>
  );
}

function Incidents() {
  const role = useAuth((s) => s.session!.role);
  const [all, setAll] = useState(false);
  const [list, setList] = useState<Incident[] | null>(null);
  const [err, setErr] = useState('');
  const load = () =>
    api<{ incidents: Incident[] }>('GET', `/v1/incidents?status=${all ? 'all' : 'open'}`)
      .then((r) => setList(r.incidents))
      .catch((e) => setErr(e.message));
  useEffect(() => {
    load();
    return onLive((e) => e.type === 'incident.updated' && load());
  }, [all]);

  const act = async (id: string, what: 'ack' | 'resolve') => {
    await api('POST', `/v1/incidents/${id}/${what}`).catch((e) => setErr(e.message));
    load();
  };
  const canAct = roleAtLeast(role, 'operator');

  return (
    <div className="space-y-3">
      {err && <Notice>{err}</Notice>}
      <div className="flex items-center justify-between">
        <label className="flex items-center gap-2 text-[14px] text-ink-2">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} className="size-4" /> Mostrar también las resueltas
        </label>
      </div>
      {list === null ? (
        <div className="panel"><Empty title="Cargando…" /></div>
      ) : list.length === 0 ? (
        <div className="panel">
          <Empty title={all ? 'Todavía no ha habido incidencias' : 'Todo en orden'}>
            {all ? null : 'No hay nada abierto. Si algo falla, aparecerá aquí y en los canales que configures.'}
          </Empty>
        </div>
      ) : (
        <ul className="space-y-2">
          {list.map((i) => (
            <li key={i.id} className={`panel p-4 ${i.status === 'resolved' ? 'opacity-70' : ''}`}>
              <div className="flex flex-wrap items-start gap-3">
                <span className={`rounded px-2 py-0.5 text-[12px] font-medium ${SEV[i.severity].cls}`}>{SEV[i.severity].label}</span>
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{i.title}</div>
                  <div className="text-[14px] text-ink-2">
                    {[i.client, i.detail].filter(Boolean).join(' · ')}
                  </div>
                  {i.diagnosis && i.status !== 'resolved' && (
                    <details className="mt-2 rounded-md bg-sunken px-3 py-2 text-[14px]">
                      <summary className="cursor-pointer">
                        <span className="font-medium">Agente de guardia:</span> {i.diagnosis.summary}
                      </summary>
                      <ul className="mt-2 grid gap-1 text-ink-2">
                        {i.diagnosis.facts.map((x) => <li key={x}>· {x}</li>)}
                      </ul>
                      {i.diagnosis.suggestion && <p className="mt-2"><span className="font-medium">Qué haría:</span> {i.diagnosis.suggestion}</p>}
                      {i.diagnosis.approvalId && (
                        <a href="#/aprobaciones" className="mt-2 inline-block text-cobalt underline">Lo ha propuesto: apruébalo o deniégalo en Aprobaciones</a>
                      )}
                    </details>
                  )}
                  <div className="mt-1 text-[13px] text-ink-3">
                    {STATUS_LABEL[i.status]} · abierta {ago(i.opened_at)}
                    {i.occurrences > 1 && ` · ${i.occurrences} veces`}
                    {i.acknowledged_by && i.status === 'acknowledged' && ` · vista por ${i.acknowledged_by}`}
                    {i.resolved_at && ` · resuelta ${ago(i.resolved_at)}`}
                  </div>
                </div>
                <div className="flex gap-1.5">
                  {i.link && (
                    <a className="btn btn-line" href={i.link}>
                      Ver
                    </a>
                  )}
                  {canAct && i.status === 'open' && (
                    <button className="btn btn-line" onClick={() => act(i.id, 'ack')} title="Marcar como vista: sigue abierta, pero el equipo sabe que alguien se encarga">
                      <Check className="size-4" /> Vista
                    </button>
                  )}
                  {canAct && i.status !== 'resolved' && (
                    <button className="btn btn-line" onClick={() => act(i.id, 'resolve')}>
                      <CheckCheck className="size-4" /> Resolver
                    </button>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Rules() {
  const role = useAuth((s) => s.session!.role);
  const canEdit = roleAtLeast(role, 'editor');
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [opts, setOpts] = useState<{ clients: string[]; monitors: { id: string; name: string; client: string }[]; sources: { id: string; name: string; client: string }[] }>({ clients: [], monitors: [], sources: [] });
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<RuleKind>('execution_failed');
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const load = async () => {
    const [r, c, inst, mon, src] = await Promise.all([
      api<{ rules: Rule[] }>('GET', '/v1/alerts/rules'),
      api<{ channels: Channel[] }>('GET', '/v1/alerts/channels'),
      api<{ instances: { client: string }[] }>('GET', '/v1/instances'),
      api<{ monitors: { id: string; name: string; client: string }[] }>('GET', '/v1/monitors'),
      api<{ sources: { id: string; name: string; client: string }[] }>('GET', '/v1/signals/sources'),
    ]);
    setRules(r.rules);
    setChannels(c.channels);
    setOpts({
      clients: [...new Set([...inst.instances.map((i) => i.client), ...mon.monitors.map((m) => m.client), ...src.sources.map((s) => s.client)])].sort(),
      monitors: mon.monitors,
      sources: src.sources,
    });
  };
  useEffect(() => {
    load().catch((e) => setMsg({ tone: 'error', text: e.message }));
  }, []);

  async function recommended() {
    const r = await api<{ created: number }>('POST', '/v1/alerts/rules/recommended');
    setMsg({ tone: 'ok', text: r.created ? `${r.created} reglas creadas` : 'Ya tenías las reglas recomendadas' });
    load();
  }

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const f = Object.fromEntries(fd) as Record<string, string>;
    const scope: Record<string, unknown> = {};
    if (f.client) scope.client = f.client;
    if (f.monitor_id) scope.monitor_id = f.monitor_id;
    if (f.source_id) scope.source_id = f.source_id;
    if (f.event) scope.event = f.event;
    if (f.hours) scope.hours = Number(f.hours);
    if (f.days) scope.days = Number(f.days);
    if (f.ms) scope.ms = Math.round(Number(f.ms) * 1000);
    if (f.percent) scope.percent = Number(f.percent);
    if (f.min_severity) scope.min_severity = f.min_severity;
    try {
      await api('POST', '/v1/alerts/rules', { name: f.name, kind, scope, severity: f.severity, channels: fd.getAll('channels') });
      setAdding(false);
      setMsg({ tone: 'ok', text: 'Regla creada' });
      load();
    } catch (err) {
      setMsg({ tone: 'error', text: (err as Error).message });
    }
  }

  const chName = (id: string) => channels.find((c) => c.id === id)?.name ?? 'canal borrado';
  const scopeText = (r: Rule) => {
    const s = r.scope as Record<string, string | number>;
    const parts = [s.client && `de ${s.client}`, s.monitor_id && opts.monitors.find((m) => m.id === s.monitor_id)?.name, s.source_id && opts.sources.find((x) => x.id === s.source_id)?.name, s.event && `«${s.event}»`, s.hours && `${s.hours} h`, s.days && `${s.days} días`, s.ms && `más de ${Number(s.ms) / 1000} s`, s.percent && `al ${s.percent} %`, s.min_severity && (s.min_severity === 'alta' ? 'críticos y altos' : 'solo críticos')].filter(Boolean);
    return parts.length ? parts.join(' · ') : 'todos los clientes';
  };

  return (
    <div className="space-y-4">
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          <button className="btn btn-primary" onClick={() => setAdding(true)}>
            <Plus className="size-4" /> Nueva regla
          </button>
          <button className="btn btn-line" onClick={recommended}>
            <Wand2 className="size-4" /> Crear las recomendadas
          </button>
        </div>
      )}
      {adding && (
        <form onSubmit={save} className="panel p-4 grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="label" htmlFor="r-kind">Cuándo avisar</label>
            <select className="input" id="r-kind" value={kind} onChange={(e) => setKind(e.target.value as RuleKind)}>
              {RULE_KINDS.map((k) => (
                <option key={k} value={k}>{RULE_LABEL[k]}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="r-name">Nombre</label>
            <input className="input" id="r-name" name="name" required defaultValue={RULE_LABEL[kind]} key={kind} />
          </div>
          <div>
            <label className="label" htmlFor="r-sev">Gravedad</label>
            <select className="input" id="r-sev" name="severity" defaultValue={kind === 'execution_failed' || kind === 'cert_expiring' ? 'warning' : 'critical'} key={kind}>
              <option value="critical">Crítico</option>
              <option value="warning">Aviso</option>
              <option value="info">Info</option>
            </select>
          </div>
          {kind !== 'signal_missing' && (
            <div>
              <label className="label" htmlFor="r-client">Cliente</label>
              <select className="input" id="r-client" name="client">
                <option value="">Todos</option>
                {opts.clients.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </div>
          )}
          {kind === 'monitor_slow' && (
            <div>
              <label className="label" htmlFor="r-ms">Avisar si tarda más de (segundos)</label>
              <input className="input" id="r-ms" name="ms" type="number" min={0.5} max={60} step="0.5" defaultValue={3} />
            </div>
          )}
          {kind === 'domain_expiring' && (
            <div>
              <label className="label" htmlFor="r-dd">Avisar con cuántos días de margen</label>
              <input className="input" id="r-dd" name="days" type="number" min={1} max={90} defaultValue={30} />
            </div>
          )}
          {kind === 'host_resource' && (
            <div>
              <label className="label" htmlFor="r-pct">Avisar a partir de este uso de disco o memoria (%)</label>
              <input className="input" id="r-pct" name="percent" type="number" min={50} max={100} defaultValue={90} />
            </div>
          )}
          {kind === 'host_silent' && (
            <div>
              <label className="label" htmlFor="r-hs">Avisar si pasan estas horas sin informe</label>
              <input className="input" id="r-hs" name="hours" type="number" min={0.25} step="0.25" defaultValue={0.25} />
            </div>
          )}
          {kind === 'pulso_finding' && (
            <div>
              <label className="label" htmlFor="r-ms2">Qué problemas avisan</label>
              <select className="input" id="r-ms2" name="min_severity" defaultValue="critica">
                <option value="critica">Solo los críticos</option>
                <option value="alta">Críticos y altos</option>
              </select>
            </div>
          )}
          {(kind === 'monitor_down' || kind === 'cert_expiring' || kind === 'monitor_slow') && (
            <div>
              <label className="label" htmlFor="r-mon">Web o API</label>
              <select className="input" id="r-mon" name="monitor_id">
                <option value="">Todas</option>
                {opts.monitors.map((m) => (
                  <option key={m.id} value={m.id}>{m.client} · {m.name}</option>
                ))}
              </select>
            </div>
          )}
          {kind === 'cert_expiring' && (
            <div>
              <label className="label" htmlFor="r-days">Avisar con cuántos días de margen</label>
              <input className="input" id="r-days" name="days" type="number" min={1} max={90} defaultValue={14} />
            </div>
          )}
          {kind === 'signal_missing' && (
            <>
              <div>
                <label className="label" htmlFor="r-src">Fuente</label>
                <select className="input" id="r-src" name="source_id" required>
                  {opts.sources.map((s) => (
                    <option key={s.id} value={s.id}>{s.client} · {s.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="r-ev">Evento (vacío = cualquiera)</label>
                <input className="input code" id="r-ev" name="event" placeholder="pedido" pattern="[a-z0-9_.\-]{1,60}" />
              </div>
              <div>
                <label className="label" htmlFor="r-h">Avisar si pasan estas horas sin señales</label>
                <input className="input" id="r-h" name="hours" type="number" min={0.25} step="0.25" defaultValue={6} required />
              </div>
            </>
          )}
          <fieldset className="sm:col-span-2">
            <legend className="label">Avisar por</legend>
            {channels.length === 0 ? (
              <p className="text-[14px] text-ink-3">Aún no hay canales: crea uno en la pestaña Canales. La incidencia aparecerá igualmente aquí.</p>
            ) : (
              <div className="flex flex-wrap gap-3">
                {channels.map((c) => (
                  <label key={c.id} className="flex items-center gap-2 text-[14px]">
                    <input type="checkbox" name="channels" value={c.id} defaultChecked className="size-4" /> {c.name}
                  </label>
                ))}
              </div>
            )}
          </fieldset>
          <div className="sm:col-span-2 flex justify-end gap-2">
            <button type="button" className="btn btn-ghost" onClick={() => setAdding(false)}>Cancelar</button>
            <button className="btn btn-primary">Crear regla</button>
          </div>
        </form>
      )}
      <div className="panel overflow-x-auto">
        {rules === null ? (
          <Empty title="Cargando…" />
        ) : rules.length === 0 ? (
          <Empty title="Sin reglas">Pulsa «Crear las recomendadas» para empezar con lo básico: fallos, n8n caídos, webs caídas y certificados.</Empty>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Regla</th>
                <th className="hidden md:table-cell">Ámbito</th>
                <th className="hidden sm:table-cell">Canales</th>
                <th>Activa</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rules.map((r) => (
                <tr key={r.id}>
                  <td>
                    <div className="font-medium">{r.name}</div>
                    <div className="text-[13px] text-ink-3">{RULE_LABEL[r.kind]} · {SEV[r.severity]?.label}</div>
                  </td>
                  <td className="hidden md:table-cell text-ink-2">{scopeText(r)}</td>
                  <td className="hidden sm:table-cell text-ink-2">{r.channels.length ? r.channels.map(chName).join(', ') : 'Solo en Connect IA'}</td>
                  <td>
                    <input
                      type="checkbox"
                      className="size-4"
                      checked={r.enabled}
                      disabled={!canEdit}
                      aria-label={`Activar ${r.name}`}
                      onChange={async (e) => {
                        await api('PATCH', `/v1/alerts/rules/${r.id}`, { enabled: e.target.checked });
                        load();
                      }}
                    />
                  </td>
                  <td className="text-right">
                    {canEdit && (
                      <button
                        className="btn btn-ghost px-2 hover:text-err"
                        aria-label={`Borrar ${r.name}`}
                        onClick={async () => {
                          if (!confirm(`¿Borrar la regla «${r.name}»?`)) return;
                          await api('DELETE', `/v1/alerts/rules/${r.id}`);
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
  );
}

function Channels() {
  const role = useAuth((s) => s.session!.role);
  const isAdmin = roleAtLeast(role, 'admin');
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [secrets, setSecrets] = useState<string[]>([]);
  const [kind, setKind] = useState<Channel['kind'] | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const load = () =>
    Promise.all([api<{ channels: Channel[] }>('GET', '/v1/alerts/channels'), api<{ secrets: { name: string }[] }>('GET', '/v1/secrets')]).then(([c, s]) => {
      setChannels(c.channels);
      setSecrets(s.secrets.map((x) => x.name));
    });
  useEffect(() => {
    load().catch((e) => setMsg({ tone: 'error', text: e.message }));
  }, []);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try {
      await api('POST', '/v1/alerts/channels', { kind, ...f, secret_name: f.secret_name || undefined });
      setKind(null);
      setMsg({ tone: 'ok', text: 'Canal creado. Pulsa «Probar» para comprobarlo.' });
      load();
    } catch (err) {
      setMsg({ tone: 'error', text: (err as Error).message });
    }
  }
  async function test(c: Channel) {
    try {
      await api('POST', `/v1/alerts/channels/${c.id}/test`);
      setMsg({ tone: 'ok', text: `Aviso de prueba enviado por ${c.name}` });
    } catch (err) {
      setMsg({ tone: 'error', text: `${c.name}: ${(err as Error).message}` });
    }
    load();
  }

  return (
    <div className="space-y-4">
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <div className="panel p-4 flex flex-wrap items-center gap-3">
        <BellRing className="size-5 text-cobalt" />
        <div className="flex-1 min-w-[200px]">
          <div className="font-medium">Avisos en este dispositivo</div>
          <div className="text-[14px] text-ink-2">Recibe las notificaciones de los canales «Notificación en el móvil» aquí.</div>
        </div>
        <PushToggle />
      </div>
      {isAdmin && (
        <div className="flex flex-wrap gap-2">
          {(['push', 'telegram', 'webhook'] as const).map((k) => (
            <button key={k} className="btn btn-line" onClick={() => setKind(k)}>
              <Plus className="size-4" /> {CHANNEL_LABEL[k]}
            </button>
          ))}
        </div>
      )}
      {kind && (
        <form onSubmit={save} className="panel p-4 grid gap-3 sm:grid-cols-2" autoComplete="off">
          <div className="sm:col-span-2 font-medium">{CHANNEL_LABEL[kind]}</div>
          <div>
            <label className="label" htmlFor="c-name">Nombre</label>
            <input className="input" id="c-name" name="name" required defaultValue={kind === 'push' ? 'Móviles del equipo' : kind === 'telegram' ? 'Telegram Nodaria' : 'n8n de Nodaria'} />
          </div>
          {kind === 'push' && (
            <p className="sm:col-span-2 text-[14px] text-ink-2">
              Llega a todos los dispositivos donde alguien del equipo haya activado los avisos (arriba). En iPhone, primero añade Connect IA a la pantalla de inicio.
            </p>
          )}
          {kind === 'telegram' && (
            <>
              <div>
                <label className="label" htmlFor="c-chat">Chat ID</label>
                <input className="input code" id="c-chat" name="chat_id" required placeholder="-1001234567890" />
              </div>
              <div className="sm:col-span-2">
                <label className="label" htmlFor="c-sec">Secreto con el token del bot</label>
                <SecretSelect id="c-sec" secrets={secrets} required />
                <p className="mt-1 text-[12px] text-ink-3">Crea el bot con @BotFather, guarda su token en Secretos (p. ej. TELEGRAM_BOT_TOKEN) y añade el bot a tu grupo.</p>
              </div>
            </>
          )}
          {kind === 'webhook' && (
            <>
              <div className="sm:col-span-2">
                <label className="label" htmlFor="c-url">URL</label>
                <input className="input code" id="c-url" name="url" type="url" required placeholder="https://n8n.nodariatech.es/webhook/avisos" />
              </div>
              <div className="sm:col-span-2">
                <label className="label" htmlFor="c-sec2">Secreto para firmar (opcional)</label>
                <SecretSelect id="c-sec2" secrets={secrets} />
                <p className="mt-1 text-[12px] text-ink-3">
                  Se envía un JSON con la incidencia y, si eliges secreto, la cabecera X-Connect-Signature (HMAC-SHA256). Desde tu n8n puedes reenviarlo por email, WhatsApp o Slack.
                </p>
              </div>
            </>
          )}
          <div className="sm:col-span-2 flex justify-end gap-2">
            <button type="button" className="btn btn-ghost" onClick={() => setKind(null)}>Cancelar</button>
            <button className="btn btn-primary">Crear canal</button>
          </div>
        </form>
      )}
      <div className="panel overflow-x-auto">
        {channels === null ? (
          <Empty title="Cargando…" />
        ) : channels.length === 0 ? (
          <Empty title="Sin canales">Sin canales, las incidencias solo se ven aquí. Empieza por la notificación en el móvil.</Empty>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Canal</th>
                <th className="hidden sm:table-cell">Último envío</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {channels.map((c) => (
                <tr key={c.id}>
                  <td>
                    <div className="font-medium">{c.name}</div>
                    <div className="text-[13px] text-ink-3">
                      {CHANNEL_LABEL[c.kind]}
                      {c.config.chat_id && ` · ${c.config.chat_id}`}
                      {c.config.url && ` · ${new URL(c.config.url).host}`}
                    </div>
                    {c.last_error && <div className="text-[13px] text-err">{c.last_error}</div>}
                  </td>
                  <td className="hidden sm:table-cell text-ink-2">{ago(c.last_sent_at)}</td>
                  <td className="text-right whitespace-nowrap">
                    <button className="btn btn-line" onClick={() => test(c)}>
                      <Send className="size-4" /> Probar
                    </button>
                    {isAdmin && (
                      <button
                        className="btn btn-ghost px-2 hover:text-err"
                        aria-label={`Borrar ${c.name}`}
                        onClick={async () => {
                          if (!confirm(`¿Borrar el canal «${c.name}»?`)) return;
                          await api('DELETE', `/v1/alerts/channels/${c.id}`);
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
  );
}

function SecretSelect({ id, secrets, required }: { id: string; secrets: string[]; required?: boolean }) {
  return (
    <select className="input code" id={id} name="secret_name" required={required} defaultValue="">
      <option value="">{required ? 'Elige un secreto' : 'Sin firma'}</option>
      {secrets.map((s) => (
        <option key={s}>{s}</option>
      ))}
    </select>
  );
}
