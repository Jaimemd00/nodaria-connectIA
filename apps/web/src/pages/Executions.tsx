import { useEffect, useRef, useState } from 'react';
import { Empty, ExecStatus, Notice, PageHeader } from '../components/ui';
import { api, type ExecutionRow, type Instance } from '../lib/api';
import { dateTime, duration, MODE_LABEL } from '../lib/format';
import { onLive, useLive } from '../lib/live';
import { go } from '../lib/router';

type Row = ExecutionRow & { fresh?: boolean };

export default function Executions() {
  const connected = useLive((s) => s.connected);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [instances, setInstances] = useState<Instance[]>([]);
  const [status, setStatus] = useState('');
  const [instance, setInstance] = useState('');
  const [error, setError] = useState('');
  const filters = useRef({ status, instance });
  filters.current = { status, instance };

  const load = () => {
    const p = new URLSearchParams({ limit: '100', ...(status ? { status } : {}), ...(instance ? { instance } : {}) });
    return api<{ executions: Row[] }>('GET', `/v1/n8n/executions?${p}`).then((r) => setRows(r.executions)).catch((e) => setError(e.message));
  };

  useEffect(() => {
    load();
  }, [status, instance]);
  useEffect(() => {
    api<{ instances: Instance[] }>('GET', '/v1/instances').then((r) => setInstances(r.instances)).catch(() => {});
  }, []);

  // Las ejecuciones nuevas entran arriba en el momento; las que cambian de estado se actualizan en su sitio.
  useEffect(
    () =>
      onLive((e) => {
        if (e.type !== 'execution.updated') return;
        const f = filters.current;
        if ((f.instance && e.instanceId !== f.instance) || (f.status && e.status !== f.status)) return;
        const row: Row = {
          id: e.executionId,
          instance_id: e.instanceId,
          client: e.client,
          workflow_id: e.workflowId,
          workflow_name: e.workflowName,
          status: e.status,
          mode: e.mode,
          started_at: e.startedAt,
          stopped_at: null,
          ms: e.ms,
          fresh: true,
        };
        setRows((rs) => {
          const list = rs ?? [];
          const i = list.findIndex((r) => r.id === row.id && r.instance_id === row.instance_id);
          if (i >= 0) return list.map((r, j) => (j === i ? { ...r, ...row, fresh: false } : r));
          return [row, ...list].slice(0, 200);
        });
      }),
    [],
  );

  return (
    <div className="pb-10">
      <PageHeader
        title="Ejecuciones"
        description="Lo que está pasando en los n8n de tus clientes. Las nuevas aparecen solas; pulsa una para verla nodo a nodo."
        actions={
          <span className="inline-flex items-center gap-2 text-[14px] text-ink-2" role="status">
            <span className={`size-2 rounded-full ${connected ? 'bg-ok' : 'bg-ink-3'}`} /> {connected ? 'En vivo' : 'Reconectando…'}
          </span>
        }
      />
      <div className="px-5 md:px-10 space-y-4">
        {error && <Notice>{error}</Notice>}
        <div className="flex flex-wrap gap-3">
          <select className="input max-w-[240px]" value={instance} onChange={(e) => setInstance(e.target.value)} aria-label="Filtrar por cliente">
            <option value="">Todos los clientes</option>
            {instances.map((i) => <option key={i.id} value={i.id}>{i.client}</option>)}
          </select>
          <select className="input max-w-[200px]" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filtrar por estado">
            <option value="">Todos los estados</option>
            <option value="success">Correctas</option>
            <option value="error">Con error</option>
            <option value="running">En curso</option>
            <option value="waiting">Esperando</option>
          </select>
        </div>
        <div className="panel overflow-x-auto">
          {rows === null ? (
            <Empty title="Cargando…" />
          ) : rows.length === 0 ? (
            <Empty title="Sin ejecuciones con estos filtros" />
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Inicio</th>
                  <th>Workflow</th>
                  <th>Estado</th>
                  <th className="hidden sm:table-cell">Duración</th>
                  <th className="hidden md:table-cell">Origen</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr
                    key={`${r.instance_id}-${r.id}`}
                    className={`hover:bg-sunken cursor-pointer ${r.fresh ? 'animate-[fresh_2.4s_ease-out]' : ''}`}
                    onClick={() => go(`workflows/${r.instance_id}/${r.workflow_id}?exec=${r.id}`)}
                  >
                    <td className="whitespace-nowrap text-ink-2 tabular-nums">{r.started_at ? dateTime(r.started_at) : '—'}</td>
                    <td>
                      <div className="font-medium">{r.workflow_name}</div>
                      <div className="text-[13px] text-ink-3">{r.client}</div>
                    </td>
                    <td><ExecStatus status={r.status} /></td>
                    <td className="hidden sm:table-cell tabular-nums">{duration(r.ms)}</td>
                    <td className="hidden md:table-cell text-ink-2">{MODE_LABEL[r.mode ?? ''] ?? r.mode}</td>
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
