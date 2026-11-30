import { Bot, RadioTower } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Empty, ExecStatus, Notice, PageHeader } from '../components/ui';
import { api, type Instance, type WorkflowRow } from '../lib/api';
import { ago } from '../lib/format';
import { onLive } from '../lib/live';
import { go, hashQuery } from '../lib/router';

export default function Workflows() {
  const [rows, setRows] = useState<WorkflowRow[] | null>(null);
  const [instances, setInstances] = useState<Instance[]>([]);
  const [instance, setInstance] = useState(hashQuery().get('instance') ?? '');
  const [q, setQ] = useState('');
  const [onlyActive, setOnlyActive] = useState(false);
  const [error, setError] = useState('');

  const load = () =>
    Promise.all([api<{ workflows: WorkflowRow[] }>('GET', '/v1/n8n/workflows'), api<{ instances: Instance[] }>('GET', '/v1/instances')])
      .then(([w, i]) => {
        setRows(w.workflows);
        setInstances(i.instances);
      })
      .catch((e) => setError(e.message));

  useEffect(() => {
    load();
    let t: number | undefined;
    const off = onLive((e) => {
      if (e.type === 'execution.updated' || e.type === 'workflows.synced') {
        clearTimeout(t);
        t = window.setTimeout(load, 400);
      }
    });
    return () => {
      off();
      clearTimeout(t);
    };
  }, []);

  const filtered = useMemo(
    () =>
      (rows ?? []).filter(
        (r) => (!instance || r.instance_id === instance) && (!onlyActive || r.active) && (!q || `${r.name} ${r.client} ${r.tags.join(' ')}`.toLowerCase().includes(q.toLowerCase())),
      ),
    [rows, instance, q, onlyActive],
  );

  return (
    <div className="pb-10">
      <PageHeader title="Workflows" description="Todos los workflows de los n8n de tus clientes. Se editan en n8n; aquí se ven, se vigilan y se activan o desactivan." />
      <div className="px-5 md:px-10 space-y-4">
        {error && <Notice>{error}</Notice>}
        <div className="flex flex-wrap gap-3 items-center">
          <input className="input max-w-[280px]" placeholder="Buscar por nombre o etiqueta" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar workflows" />
          <select className="input max-w-[240px]" value={instance} onChange={(e) => setInstance(e.target.value)} aria-label="Filtrar por cliente">
            <option value="">Todos los clientes</option>
            {instances.map((i) => (
              <option key={i.id} value={i.id}>{i.client}</option>
            ))}
          </select>
          <label className="inline-flex items-center gap-2 text-[14px] text-ink-2 cursor-pointer">
            <input type="checkbox" checked={onlyActive} onChange={(e) => setOnlyActive(e.target.checked)} className="accent-[var(--c-cobalt)]" /> Solo activos
          </label>
        </div>
        <div className="panel overflow-x-auto">
          {rows === null ? (
            <Empty title="Cargando workflows…" />
          ) : filtered.length === 0 ? (
            <Empty title={rows.length ? 'Ningún workflow coincide con el filtro' : 'Aún no hay workflows'}>
              {!rows.length && <>Conecta un n8n en <a className="text-cobalt underline" href="#/instancias">Clientes n8n</a>.</>}
            </Empty>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Workflow</th>
                  <th className="hidden md:table-cell">Cliente</th>
                  <th>Última ejecución</th>
                  <th className="hidden sm:table-cell">24 h</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => (
                  <tr key={`${r.instance_id}-${r.n8n_id}`} className="hover:bg-sunken cursor-pointer" onClick={() => go(`workflows/${r.instance_id}/${r.n8n_id}`)}>
                    <td>
                      <div className="flex items-center gap-2">
                        <a href={`#/workflows/${r.instance_id}/${r.n8n_id}`} className="font-medium hover:text-cobalt" onClick={(e) => e.stopPropagation()}>
                          {r.name}
                        </a>
                        {!r.active && <span className="text-[12px] rounded-full border border-line px-2 text-ink-3">Inactivo</span>}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 text-[13px] text-ink-3 mt-0.5">
                        <span>{r.triggers.join(', ') || 'Sin disparador'}</span>
                        {r.agent_count > 0 && (
                          <span className="inline-flex items-center gap-1 text-[var(--c-kind-agent)]">
                            <Bot className="size-3.5" /> {r.agent_count === 1 ? '1 agente IA' : `${r.agent_count} agentes IA`}
                          </span>
                        )}
                        {r.exposes_mcp && (
                          <span className="inline-flex items-center gap-1 text-cobalt">
                            <RadioTower className="size-3.5" /> Expone MCP
                          </span>
                        )}
                        <span className="md:hidden">{r.client}</span>
                      </div>
                    </td>
                    <td className="hidden md:table-cell text-ink-2">{r.client}</td>
                    <td>
                      <ExecStatus status={r.last_status} />
                      {r.last_started_at && <div className="text-[12px] text-ink-3">{ago(r.last_started_at)}</div>}
                    </td>
                    <td className="hidden sm:table-cell tabular-nums">
                      {r.executions_24h} {r.errors_24h > 0 && <span className="text-err">· {r.errors_24h} con error</span>}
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
