import { ValuePanel } from '../components/ValuePanel';
import { Background, BackgroundVariant, Controls, MarkerType, ReactFlow, ReactFlowProvider, useEdgesState, useNodesInitialized, useNodesState, useReactFlow } from '@xyflow/react';
import { ArrowLeft, ExternalLink, Play, RefreshCw, RotateCcw, Square } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { roleAtLeast, type ExecutionView, type ViewGraph } from '@nodaria/connect-shared';
import { nodeTypes, type FlowNodeType, type NodeState } from '../components/nodes/FlowNode';
import { edgeTypes, type PulseEdgeType } from '../components/nodes/PulseEdge';
import { ROLES } from '../components/nodes/roles';
import { ExecStatus, Notice, StatusDot } from '../components/ui';
import { api, ApiError, useAuth, type WorkflowDetail } from '../lib/api';
import { dateTime, duration, EXEC_LABEL, MODE_LABEL } from '../lib/format';
import { onLive } from '../lib/live';
import { hashQuery } from '../lib/router';

const SX = 1.12; // n8n coloca nodos de 100 px; los nuestros son más anchos
const SY = 1.1;
const STEP_MS = 420;
const reduceMotion = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export default function WorkflowView({ instanceId, workflowId }: { instanceId: string; workflowId: string }) {
  return (
    <ReactFlowProvider>
      <View instanceId={instanceId} workflowId={workflowId} />
    </ReactFlowProvider>
  );
}

function toFlow(graph: ViewGraph): { nodes: FlowNodeType[]; edges: PulseEdgeType[] } {
  const aiTargets = new Set(graph.edges.filter((e) => e.kind !== 'main').map((e) => e.target));
  return {
    nodes: graph.nodes.map((n) => ({
      id: n.id,
      type: 'n8n',
      position: { x: n.position.x * SX, y: n.position.y * SY },
      draggable: false,
      connectable: false,
      data: { label: n.label, detail: n.detail, role: n.role, outputs: n.outputs, disabled: n.disabled, hasAiInputs: aiTargets.has(n.id), state: 'idle' },
    })),
    edges: graph.edges.map((e) =>
      e.kind === 'main'
        ? { id: e.id, source: e.source, target: e.target, sourceHandle: `o${e.output}`, type: 'pulse', markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: 'var(--c-ink-3)' }, data: {} }
        : { id: e.id, source: e.source, target: e.target, sourceHandle: 'ai', targetHandle: 'ai', type: 'pulse', data: { ai: true } },
    ),
  };
}

function View({ instanceId, workflowId }: { instanceId: string; workflowId: string }) {
  const role = useAuth((s) => s.session!.role);
  const flow = useReactFlow<FlowNodeType, PulseEdgeType>();
  const [wf, setWf] = useState<WorkflowDetail | null>(null);
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNodeType>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<PulseEdgeType>([]);
  const [selected, setSelected] = useState<string | null>(hashQuery().get('exec'));
  const [view, setView] = useState<ExecutionView | null>(null);
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [follow, setFollow] = useState(true);
  const [msg, setMsg] = useState<{ tone: 'error' | 'ok'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const timers = useRef<number[]>([]);
  const poll = useRef<number | null>(null);
  const base = `/v1/n8n/workflows/${encodeURIComponent(instanceId)}/${encodeURIComponent(workflowId)}`;

  const load = useCallback(async () => {
    const d = await api<WorkflowDetail>('GET', base);
    setWf(d);
    return d;
  }, [base]);

  useEffect(() => {
    load()
      .then((d) => {
        const f = toFlow(d.graph);
        setNodes(f.nodes);
        setEdges(f.edges);
        if (!selected && d.executions[0]) setSelected(d.executions[0].id);
      })
      .catch((e) => setMsg({ tone: 'error', text: e.message }));
    return () => {
      timers.current.forEach(clearTimeout);
      if (poll.current) clearTimeout(poll.current);
    };
  }, [base]);

  // Encuadre cuando React Flow ya ha medido los nodos (antes, el cálculo sale corto).
  const initialized = useNodesInitialized();
  const canvas = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!initialized || !canvas.current) return;
    const fit = () => flow.fitView({ padding: '6%', maxZoom: 1.1, minZoom: window.innerWidth < 768 ? 0.5 : 0.25 });
    const t = window.setTimeout(fit, 60);
    // Si el contenedor cambia de tamaño (panel lateral, giro del móvil), se vuelve a encuadrar.
    const ro = new ResizeObserver(() => fit());
    ro.observe(canvas.current);
    return () => {
      clearTimeout(t);
      ro.disconnect();
    };
  }, [initialized]);

  // ---------- pintar una ejecución, con o sin animación ----------
  const paint = useCallback(
    (v: ExecutionView, animate: boolean) => {
      timers.current.forEach(clearTimeout);
      timers.current = [];
      const final = (id: string): NodeState => (v.nodes[id] ? v.nodes[id].status : 'unused');
      const setState = (ids: Set<string> | null, finished: boolean) =>
        setNodes((ns) =>
          ns.map((n) => {
            const s = v.nodes[n.id];
            const reached = !ids || ids.has(n.id);
            const state: NodeState = reached ? final(n.id) : finished ? 'unused' : 'idle';
            return { ...n, data: { ...n.data, state, ms: reached ? s?.ms : undefined, items: reached ? s?.items : undefined, error: reached ? s?.error : undefined } };
          }),
        );
      const taken = new Set(v.edgesTaken);
      if (!animate || reduceMotion) {
        setState(null, true);
        setEdges((es) => es.map((e) => ({ ...e, data: { ...e.data, pulse: 0, taken: taken.has(e.id) } })));
        return;
      }
      const order = Object.entries(v.nodes)
        .sort(([, a], [, b]) => (a.startedAt ?? Number.MAX_SAFE_INTEGER) - (b.startedAt ?? Number.MAX_SAFE_INTEGER))
        .map(([id]) => id);
      const shown = new Set<string>();
      setState(shown, false);
      setEdges((es) => es.map((e) => ({ ...e, data: { ...e.data, pulse: 0, taken: false } })));
      order.forEach((id, i) => {
        timers.current.push(
          window.setTimeout(() => {
            shown.add(id);
            setState(new Set(shown), false);
            setEdges((es) =>
              es.map((e) =>
                taken.has(e.id) && (e.source === id || (e.data?.ai && e.target === id))
                  ? { ...e, data: { ...e.data, pulse: (e.data?.pulse ?? 0) + 1, taken: true } }
                  : e,
              ),
            );
          }, i * STEP_MS),
        );
      });
      timers.current.push(window.setTimeout(() => setState(null, true), order.length * STEP_MS));
    },
    [setNodes, setEdges],
  );

  const fetchExec = useCallback(
    async (execId: string, animate: boolean) => {
      if (poll.current) clearTimeout(poll.current);
      try {
        const v = await api<ExecutionView>('GET', `/v1/n8n/executions/${encodeURIComponent(instanceId)}/${encodeURIComponent(execId)}`);
        setView(v);
        const live = v.status === 'running' || v.status === 'waiting' || v.status === 'new';
        paint(v, animate && !live);
        // Mientras sigue en marcha, se lee cada 1,5 s (n8n debe guardar el progreso: EXECUTIONS_DATA_SAVE_ON_PROGRESS=true).
        if (live) poll.current = window.setTimeout(() => fetchExec(execId, true), 1500);
      } catch (err) {
        setMsg({ tone: 'error', text: (err as Error).message });
      }
    },
    [instanceId, paint],
  );

  useEffect(() => {
    if (selected && nodes.length) fetchExec(selected, true);
  }, [selected, nodes.length > 0]);

  // ---------- en vivo ----------
  useEffect(
    () =>
      onLive((e) => {
        if (e.type === 'execution.updated' && e.instanceId === instanceId && e.workflowId === workflowId) {
          load();
          if (follow && (e.isNew || e.executionId === selected)) {
            if (e.executionId === selected) fetchExec(e.executionId, true);
            else setSelected(e.executionId);
          }
        }
        if (e.type === 'workflows.synced' && e.instanceId === instanceId) load();
      }),
    [instanceId, workflowId, follow, selected, load, fetchExec],
  );

  // ---------- acciones ----------
  const act = async (path: string, done: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<{ pending?: boolean }>('POST', path);
      // Si hace falta aprobación, la petición queda en Aprobaciones y se avisa a los administradores.
      setMsg({ tone: 'ok', text: r.pending ? 'Pedida la aprobación de un administrador. Te avisaremos aquí cuando decida.' : done });
      await load();
    } catch (err) {
      setMsg({ tone: 'error', text: (err as ApiError).message });
    } finally {
      setBusy(false);
    }
  };

  const node = useMemo(() => (nodeId ? wf?.graph.nodes.find((n) => n.id === nodeId) : null), [nodeId, wf]);
  const canAct = roleAtLeast(role, 'operator');

  if (!wf) {
    return <div className="p-10">{msg ? <Notice>{msg.text}</Notice> : <p className="text-ink-3">Cargando workflow…</p>}</div>;
  }

  return (
    <div className="flex flex-col h-full">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 md:px-4 py-2.5 border-b border-line bg-surface shrink-0">
        <a href="#/workflows" className="btn btn-ghost px-2" aria-label="Volver a workflows">
          <ArrowLeft className="size-4" />
        </a>
        <div className="min-w-0 flex-1">
          <h1 className="text-[16px] font-semibold truncate">{wf.name}</h1>
          <div className="text-[12.5px] text-ink-3 truncate">
            {wf.client} · {wf.instance_name} · {wf.triggers.join(', ') || 'Sin disparador'}
          </div>
        </div>
        {canAct && (
          <label className="inline-flex items-center gap-2 text-[14px] cursor-pointer select-none" title="Activa o desactiva el workflow en n8n">
            <span className={wf.active ? 'text-ok font-medium' : 'text-ink-2'}>{wf.active ? 'Activo' : 'Inactivo'}</span>
            <button
              role="switch"
              aria-checked={wf.active}
              aria-label={wf.active ? 'Desactivar en n8n' : 'Activar en n8n'}
              disabled={busy}
              onClick={() => act(`${base}/${wf.active ? 'deactivate' : 'activate'}`, wf.active ? 'Workflow desactivado en n8n' : 'Workflow activado en n8n')}
              className={`relative h-6 w-11 rounded-full transition-colors ${wf.active ? 'bg-ok' : 'bg-line'} disabled:opacity-50`}
            >
              <span className={`absolute left-0 top-0.5 size-5 rounded-full bg-surface shadow-sm transition-transform ${wf.active ? 'translate-x-[22px]' : 'translate-x-0.5'}`} />
            </button>
          </label>
        )}
        <button className="btn btn-ghost px-2" onClick={() => act(`/v1/instances/${instanceId}/sync`, 'Sincronizado con n8n')} disabled={busy} aria-label="Sincronizar ahora" title="Sincronizar ahora">
          <RefreshCw className={`size-4 ${busy ? 'animate-spin' : ''}`} />
        </button>
        <a className="btn btn-line" href={wf.editor_url} target="_blank" rel="noreferrer">
          <ExternalLink className="size-4" /> <span className="hidden sm:inline">Abrir en n8n</span>
        </a>
      </header>
      {msg && <div className="px-3 pt-2 bg-canvas"><Notice tone={msg.tone}>{msg.text}</Notice></div>}

      <div className="flex-1 min-h-0 flex flex-col md:flex-row">
        <div ref={canvas} className="relative flex-1 min-h-[55vh] md:min-h-0">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeClick={(_, n) => setNodeId(n.id)}
            onPaneClick={() => setNodeId(null)}
            nodesDraggable={false}
            nodesConnectable={false}
            edgesFocusable={false}
            deleteKeyCode={null}
            minZoom={0.25}
            maxZoom={1.75}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={22} size={1.6} color="var(--c-grid)" />
            <Controls showInteractive={false} position="bottom-left" />
          </ReactFlow>
          <p className="absolute right-3 bottom-3 text-[12px] text-ink-3 bg-canvas/80 px-2 py-1 rounded">Solo lectura · se edita en n8n</p>
        </div>

        <aside className="md:w-[360px] shrink-0 border-t md:border-t-0 md:border-l border-line bg-surface flex flex-col min-h-0" aria-label="Ejecuciones">
          {view && (
            <section className="p-4 border-b border-line space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-semibold">Ejecución {view.id}</h2>
                <ExecStatus status={view.status} />
              </div>
              <p className="text-[13px] text-ink-2">
                {view.startedAt ? dateTime(view.startedAt) : '—'} · {duration(view.ms)} · {MODE_LABEL[view.mode ?? ''] ?? view.mode}
              </p>
              {view.error && (
                <div className="rounded-md border border-err/40 px-3 py-2 text-[13px]">
                  <span className="font-medium text-err">{view.failedNode ?? 'Error'}:</span> {view.error}
                </div>
              )}
              <div className="flex flex-wrap gap-2 pt-1">
                <button className="btn btn-line h-8" onClick={() => paint(view, true)}>
                  <Play className="size-3.5" /> Repetir animación
                </button>
                {canAct && (view.status === 'error' || view.status === 'crashed') && (
                  <button className="btn btn-primary h-8" disabled={busy} onClick={() => act(`/v1/n8n/executions/${instanceId}/${view.id}/retry`, 'Reintento lanzado en n8n')}>
                    <RotateCcw className="size-3.5" /> Reintentar
                  </button>
                )}
                {canAct && (view.status === 'running' || view.status === 'waiting') && (
                  <button className="btn btn-line h-8 text-err" disabled={busy} onClick={() => act(`/v1/n8n/executions/${instanceId}/${view.id}/stop`, 'Ejecución detenida')}>
                    <Square className="size-3.5" /> Parar
                  </button>
                )}
              </div>
            </section>
          )}

          {node && (
            <section className="p-4 border-b border-line text-[13.5px] space-y-1">
              <div className="flex items-center justify-between">
                <h2 className="font-semibold truncate">{node.label}</h2>
                <button className="text-[13px] text-ink-3 hover:text-ink" onClick={() => setNodeId(null)}>Cerrar</button>
              </div>
              <p className="text-ink-2">{ROLES[node.role].label} · <span className="code">{node.n8nType.split('.').pop()}</span></p>
              {node.detail !== ROLES[node.role].label && <p className="text-ink-2">{node.detail}</p>}
              {view?.nodes[node.id] ? (
                <p>
                  En esta ejecución: <span className="font-medium">{EXEC_LABEL[view.nodes[node.id].status] ?? view.nodes[node.id].status}</span>, {duration(view.nodes[node.id].ms)}
                  {view.nodes[node.id].items.length > 1 && ` · salidas: ${view.nodes[node.id].items.join(' / ')}`}
                </p>
              ) : (
                view && <p className="text-ink-3">No se ejecutó en esta ejecución.</p>
              )}
            </section>
          )}

          {!view && !node && <ValuePanel instanceId={instanceId} workflowId={workflowId} />}

          <div className="flex items-center justify-between px-4 pt-3 pb-2">
            <h2 className="font-semibold">Ejecuciones recientes</h2>
            <label className="inline-flex items-center gap-2 text-[13px] text-ink-2 cursor-pointer">
              <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} className="accent-[var(--c-cobalt)]" />
              Seguir en vivo
            </label>
          </div>
          <ol className="flex-1 overflow-y-auto px-2 pb-3 min-h-[160px]">
            {wf.executions.length === 0 && <li className="px-2 py-3 text-ink-3 text-[14px]">Este workflow aún no se ha ejecutado en n8n.</li>}
            {wf.executions.map((x) => (
              <li key={x.id}>
                <button
                  onClick={() => setSelected(x.id)}
                  aria-current={selected === x.id}
                  className={`w-full flex items-center gap-3 rounded-md px-2.5 py-2 text-left text-[13.5px] ${selected === x.id ? 'bg-cobalt-soft' : 'hover:bg-sunken'}`}
                >
                  <StatusDot status={x.status} pulse />
                  <span className="tabular-nums text-ink-2 w-[118px] shrink-0">{x.started_at ? dateTime(x.started_at) : '—'}</span>
                  <span className="flex-1 truncate">{EXEC_LABEL[x.status] ?? x.status}</span>
                  <span className="tabular-nums text-ink-3">{duration(x.ms)}</span>
                </button>
              </li>
            ))}
          </ol>

          {(wf.agents.length > 0 || wf.mcp.exposes.length > 0) && (
            <section className="p-4 border-t border-line text-[13.5px] space-y-3">
              {wf.agents.map((a) => (
                <div key={a.node}>
                  <h3 className="font-medium">{a.node}</h3>
                  <p className="text-ink-2">Modelo: {a.model ?? 'sin modelo'} · Memoria: {a.memory ? 'sí' : 'no'}</p>
                  <div className="flex flex-wrap gap-1.5 mt-1">
                    {a.tools.map((t) => (
                      <span key={t.node} className="rounded-full border border-line px-2 py-0.5 text-[12px]">
                        {t.kind === 'mcp' ? 'MCP · ' : ''}
                        {t.node}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
              {wf.mcp.exposes.map((m) => (
                <p key={m.node} className="text-ink-2">
                  Expone por MCP en <span className="code">/{m.path}</span>: {m.tools.join(', ') || 'sin herramientas'}
                </p>
              ))}
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
