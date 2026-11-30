import { ChevronRight, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Fragment, useEffect, useState, type FormEvent } from 'react';
import { roleAtLeast } from '@nodaria/connect-shared';
import { Empty, Notice, PageHeader, StatusDot } from '../components/ui';
import { api, useAuth, type McpServer, type Secret, type Tool } from '../lib/api';
import { ago, RISK_LABEL } from '../lib/format';
import { useLive } from '../lib/live';

const STATUS_LABEL: Record<string, string> = { online: 'Disponible', offline: 'Sin respuesta', unknown: 'Sin comprobar' };

export default function Servers() {
  const role = useAuth((s) => s.session!.role);
  const isAdmin = roleAtLeast(role, 'admin');
  const health = useLive((s) => s.serverHealth);
  const [servers, setServers] = useState<McpServer[] | null>(null);
  const [tools, setTools] = useState<Tool[]>([]);
  const [secrets, setSecrets] = useState<Secret[]>([]);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'error' | 'ok'; text: string } | null>(null);

  const load = async () => {
    const [s, t] = await Promise.all([api<{ servers: McpServer[] }>('GET', '/v1/servers'), api<{ tools: Tool[] }>('GET', '/v1/tools')]);
    setServers(s.servers);
    setTools(t.tools);
  };
  useEffect(() => {
    load().catch((e) => setMsg({ tone: 'error', text: e.message }));
    if (roleAtLeast(role, 'editor')) api<{ secrets: Secret[] }>('GET', '/v1/secrets').then((r) => setSecrets(r.secrets)).catch(() => {});
  }, []);

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try {
      const s = await api<{ id: string }>('POST', '/v1/servers', { name: f.name, url: f.url, authSecret: f.authSecret || null });
      setAdding(false);
      await discover(s.id);
    } catch (err) {
      setMsg({ tone: 'error', text: (err as Error).message });
    }
  }

  async function discover(id: string) {
    setBusy(id);
    setMsg(null);
    try {
      const r = await api<{ tools: number; ms: number }>('POST', `/v1/servers/${id}/discover`);
      setMsg({ tone: 'ok', text: `${r.tools} herramientas encontradas en ${r.ms} ms` });
      setOpen(id);
    } catch (err) {
      setMsg({ tone: 'error', text: (err as Error).message });
    } finally {
      setBusy(null);
      await load();
    }
  }

  async function remove(s: McpServer) {
    if (!confirm(`¿Quitar ${s.name}? Los flujos que lo usen dejarán de funcionar.`)) return;
    await api('DELETE', `/v1/servers/${s.id}`);
    await load();
  }

  return (
    <div className="pb-10">
      <PageHeader
        title="Servidores MCP"
        description="Los servidores que pueden usar tus agentes. Connect IA comprueba su estado cada pocos segundos y lee sus herramientas al descubrirlos."
        actions={
          isAdmin && (
            <button className="btn btn-primary" onClick={() => setAdding(true)}>
              <Plus className="size-4" /> Añadir servidor
            </button>
          )
        }
      />
      <div className="px-5 md:px-10 space-y-4">
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
        {adding && (
          <form onSubmit={add} className="panel p-4 grid gap-3 md:grid-cols-[1fr_1.4fr_1fr_auto] md:items-end">
            <div>
              <label className="label" htmlFor="srv-name">Nombre</label>
              <input className="input" id="srv-name" name="name" placeholder="CRM Everest" required />
            </div>
            <div>
              <label className="label" htmlFor="srv-url">URL del endpoint MCP</label>
              <input className="input code" id="srv-url" name="url" type="url" placeholder="https://mcp.ejemplo.es/mcp" required />
            </div>
            <div>
              <label className="label" htmlFor="srv-secret">Token de acceso</label>
              <select className="input" id="srv-secret" name="authSecret" defaultValue="">
                <option value="">Sin autenticación</option>
                {secrets.map((s) => <option key={s.id} value={s.name}>{s.name}</option>)}
              </select>
            </div>
            <div className="flex gap-2">
              <button type="button" className="btn btn-ghost" onClick={() => setAdding(false)}>Cancelar</button>
              <button className="btn btn-primary">Añadir y descubrir</button>
            </div>
            <p className="md:col-span-4 text-[12px] text-ink-3">
              El token se elige entre los secretos guardados: Connect IA lo inyecta solo en el momento de cada llamada y nunca lo muestra.
            </p>
          </form>
        )}

        <div className="panel overflow-hidden">
          {servers === null ? (
            <Empty title="Cargando servidores…" />
          ) : servers.length === 0 ? (
            <Empty title="Aún no hay servidores">Añade el primero. Para probar en local, arranca el servidor de demostración del repositorio.</Empty>
          ) : (
            <ul>
              {servers.map((s) => {
                const live = health[s.id];
                const status = live?.status ?? s.status;
                const latency = live?.latencyMs ?? s.latency_ms;
                const serverTools = tools.filter((t) => t.server_id === s.id);
                const expanded = open === s.id;
                return (
                  <li key={s.id} className="border-b border-line last:border-b-0">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
                      <button className="flex items-center gap-3 flex-1 min-w-[220px] text-left" onClick={() => setOpen(expanded ? null : s.id)} aria-expanded={expanded}>
                        <ChevronRight className={`size-4 text-ink-3 transition-transform ${expanded ? 'rotate-90' : ''}`} />
                        <div className="min-w-0">
                          <div className="font-medium">{s.name}</div>
                          <div className="code text-ink-3 truncate">{s.url}</div>
                        </div>
                      </button>
                      <span className="inline-flex items-center gap-2 text-[14px] w-[170px]">
                        <StatusDot status={status} /> {STATUS_LABEL[status]}
                        {status === 'online' && latency != null && <span className="text-ink-3 tabular-nums">{latency} ms</span>}
                      </span>
                      <span className="text-[14px] text-ink-2 w-[120px] tabular-nums">{s.tool_count} herramientas</span>
                      <span className="text-[13px] text-ink-3 w-[180px]">Descubierto {ago(s.last_discovered_at)}</span>
                      <div className="flex gap-1">
                        {roleAtLeast(role, 'editor') && (
                          <button className="btn btn-ghost px-2" onClick={() => discover(s.id)} disabled={busy === s.id} aria-label={`Volver a descubrir ${s.name}`} title="Volver a descubrir herramientas">
                            <RefreshCw className={`size-4 ${busy === s.id ? 'animate-spin' : ''}`} />
                          </button>
                        )}
                        {isAdmin && (
                          <button className="btn btn-ghost px-2 hover:text-err" onClick={() => remove(s)} aria-label={`Quitar ${s.name}`}>
                            <Trash2 className="size-4" />
                          </button>
                        )}
                      </div>
                    </div>
                    {expanded && <ToolTable tools={serverTools} canEdit={isAdmin} onChanged={load} />}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

function ToolTable({ tools, canEdit, onChanged }: { tools: Tool[]; canEdit: boolean; onChanged: () => void }) {
  const [trying, setTrying] = useState<string | null>(null);
  if (!tools.length) return <p className="px-11 pb-4 text-ink-3 text-[14px]">Sin herramientas. Pulsa volver a descubrir.</p>;
  return (
    <div className="bg-sunken border-t border-line overflow-x-auto">
      <table className="table">
        <thead>
          <tr>
            <th className="pl-11">Herramienta</th>
            <th>Riesgo</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {tools.map((t) => (
            <Fragment key={t.id}>
              <tr>
                <td className="pl-11">
                  <div className="code text-ink">{t.name}</div>
                  <div className="text-[13px] text-ink-2">{t.description}</div>
                </td>
                <td className="w-[180px]">
                  {canEdit ? (
                    <select
                      className="input h-8"
                      value={t.risk}
                      aria-label={`Riesgo de ${t.name}`}
                      onChange={async (e) => {
                        await api('PATCH', `/v1/tools/${t.id}`, { risk: e.target.value });
                        onChanged();
                      }}
                    >
                      {Object.entries(RISK_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                  ) : (
                    RISK_LABEL[t.risk]
                  )}
                </td>
                <td className="w-[110px] text-right">
                  <button className="btn btn-line h-8" onClick={() => setTrying(trying === t.id ? null : t.id)}>Probar</button>
                </td>
              </tr>
              {trying === t.id && (
                <tr>
                  <td colSpan={3} className="pl-11">
                    <Playground tool={t} canApprove={canEdit} />
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Playground({ tool, canApprove }: { tool: Tool; canApprove: boolean }) {
  const example = Object.fromEntries(
    Object.entries(tool.input_schema.properties ?? {}).map(([k, p]) => [k, p.default ?? (p.type === 'number' ? 1 : p.type === 'boolean' ? false : p.enum?.[0] ?? '')]),
  );
  const [args, setArgs] = useState(JSON.stringify(example, null, 2));
  const [out, setOut] = useState<{ tone: 'ok' | 'error' | 'wait'; text: string } | null>(null);

  const call = async (approve = false) => {
    setOut(null);
    try {
      const r = await api<{ text: string; ms: number }>('POST', `/v1/tools/${tool.id}/try`, { args: JSON.parse(args), approve });
      setOut({ tone: 'ok', text: `${r.text}\n\n(${r.ms} ms)` });
    } catch (err) {
      const e = err as Error & { status?: number };
      setOut({ tone: e.status === 409 ? 'wait' : 'error', text: e.message });
    }
  };

  return (
    <div className="grid md:grid-cols-2 gap-3 py-1">
      <div>
        <label className="label" htmlFor={`pg-${tool.id}`}>Argumentos (JSON)</label>
        <textarea id={`pg-${tool.id}`} className="textarea code" rows={5} value={args} onChange={(e) => setArgs(e.target.value)} />
        <div className="flex gap-2 mt-2">
          <button className="btn btn-cobalt h-8" onClick={() => call(false)}>Llamar</button>
          {out?.tone === 'wait' && canApprove && <button className="btn btn-line h-8" onClick={() => call(true)}>Aprobar y llamar</button>}
        </div>
      </div>
      <div>
        <span className="label">Resultado</span>
        <pre className={`code whitespace-pre-wrap rounded-md border border-line bg-surface p-3 min-h-[118px] ${out?.tone === 'error' ? 'text-err' : out?.tone === 'wait' ? 'text-wait' : ''}`}>
          {out?.text ?? 'Pulsa llamar. La llamada pasa por Shield igual que en un flujo.'}
        </pre>
      </div>
    </div>
  );
}
