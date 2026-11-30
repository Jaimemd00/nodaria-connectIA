import { Plus } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Empty, Notice, PageHeader, RunStatus } from '../components/ui';
import { api, type WorkflowSummary } from '../lib/api';
import { ago } from '../lib/format';
import { onLive } from '../lib/live';
import { go } from '../lib/router';

export default function Flows() {
  const [flows, setFlows] = useState<WorkflowSummary[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');

  const load = () => api<{ workflows: WorkflowSummary[] }>('GET', '/v1/workflows').then((r) => setFlows(r.workflows)).catch((e) => setError(e.message));
  useEffect(() => {
    load();
    return onLive((e) => {
      if (e.type === 'run.started' || e.type === 'run.finished') load();
    });
  }, []);

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const name = String(new FormData(e.currentTarget).get('name'));
    try {
      const wf = await api<{ id: string }>('POST', '/v1/workflows', { name });
      go(`flujos/${wf.id}`);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="pb-10">
      <PageHeader
        title="Flujos"
        description="Cada flujo conecta un inicio con agentes, herramientas MCP y condiciones. Ábrelo para editarlo y verlo funcionar en vivo."
        actions={
          <button className="btn btn-primary" onClick={() => setCreating(true)}>
            <Plus className="size-4" /> Nuevo flujo
          </button>
        }
      />
      <div className="px-5 md:px-10 space-y-4">
        {error && <Notice>{error}</Notice>}
        {creating && (
          <form onSubmit={create} className="panel p-4 flex flex-col sm:flex-row gap-3 sm:items-end">
            <div className="flex-1">
              <label className="label" htmlFor="flow-name">Nombre del flujo</label>
              <input className="input" id="flow-name" name="name" placeholder="Triaje de emails de soporte" required autoFocus />
            </div>
            <div className="flex gap-2">
              <button type="button" className="btn btn-ghost" onClick={() => setCreating(false)}>Cancelar</button>
              <button className="btn btn-primary">Crear y abrir</button>
            </div>
          </form>
        )}

        <div className="panel overflow-x-auto">
          {flows === null ? (
            <Empty title="Cargando flujos…" />
          ) : flows.length === 0 ? (
            <Empty title="Todavía no hay flujos">Crea el primero: empieza con un inicio y una salida, y añade herramientas desde el lienzo.</Empty>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Nombre</th>
                  <th>Última ejecución</th>
                  <th className="hidden sm:table-cell">Ejecuciones</th>
                  <th className="hidden sm:table-cell">Versión</th>
                  <th className="hidden md:table-cell">Modificado</th>
                </tr>
              </thead>
              <tbody>
                {flows.map((f) => (
                  <tr key={f.id} className="hover:bg-sunken cursor-pointer" onClick={() => go(`flujos/${f.id}`)}>
                    <td>
                      <a href={`#/flujos/${f.id}`} className="font-medium hover:text-cobalt" onClick={(e) => e.stopPropagation()}>
                        {f.name}
                      </a>
                      {f.description && <div className="text-[13px] text-ink-3">{f.description}</div>}
                    </td>
                    <td><RunStatus status={f.last_status} /></td>
                    <td className="hidden sm:table-cell tabular-nums">{f.run_count}</td>
                    <td className="hidden sm:table-cell tabular-nums">v{f.current_version}</td>
                    <td className="hidden md:table-cell text-ink-2">{ago(f.updated_at)}</td>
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
