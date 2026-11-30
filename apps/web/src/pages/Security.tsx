import { Plus, ShieldCheck, ShieldAlert, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { roleAtLeast } from '@nodaria/connect-shared';
import { Empty, Notice, PageHeader } from '../components/ui';
import { api, useAuth, type AuditEvent, type McpServer, type Tool } from '../lib/api';
import { dateTime } from '../lib/format';

interface Rule {
  scope: 'workspace';
  server_id: string;
  tool: string;
  decision: 'allow' | 'ask' | 'deny';
}

const ACTION_LABEL: Record<string, string> = {
  'permit.issued': 'Permiso concedido',
  'permit.redeemed': 'Herramienta llamada',
  'permit.ask': 'Pidió aprobación',
  'permit.deny': 'Llamada denegada',
  'approval.granted': 'Aprobación concedida',
  'approval.rejected': 'Aprobación rechazada',
  'secret.stored': 'Secreto guardado',
  'secret.deleted': 'Secreto borrado',
  'session.issued': 'Inicio de sesión',
  'workflow.created': 'Flujo creado',
  'workflow.saved': 'Flujo guardado',
  'workflow.deleted': 'Flujo borrado',
  'run.started': 'Ejecución iniciada',
  'server.registered': 'Servidor añadido',
  'server.discovered': 'Herramientas descubiertas',
  'server.deleted': 'Servidor quitado',
  'tool.risk_changed': 'Riesgo cambiado',
  'policy.updated': 'Políticas actualizadas',
  'workspace.bootstrapped': 'Espacio creado',
  'key.rotated': 'Clave rotada',
  'n8n.instance.connected': 'n8n conectado',
  'n8n.instance.removed': 'n8n desconectado',
};

/** Las acciones sobre n8n llegan como permisos sobre "n8n:<operación>": se nombran por la operación. */
const N8N_OP_LABEL: Record<string, string> = {
  'n8n:workflow.activate': 'activar workflow',
  'n8n:workflow.deactivate': 'desactivar workflow',
  'n8n:execution.retry': 'reintentar ejecución',
  'n8n:execution.stop': 'parar ejecución',
  'n8n:execution.read': 'ver ejecución',
  'n8n:connect': 'conectar',
  'n8n:sync': 'sincronizar',
};
const describe = (e: AuditEvent) => {
  const base = ACTION_LABEL[e.action] ?? e.action;
  const op = Object.keys(N8N_OP_LABEL).find((k) => e.object.endsWith(`/${k}`));
  return op ? `${base}: ${N8N_OP_LABEL[op]}` : base;
};

const DECISION_LABEL = { allow: 'Permitir', ask: 'Pedir aprobación', deny: 'Denegar' };

export default function Security() {
  const role = useAuth((s) => s.session!.role);
  const isAdmin = roleAtLeast(role, 'admin');
  const [rules, setRules] = useState<Rule[]>([]);
  const [servers, setServers] = useState<McpServer[]>([]);
  const [tools, setTools] = useState<Tool[]>([]);
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [chain, setChain] = useState<{ ok: boolean; count: number; broken_at: number | null } | null>(null);
  const [msg, setMsg] = useState<{ tone: 'error' | 'ok'; text: string } | null>(null);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!isAdmin) return;
    Promise.all([
      api<{ rules: Rule[] }>('GET', '/v1/policies'),
      api<{ servers: McpServer[] }>('GET', '/v1/servers'),
      api<{ tools: Tool[] }>('GET', '/v1/tools'),
      api<{ events: AuditEvent[] }>('GET', '/v1/audit?limit=200'),
    ])
      .then(([p, s, t, a]) => {
        setRules(p.rules);
        setServers(s.servers);
        setTools(t.tools);
        setEvents(a.events);
      })
      .catch((e) => setMsg({ tone: 'error', text: e.message }));
  }, []);

  if (!isAdmin) {
    return (
      <div>
        <PageHeader title="Seguridad" />
        <div className="px-5 md:px-10"><Notice tone="info">Las políticas y la auditoría solo están disponibles para administradores.</Notice></div>
      </div>
    );
  }

  const update = (i: number, patch: Partial<Rule>) => {
    setRules((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
    setDirty(true);
  };

  const saveRules = async () => {
    try {
      const r = await api<{ rules: Rule[] }>('PUT', '/v1/policies', { rules });
      setRules(r.rules);
      setDirty(false);
      setMsg({ tone: 'ok', text: 'Políticas guardadas. Se aplican desde la próxima llamada.' });
    } catch (err) {
      setMsg({ tone: 'error', text: (err as Error).message });
    }
  };

  return (
    <div className="pb-10">
      <PageHeader
        title="Seguridad"
        description="Decide qué acciones se permiten sin preguntar, sobre n8n y sobre servidores MCP, y revisa todo lo que ha pasado. Sin regla, las lecturas se permiten y lo demás pide aprobación de un administrador."
      />
      <div className="px-5 md:px-10 space-y-8">
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

        <section>
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-[18px] font-semibold">Políticas por herramienta</h2>
            <div className="flex gap-2">
              <button className="btn btn-line" onClick={() => { setRules((r) => [...r, { scope: 'workspace', server_id: '*', tool: '*', decision: 'ask' }]); setDirty(true); }}>
                <Plus className="size-4" /> Añadir regla
              </button>
              <button className="btn btn-primary" onClick={saveRules} disabled={!dirty}>Guardar políticas</button>
            </div>
          </div>
          <div className="panel overflow-x-auto">
            {rules.length === 0 ? (
              <Empty title="Sin reglas propias">Se aplica el comportamiento por defecto según el riesgo de cada herramienta. Las destructivas siempre piden aprobación.</Empty>
            ) : (
              <table className="table">
                <thead>
                  <tr><th>Servidor</th><th>Herramienta</th><th>Decisión</th><th /></tr>
                </thead>
                <tbody>
                  {rules.map((r, i) => (
                    <tr key={i}>
                      <td>
                        <select className="input h-8" value={r.server_id} onChange={(e) => update(i, { server_id: e.target.value, tool: '*' })} aria-label="Servidor">
                          <option value="*">Cualquiera</option>
                          {servers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                        </select>
                      </td>
                      <td>
                        <select className="input h-8" value={r.tool} onChange={(e) => update(i, { tool: e.target.value })} aria-label="Herramienta">
                          <option value="*">Cualquiera</option>
                          {tools.filter((t) => r.server_id === '*' || t.server_id === r.server_id).map((t) => <option key={t.id} value={t.name}>{t.name}</option>)}
                        </select>
                      </td>
                      <td>
                        <select className="input h-8" value={r.decision} onChange={(e) => update(i, { decision: e.target.value as Rule['decision'] })} aria-label="Decisión">
                          {Object.entries(DECISION_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                        </select>
                      </td>
                      <td className="w-[52px]">
                        <button className="btn btn-ghost px-2 hover:text-err" onClick={() => { setRules((x) => x.filter((_, j) => j !== i)); setDirty(true); }} aria-label="Quitar regla">
                          <Trash2 className="size-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>

        <section>
          <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
            <h2 className="text-[18px] font-semibold">Registro de auditoría</h2>
            <div className="flex items-center gap-3">
              {chain && (
                <span className={`inline-flex items-center gap-1.5 text-[14px] ${chain.ok ? 'text-ok' : 'text-err'}`} role="status">
                  {chain.ok ? <ShieldCheck className="size-4" /> : <ShieldAlert className="size-4" />}
                  {chain.ok ? `Cadena íntegra: ${chain.count} eventos firmados` : `Cadena rota en el evento ${chain.broken_at}`}
                </span>
              )}
              <button className="btn btn-line" onClick={() => api<typeof chain>('GET', '/v1/audit/verify').then(setChain)}>Verificar integridad</button>
            </div>
          </div>
          <div className="panel overflow-x-auto">
            {events === null ? (
              <Empty title="Cargando…" />
            ) : (
              <table className="table">
                <thead>
                  <tr><th>Cuándo</th><th>Qué</th><th className="hidden md:table-cell">Sobre</th><th className="hidden lg:table-cell">Detalle</th></tr>
                </thead>
                <tbody>
                  {events.map((e) => (
                    <tr key={e.seq}>
                      <td className="whitespace-nowrap text-ink-2 tabular-nums">{dateTime(e.ts)}</td>
                      <td className={e.action === 'permit.deny' || e.action.endsWith('rejected') ? 'text-err' : e.action === 'permit.ask' ? 'text-wait' : ''}>
                        {describe(e)}
                      </td>
                      <td className="hidden md:table-cell code text-ink-2 max-w-[280px] truncate" title={e.object}>
                        {String(e.data.client ?? e.data.name ?? e.data.email ?? (typeof e.data.tool === 'string' && !e.data.tool.startsWith('n8n:') ? e.data.tool : e.object.split(':')[0]))}
                      </td>
                      <td className="hidden lg:table-cell text-[13px] text-ink-3 max-w-[380px] truncate">
                        {Object.entries(e.data).filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ')}
                      </td>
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
