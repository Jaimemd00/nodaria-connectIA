import {
  addEdge,
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
} from '@xyflow/react';
import { ArrowLeft, Save } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { roleAtLeast, type LiveEvent, type NodeKind, type WorkflowGraph } from '@nodaria/connect-shared';
import { Inspector } from '../components/Inspector';
import { nodeTypes, type FlowNodeType } from '../components/nodes/FlowNode';
import { KINDS, PALETTE, type NodeStatus } from '../components/nodes/kinds';
import { edgeTypes, type PulseEdgeType } from '../components/nodes/PulseEdge';
import { RunConsole, type LogLine, type RunRow } from '../components/RunConsole';
import { Notice } from '../components/ui';
import { api, ApiError, useAuth, type McpServer, type Tool } from '../lib/api';
import { onLive } from '../lib/live';

interface WorkflowResponse {
  id: string;
  name: string;
  current_version: number;
  graph: WorkflowGraph;
}

const EDGE_DEFAULTS = { type: 'pulse' as const, markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: 'var(--c-ink-3)' } };
const RUNTIME_KEYS = ['status', 'preview', 'error', 'subtitle'];

export default function FlowEditor({ id }: { id: string }) {
  return (
    <ReactFlowProvider>
      <Editor id={id} />
    </ReactFlowProvider>
  );
}

function Editor({ id }: { id: string }) {
  const session = useAuth((s) => s.session)!;
  const canEdit = roleAtLeast(session.role, 'editor');
  const flow = useReactFlow<FlowNodeType, PulseEdgeType>();
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNodeType>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<PulseEdgeType>([]);
  const [name, setName] = useState('');
  const [version, setVersion] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [servers, setServers] = useState<McpServer[]>([]);
  const [tools, setTools] = useState<Tool[]>([]);
  const [message, setMessage] = useState<{ tone: 'error' | 'ok'; text: string } | null>(null);
  const [log, setLog] = useState<LogLine[]>([]);
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [running, setRunning] = useState(false);
  const [approval, setApproval] = useState<{ runId: string; nodeLabel: string; tool: string; reason: string } | null>(null);
  const runIds = useRef(new Set<string>());
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;

  // ---------- carga ----------
  const describe = useCallback(
    (type: NodeKind, data: Record<string, unknown>): string => {
      if (type === 'mcp_tool') {
        const s = servers.find((x) => x.id === data.serverId);
        return data.tool ? `${data.tool} · ${s?.name ?? 'servidor'}` : 'Sin herramienta elegida';
      }
      if (type === 'agent') return (data.model as string) || 'Modelo por defecto';
      if (type === 'condition') {
        const op = data.operator === 'equals' ? 'es igual a' : data.operator === 'not_empty' ? 'no está vacío' : 'contiene';
        return `Si ${op}${data.operator === 'not_empty' ? '' : ` “${data.compare ?? ''}”`}`;
      }
      if (type === 'trigger') return 'Manual';
      return 'Resultado del flujo';
    },
    [servers],
  );

  const loadRuns = useCallback(() => api<{ runs: RunRow[] }>('GET', `/v1/workflows/${id}/runs`).then((r) => setRuns(r.runs)), [id]);

  useEffect(() => {
    Promise.all([
      api<WorkflowResponse>('GET', `/v1/workflows/${id}`),
      api<{ servers: McpServer[] }>('GET', '/v1/servers'),
      api<{ tools: Tool[] }>('GET', '/v1/tools'),
    ])
      .then(([wf, s, t]) => {
        setName(wf.name);
        setVersion(wf.current_version);
        setServers(s.servers);
        setTools(t.tools);
        setNodes(wf.graph.nodes.map((n) => ({ id: n.id, type: n.type, position: n.position, data: { ...n.data } })));
        setEdges(wf.graph.edges.map((e) => ({ ...e, ...EDGE_DEFAULTS, sourceHandle: e.sourceHandle ?? undefined, data: {} })));
        requestAnimationFrame(() => requestAnimationFrame(() => flow.fitView({ padding: 0.15, maxZoom: 1.1, minZoom: window.innerWidth < 768 ? 0.5 : 0.3 })));
      })
      .catch((e) => setMessage({ tone: 'error', text: e.message }));
    loadRuns();
  }, [id]);

  // subtítulos derivados (no se guardan)
  useEffect(() => {
    setNodes((ns) =>
      ns.map((n) => {
        const subtitle = describe(n.type as NodeKind, n.data);
        return n.data.subtitle === subtitle ? n : { ...n, data: { ...n.data, subtitle } };
      }),
    );
  }, [describe, nodes.map((n) => JSON.stringify([n.data.tool, n.data.serverId, n.data.operator, n.data.compare, n.data.model])).join()]);

  // ---------- edición ----------
  const patchNode = (nodeId: string, patch: Record<string, unknown>) => {
    setNodes((ns) => ns.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, ...patch } } : n)));
    setDirty(true);
  };
  const paintNodes = (fn: (n: FlowNodeType) => Partial<Record<string, unknown>> | null) =>
    setNodes((ns) => ns.map((n) => {
      const p = fn(n);
      return p ? { ...n, data: { ...n.data, ...p } } : n;
    }));

  const onConnect = useCallback(
    (c: Connection) => {
      setEdges((es) => addEdge({ ...c, ...EDGE_DEFAULTS, id: `e-${c.source}-${c.sourceHandle ?? 'out'}-${c.target}`, data: {} }, es));
      setDirty(true);
    },
    [setEdges],
  );

  const newId = (kind: NodeKind) => {
    const base = kind === 'mcp_tool' ? 'herramienta' : kind === 'agent' ? 'agente' : kind === 'condition' ? 'condicion' : kind === 'output' ? 'salida' : 'inicio';
    let i = 1;
    while (nodesRef.current.some((n) => n.id === `${base}_${i}`)) i++;
    return `${base}_${i}`;
  };

  const addNode = (kind: NodeKind, position?: { x: number; y: number }) => {
    const pos =
      position ??
      flow.screenToFlowPosition({ x: window.innerWidth / 2 - 116, y: window.innerHeight / 2 - 80 });
    const node: FlowNodeType = { id: newId(kind), type: kind, position: pos, data: { ...KINDS[kind].defaults } };
    setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), { ...node, selected: true }]);
    setSelectedId(node.id);
    setDirty(true);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    const kind = e.dataTransfer.getData('application/x-connect-node') as NodeKind;
    if (!kind || !KINDS[kind]) return;
    addNode(kind, flow.screenToFlowPosition({ x: e.clientX - 116, y: e.clientY - 30 }));
  };

  const toGraph = (): WorkflowGraph => ({
    nodes: nodes.map((n) => ({
      id: n.id,
      type: n.type as NodeKind,
      position: { x: Math.round(n.position.x), y: Math.round(n.position.y) },
      data: Object.fromEntries(Object.entries(n.data).filter(([k]) => !RUNTIME_KEYS.includes(k))),
    })),
    edges: edges.map((e) => ({ id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? null })),
  });

  const save = async (): Promise<boolean> => {
    setMessage(null);
    paintNodes((n) => (n.data.status === 'issue' ? { status: 'idle', error: undefined } : null));
    try {
      const r = await api<{ version: number }>('PUT', `/v1/workflows/${id}`, { name, graph: toGraph() });
      setVersion(r.version);
      setDirty(false);
      setMessage({ tone: 'ok', text: `Guardado como versión ${r.version}` });
      setTimeout(() => setMessage((m) => (m?.tone === 'ok' ? null : m)), 2500);
      return true;
    } catch (err) {
      showIssues(err);
      return false;
    }
  };

  const showIssues = (err: unknown) => {
    const issues = ((err as ApiError).data?.issues as { nodeId?: string; message: string }[]) ?? [];
    paintNodes((n) => {
      const issue = issues.find((i) => i.nodeId === n.id);
      return issue ? { status: 'issue', error: issue.message } : null;
    });
    setMessage({ tone: 'error', text: (err as Error).message });
  };

  // ---------- ejecución en vivo ----------
  const labelOf = (nodeId: string) => (nodesRef.current.find((n) => n.id === nodeId)?.data.label as string) || nodeId;
  const push = (line: Omit<LogLine, 'at'> & { at?: string }) => setLog((l) => [...l.slice(-300), { at: line.at ?? new Date().toISOString(), ...line }]);

  useEffect(
    () =>
      onLive((e: LiveEvent) => {
        if (e.type === 'run.started') {
          if (e.workflowId !== id) return;
          runIds.current.add(e.runId);
          setRunning(true);
          setApproval(null);
          paintNodes(() => ({ status: 'idle' as NodeStatus, preview: undefined, error: undefined }));
          setEdges((es) => es.map((x) => ({ ...x, data: { pulse: 0, taken: false } })));
          setLog([]);
          push({ at: e.at, tone: 'info', text: 'Ejecución iniciada' });
          return;
        }
        if (!('runId' in e) || !runIds.current.has(e.runId)) return;
        switch (e.type) {
          case 'step.started':
            paintNodes((n) => (n.id === e.nodeId ? { status: 'running', preview: undefined, error: undefined } : null));
            push({ at: e.at, tone: 'run', text: `${labelOf(e.nodeId)}: empieza` });
            break;
          case 'tool.called':
            push({ at: e.at, tone: 'info', text: `${labelOf(e.nodeId)}: Shield autoriza y llama a ${e.tool}` });
            break;
          case 'tool.result':
            push({ at: e.at, tone: 'info', text: `${labelOf(e.nodeId)}: respuesta en ${e.ms} ms` });
            break;
          case 'step.finished':
            paintNodes((n) => (n.id === e.nodeId ? { status: 'ok', preview: e.preview } : null));
            setEdges((es) =>
              es.map((x) => (e.edgeIds?.includes(x.id) ? { ...x, data: { pulse: (x.data?.pulse ?? 0) + 1, taken: true } } : x)),
            );
            push({ at: e.at, tone: 'ok', text: `${labelOf(e.nodeId)}: ${e.preview ? e.preview.slice(0, 140) : 'completado'}` });
            break;
          case 'step.failed':
            paintNodes((n) => (n.id === e.nodeId ? { status: 'error', error: e.error } : null));
            push({ at: e.at, tone: 'error', text: `${labelOf(e.nodeId)}: ${e.error}` });
            break;
          case 'approval.requested':
            paintNodes((n) => (n.id === e.nodeId ? { status: 'waiting', preview: `${e.tool} necesita aprobación` } : null));
            setApproval({ runId: e.runId, nodeLabel: labelOf(e.nodeId), tool: e.tool, reason: e.reason });
            push({ at: e.at, tone: 'wait', text: `${labelOf(e.nodeId)}: esperando aprobación para ${e.tool}` });
            break;
          case 'run.finished':
            setRunning(false);
            if (e.status !== 'paused') setApproval(null);
            push({
              at: e.at,
              tone: e.status === 'ok' ? 'ok' : e.status === 'paused' ? 'wait' : 'error',
              text:
                e.status === 'ok'
                  ? `Terminado en ${(e.ms / 1000).toFixed(1)} s · ${e.output ?? ''}`
                  : e.status === 'paused'
                    ? 'En pausa hasta que alguien apruebe'
                    : `Terminado con error: ${e.output ?? ''}`,
            });
            loadRuns();
            break;
        }
      }),
    [id],
  );

  const run = async (input: string) => {
    if (dirty && !(await save())) return;
    try {
      const r = await api<{ runId: string }>('POST', `/v1/workflows/${id}/runs`, { input });
      runIds.current.add(r.runId);
    } catch (err) {
      showIssues(err);
    }
  };

  const decide = async (approve: boolean) => {
    if (!approval) return;
    try {
      await api('POST', `/v1/runs/${approval.runId}/${approve ? 'approve' : 'reject'}`);
      push({ tone: approve ? 'ok' : 'error', text: approve ? `Aprobado por ${session.email}` : `Rechazado por ${session.email}` });
      setApproval(null);
      setRunning(approve);
    } catch (err) {
      setMessage({ tone: 'error', text: (err as Error).message });
    }
  };

  /** Pinta en el lienzo el resultado de una ejecución pasada. */
  const showRun = async (runId: string) => {
    const r = await api<{ steps: { node_id: string; status: NodeStatus; output: { text?: string } | null; error: string | null }[] }>('GET', `/v1/runs/${runId}`);
    paintNodes((n) => {
      const s = r.steps.find((x) => x.node_id === n.id);
      return s ? { status: s.status, preview: s.output?.text, error: s.error ?? undefined } : { status: 'idle', preview: undefined, error: undefined };
    });
    const visited = new Set(r.steps.filter((s) => s.status === 'ok').map((s) => s.node_id));
    setEdges((es) => es.map((x) => ({ ...x, data: { pulse: 0, taken: visited.has(x.source) && r.steps.some((s) => s.node_id === x.target) } })));
  };

  const selected = useMemo(() => nodes.find((n) => n.id === selectedId) ?? null, [nodes, selectedId]);

  return (
    <div className="flex flex-col h-full">
      <header className="flex items-center gap-2 md:gap-3 px-3 md:px-4 h-14 border-b border-line bg-surface shrink-0">
        <a href="#/flujos" className="btn btn-ghost px-2" aria-label="Volver a flujos">
          <ArrowLeft className="size-4" />
        </a>
        <input
          className="min-w-0 flex-1 md:flex-none md:w-[320px] bg-transparent text-[16px] font-semibold rounded-md px-2 h-9 hover:bg-sunken focus:bg-sunken focus:outline-none"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setDirty(true);
          }}
          aria-label="Nombre del flujo"
          disabled={!canEdit}
        />
        <span className="hidden sm:inline text-[13px] text-ink-3 tabular-nums">v{version}{dirty ? ' · cambios sin guardar' : ''}</span>
        <div className="flex-1 hidden md:block" />
        {message && <div className="hidden lg:block max-w-[420px] truncate"><Notice tone={message.tone}>{message.text}</Notice></div>}
        {canEdit && (
          <button className="btn btn-primary" onClick={save} disabled={!dirty}>
            <Save className="size-4" /> <span className="hidden sm:inline">Guardar</span>
          </button>
        )}
      </header>
      {message && <div className="lg:hidden px-3 pt-2 bg-canvas"><Notice tone={message.tone}>{message.text}</Notice></div>}

      <div className="relative flex-1 min-h-0" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={(c) => {
            onNodesChange(c);
            if (c.toArray().some((x) => x.type === 'position' || x.type === 'remove')) setDirty(true);
          }}
          onEdgesChange={(c) => {
            onEdgesChange(c);
            if (c.toArray().some((x) => x.type === 'remove')) setDirty(true);
          }}
          onConnect={onConnect}
          onSelectionChange={({ nodes: sel }) => setSelectedId(sel.length === 1 ? sel[0].id : null)}
          nodesDraggable={canEdit}
          nodesConnectable={canEdit}
          deleteKeyCode={canEdit ? ['Backspace', 'Delete'] : null}
          minZoom={0.3}
          maxZoom={1.75}
          fitView
          fitViewOptions={{ padding: 0.15, maxZoom: 1.1, minZoom: window.innerWidth < 768 ? 0.5 : 0.3 }}
          proOptions={{ hideAttribution: true }}
        >
          <Background variant={BackgroundVariant.Dots} gap={22} size={1.6} color="var(--c-grid)" />
          <Controls showInteractive={false} position="bottom-left" />
          <MiniMap className="hidden! md:block!" pannable zoomable maskColor="color-mix(in srgb, var(--c-canvas) 70%, transparent)" nodeColor={(n) => KINDS[n.type as NodeKind]?.color ?? '#888'} />
        </ReactFlow>

        {canEdit && (
          <div className="absolute left-3 top-3 z-10 panel p-1.5 flex md:flex-col gap-1 max-w-[calc(100%-24px)] overflow-x-auto" role="toolbar" aria-label="Añadir nodo">
            {PALETTE.filter((k) => k !== 'trigger' || !nodes.some((n) => n.type === 'trigger')).map((kind) => {
              const k = KINDS[kind];
              return (
                <button
                  key={kind}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData('application/x-connect-node', kind);
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                  onClick={() => addNode(kind)}
                  title={`${k.label}: ${k.hint}. Arrástralo al lienzo o pulsa para añadirlo.`}
                  className="flex items-center gap-2.5 rounded-md px-2.5 h-9 text-[13.5px] text-ink-2 hover:bg-sunken hover:text-ink whitespace-nowrap cursor-grab active:cursor-grabbing"
                >
                  <span className="grid place-items-center size-6 rounded text-white shrink-0" style={{ background: k.color }}>
                    <k.icon className="size-3.5" />
                  </span>
                  {k.label}
                </button>
              );
            })}
          </div>
        )}

        {selected && canEdit && (
          <Inspector
            key={selected.id}
            node={selected}
            servers={servers}
            tools={tools}
            onChange={(p) => patchNode(selected.id, p)}
            onDelete={() => {
              setNodes((ns) => ns.filter((n) => n.id !== selected.id));
              setEdges((es) => es.filter((e) => e.source !== selected.id && e.target !== selected.id));
              setSelectedId(null);
              setDirty(true);
            }}
            onClose={() => {
              setNodes((ns) => ns.map((n) => ({ ...n, selected: false })));
              setSelectedId(null);
            }}
          />
        )}
      </div>

      <RunConsole
        log={log}
        runs={runs}
        running={running}
        approval={approval}
        canApprove={roleAtLeast(session.role, 'admin')}
        onRun={run}
        onDecide={decide}
        onShowRun={showRun}
      />
    </div>
  );
}
