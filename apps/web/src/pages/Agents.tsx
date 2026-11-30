import { Brain, Database, Plug, Wrench } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Empty, ExecStatus, Notice, PageHeader } from '../components/ui';
import { api, type AgentRow, type McpServerRow } from '../lib/api';
import { ago } from '../lib/format';
import { go } from '../lib/router';

export default function Agents() {
  const [data, setData] = useState<{ agents: AgentRow[]; mcpServers: McpServerRow[] } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ agents: AgentRow[]; mcpServers: McpServerRow[] }>('GET', '/v1/agents').then(setData).catch((e) => setError(e.message));
  }, []);

  const byClient = useMemo(() => {
    const m = new Map<string, AgentRow[]>();
    for (const a of data?.agents ?? []) m.set(a.client, [...(m.get(a.client) ?? []), a]);
    return [...m.entries()];
  }, [data]);

  return (
    <div className="pb-10">
      <PageHeader
        title="Agentes IA"
        description="Los agentes que viven en los workflows de n8n de cada cliente: con qué modelo piensan, qué memoria usan y a qué herramientas y servidores MCP pueden llamar."
      />
      <div className="px-5 md:px-10 space-y-8">
        {error && <Notice>{error}</Notice>}
        {data && data.agents.length === 0 && (
          <div className="panel"><Empty title="Ningún workflow tiene agentes IA todavía">Cuando un workflow use el nodo de agente de n8n, aparecerá aquí con sus herramientas.</Empty></div>
        )}
        {byClient.map(([client, agents]) => (
          <section key={client}>
            <h2 className="text-[18px] font-semibold mb-3">{client}</h2>
            <ul className="panel divide-y divide-line">
              {agents.map((a) => (
                <li key={`${a.instance_id}-${a.workflow_id}-${a.agent.node}`} className="p-4 grid gap-3 md:grid-cols-[1.1fr_1.4fr_auto] md:items-start">
                  <div className="min-w-0">
                    <button className="font-medium hover:text-cobalt text-left" onClick={() => go(`workflows/${a.instance_id}/${a.workflow_id}`)}>
                      {a.agent.node}
                    </button>
                    <div className="text-[13px] text-ink-3 truncate">
                      en {a.workflow_name}
                      {!a.active && ' · inactivo'}
                    </div>
                  </div>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[13.5px]">
                    <dt className="inline-flex items-center gap-1.5 text-ink-3"><Brain className="size-3.5" /> Modelo</dt>
                    <dd>{a.agent.model ?? <span className="text-err">Sin modelo conectado</span>}</dd>
                    <dt className="inline-flex items-center gap-1.5 text-ink-3"><Database className="size-3.5" /> Memoria</dt>
                    <dd>{a.agent.memory ?? <span className="text-ink-3">Sin memoria</span>}</dd>
                    <dt className="inline-flex items-center gap-1.5 text-ink-3"><Wrench className="size-3.5" /> Herramientas</dt>
                    <dd className="flex flex-wrap gap-1.5">
                      {a.agent.tools.length === 0 && <span className="text-ink-3">Ninguna</span>}
                      {a.agent.tools.map((t) => (
                        <span key={t.node} className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[12.5px] ${t.kind === 'mcp' ? 'border-cobalt/40 text-cobalt' : 'border-line'}`} title={t.endpoint}>
                          {t.kind === 'mcp' && <Plug className="size-3" />}
                          {t.node}
                          {t.endpoint && <span className="text-ink-3">· {new URL(t.endpoint).host}</span>}
                        </span>
                      ))}
                    </dd>
                  </dl>
                  <div className="text-[13.5px] md:text-right">
                    <ExecStatus status={a.last_status} />
                    {a.last_started_at && <div className="text-[12px] text-ink-3">{ago(a.last_started_at)}</div>}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}

        {data && data.mcpServers.length > 0 && (
          <section>
            <h2 className="text-[18px] font-semibold mb-1">Workflows que dan herramientas por MCP</h2>
            <p className="text-ink-2 mb-3 max-w-[70ch]">Usan el nodo MCP Server Trigger de n8n: cualquier agente con acceso puede llamar a estas herramientas.</p>
            <div className="panel overflow-x-auto">
              <table className="table">
                <thead>
                  <tr><th>Workflow</th><th>Cliente</th><th>Ruta</th><th>Herramientas</th></tr>
                </thead>
                <tbody>
                  {data.mcpServers.map((m) => (
                    <tr key={`${m.instance_id}-${m.workflow_id}-${m.exposes.node}`} className="hover:bg-sunken cursor-pointer" onClick={() => go(`workflows/${m.instance_id}/${m.workflow_id}`)}>
                      <td className="font-medium">{m.workflow_name}{!m.active && <span className="text-ink-3 font-normal"> · inactivo</span>}</td>
                      <td className="text-ink-2">{m.client}</td>
                      <td className="code">/{m.exposes.path}</td>
                      <td>{m.exposes.tools.join(', ') || <span className="text-ink-3">Ninguna</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
