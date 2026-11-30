/**
 * Lectura de workflows y ejecuciones de n8n.
 *
 * Connect IA nunca edita ni ejecuta workflows: los lee de cada instancia de n8n y los
 * convierte a un grafo para dibujarlos, detectar agentes IA y servidores MCP, y pintar
 * sobre el lienzo cómo fue cada ejecución.
 *
 * Privacidad: de los nodos solo se conserva una lista blanca de parámetros que no
 * pueden contener secretos ni datos de clientes (ruta de un webhook, modelo, endpoint MCP…).
 * De las ejecuciones se guardan estados, tiempos y número de elementos, nunca su contenido.
 */

// ---------- tipos de n8n (lo que devuelve su API pública) ----------
export interface N8nNode {
  id?: string;
  name: string;
  type: string;
  typeVersion?: number;
  position: [number, number];
  disabled?: boolean;
  parameters?: Record<string, unknown>;
}
type N8nConnTarget = { node: string; type: string; index: number };
export type N8nConnections = Record<string, Record<string, (N8nConnTarget[] | null)[]>>;
export interface N8nWorkflow {
  id: string;
  name: string;
  active: boolean;
  isArchived?: boolean;
  nodes: N8nNode[];
  connections: N8nConnections;
  tags?: { id?: string; name: string }[];
  updatedAt?: string;
}
interface N8nRun {
  startTime?: number;
  executionTime?: number;
  executionStatus?: string;
  error?: { message?: string };
  data?: { main?: (unknown[] | null)[] };
}
export interface N8nExecution {
  id: string;
  workflowId: string;
  status: string;
  mode?: string;
  startedAt?: string | null;
  stoppedAt?: string | null;
  retryOf?: string | null;
  data?: { resultData?: { runData?: Record<string, N8nRun[]>; error?: { message?: string; node?: { name?: string } }; lastNodeExecuted?: string } };
}

// ---------- grafo para el lienzo ----------
export const NODE_ROLES = ['trigger', 'agent', 'model', 'memory', 'tool', 'mcp_client', 'mcp_server', 'logic', 'action', 'error'] as const;
export type NodeRole = (typeof NODE_ROLES)[number];

export interface ViewNode {
  id: string; // el nombre del nodo en n8n (único dentro del workflow)
  role: NodeRole;
  n8nType: string;
  label: string;
  detail: string;
  position: { x: number; y: number };
  disabled: boolean;
  outputs: number;
}
export interface ViewEdge {
  id: string;
  source: string;
  target: string;
  /** Índice de salida en n8n (0 = principal / "true", 1 = "false"…). */
  output: number;
  /** main = flujo de datos; ai_* = conexión de un subnodo (modelo, memoria, herramienta) a un agente. */
  kind: string;
}
export interface ViewGraph {
  nodes: ViewNode[];
  edges: ViewEdge[];
}

export interface AgentInfo {
  node: string;
  model: string | null;
  memory: string | null;
  tools: { node: string; kind: 'mcp' | 'tool'; endpoint?: string }[];
}
export interface McpInfo {
  /** Nodos MCP Server Trigger: este workflow expone herramientas por MCP. */
  exposes: { node: string; path: string | null; tools: string[] }[];
  /** Endpoints MCP que consumen los agentes de este workflow. */
  consumes: string[];
}

const short = (t: string) => t.replace(/^@n8n\/n8n-nodes-langchain\./, '').replace(/^n8n-nodes-base\./, '');

export function roleOf(type: string): NodeRole {
  const t = short(type);
  if (t === 'mcpTrigger') return 'mcp_server';
  if (t === 'mcpClientTool' || t === 'mcpClient') return 'mcp_client';
  if (t === 'agent' || t === 'agentTool' || t.startsWith('chainLlm') || t === 'openAiAssistant') return 'agent';
  if (t.startsWith('lmChat') || t.startsWith('lm')) return 'model';
  if (t.startsWith('memory')) return 'memory';
  if (t.startsWith('tool') || t.endsWith('Tool')) return 'tool';
  if (/trigger$/i.test(t) || t === 'webhook' || t === 'formTrigger' || t === 'chatTrigger') return 'trigger';
  if (['if', 'switch', 'merge', 'filter', 'splitInBatches', 'wait', 'noOp'].includes(t)) return 'logic';
  if (t === 'stopAndError') return 'error';
  return 'action';
}

const TYPE_LABEL: Record<string, string> = {
  webhook: 'Webhook',
  scheduleTrigger: 'Programado',
  manualTrigger: 'Manual',
  chatTrigger: 'Chat',
  formTrigger: 'Formulario',
  errorTrigger: 'Si falla otro workflow',
  httpRequest: 'Petición HTTP',
  set: 'Editar campos',
  if: 'Condición',
  switch: 'Selector',
  merge: 'Unir',
  noOp: 'Sin acción',
  code: 'Código',
  stopAndError: 'Parar con error',
  agent: 'Agente IA',
  mcpTrigger: 'Servidor MCP',
  mcpClientTool: 'Cliente MCP',
  memoryBufferWindow: 'Memoria',
};

/** Detalle legible y seguro de un nodo: solo de parámetros de la lista blanca. */
function detailOf(n: N8nNode): string {
  const t = short(n.type);
  const p = n.parameters ?? {};
  if (t === 'webhook') return `${String(p.httpMethod ?? 'GET')} /${String(p.path ?? '')}`;
  if (t === 'mcpTrigger') return `Expone MCP en /${String(p.path ?? '')}`;
  if (t === 'mcpClientTool') return safeHost(p.endpointUrl) ?? 'Cliente MCP';
  if (t === 'httpRequest') return safeHost(p.url) ?? 'Petición HTTP';
  const model = (p.model as { value?: unknown } | string | undefined) ?? undefined;
  if (roleOf(n.type) === 'model' && model) return String(typeof model === 'object' ? model.value ?? '' : model);
  return TYPE_LABEL[t] ?? t.replace(/([a-z])([A-Z])/g, '$1 $2');
}

/** Solo el host: una URL puede llevar tokens en la query. Ignora expresiones de n8n. */
function safeHost(u: unknown): string | null {
  if (typeof u !== 'string' || u.startsWith('=')) return null;
  try {
    return new URL(u).host;
  } catch {
    return null;
  }
}

function safeEndpoint(u: unknown): string | undefined {
  if (typeof u !== 'string' || u.startsWith('=')) return undefined;
  try {
    const url = new URL(u);
    return `${url.origin}${url.pathname}`;
  } catch {
    return undefined;
  }
}

export function toViewGraph(wf: Pick<N8nWorkflow, 'nodes' | 'connections'>): ViewGraph {
  const outputsBy = new Map<string, number>();
  const edges: ViewEdge[] = [];
  for (const [source, byKind] of Object.entries(wf.connections ?? {})) {
    for (const [kind, outputs] of Object.entries(byKind ?? {})) {
      (outputs ?? []).forEach((targets, output) => {
        if (kind === 'main') outputsBy.set(source, Math.max(outputsBy.get(source) ?? 1, output + 1));
        for (const t of targets ?? []) {
          edges.push({ id: `${source}|${kind}|${output}|${t.node}|${t.index}`, source, target: t.node, output, kind });
        }
      });
    }
  }
  const nodes: ViewNode[] = (wf.nodes ?? [])
    .filter((n) => short(n.type) !== 'stickyNote')
    .map((n) => {
      const t = short(n.type);
      const declared = t === 'if' ? 2 : t === 'switch' ? Math.max(outputsBy.get(n.name) ?? 1, 2) : outputsBy.get(n.name) ?? 1;
      return {
        id: n.name,
        role: roleOf(n.type),
        n8nType: n.type,
        label: n.name,
        detail: detailOf(n),
        position: { x: n.position?.[0] ?? 0, y: n.position?.[1] ?? 0 },
        disabled: Boolean(n.disabled),
        outputs: declared,
      };
    });
  const names = new Set(nodes.map((n) => n.id));
  return { nodes, edges: edges.filter((e) => names.has(e.source) && names.has(e.target)) };
}

export function describeAgents(wf: Pick<N8nWorkflow, 'nodes' | 'connections'>): AgentInfo[] {
  const byName = new Map(wf.nodes.map((n) => [n.name, n]));
  const agents = wf.nodes.filter((n) => roleOf(n.type) === 'agent');
  return agents.map((a) => {
    const info: AgentInfo = { node: a.name, model: null, memory: null, tools: [] };
    for (const [source, byKind] of Object.entries(wf.connections ?? {})) {
      for (const [kind, outputs] of Object.entries(byKind ?? {})) {
        if (!kind.startsWith('ai_')) continue;
        if (!(outputs ?? []).some((ts) => (ts ?? []).some((t) => t.node === a.name))) continue;
        const src = byName.get(source);
        if (!src) continue;
        if (kind === 'ai_languageModel') info.model = detailOf(src);
        else if (kind === 'ai_memory') info.memory = source;
        else if (kind === 'ai_tool') {
          const mcp = roleOf(src.type) === 'mcp_client';
          info.tools.push({ node: source, kind: mcp ? 'mcp' : 'tool', endpoint: mcp ? safeEndpoint(src.parameters?.endpointUrl) : undefined });
        }
      }
    }
    return info;
  });
}

export function describeMcp(wf: Pick<N8nWorkflow, 'nodes' | 'connections'>): McpInfo {
  const exposes = wf.nodes
    .filter((n) => roleOf(n.type) === 'mcp_server')
    .map((n) => ({
      node: n.name,
      path: typeof n.parameters?.path === 'string' ? n.parameters.path : null,
      tools: Object.entries(wf.connections ?? {})
        .filter(([, byKind]) => (byKind.ai_tool ?? []).some((ts) => (ts ?? []).some((t) => t.node === n.name)))
        .map(([src]) => src),
    }));
  const consumes = [
    ...new Set(
      wf.nodes
        .filter((n) => roleOf(n.type) === 'mcp_client')
        .map((n) => safeEndpoint(n.parameters?.endpointUrl))
        .filter((x): x is string => Boolean(x)),
    ),
  ];
  return { exposes, consumes };
}

export function triggerTypes(wf: Pick<N8nWorkflow, 'nodes'>): string[] {
  return [...new Set(wf.nodes.filter((n) => ['trigger', 'mcp_server'].includes(roleOf(n.type))).map((n) => TYPE_LABEL[short(n.type)] ?? short(n.type)))];
}

// ---------- estado de una ejecución sobre el grafo ----------
export type NodeRunStatus = 'success' | 'error' | 'running' | 'waiting' | 'skipped';
export interface NodeRunState {
  status: NodeRunStatus;
  ms: number | null;
  startedAt: number | null;
  /** Elementos que salieron por cada salida. */
  items: number[];
  error?: string;
}
export interface ExecutionView {
  id: string;
  workflowId: string;
  status: string;
  mode: string | null;
  startedAt: string | null;
  stoppedAt: string | null;
  ms: number | null;
  error: string | null;
  failedNode: string | null;
  nodes: Record<string, NodeRunState>;
  /** Conexiones por las que pasaron datos, en el orden en que ocurrió. */
  edgesTaken: string[];
}

export function executionMs(e: Pick<N8nExecution, 'startedAt' | 'stoppedAt'>): number | null {
  if (!e.startedAt || !e.stoppedAt) return null;
  return Math.max(0, new Date(e.stoppedAt).getTime() - new Date(e.startedAt).getTime());
}

/** Convierte una ejecución (con includeData) en estados por nodo, sin copiar el contenido de los elementos. */
export function toExecutionView(exec: N8nExecution, graph: ViewGraph): ExecutionView {
  const runData = exec.data?.resultData?.runData ?? {};
  const nodes: Record<string, NodeRunState> = {};
  for (const [name, runs] of Object.entries(runData)) {
    const last = runs[runs.length - 1];
    const items = (last?.data?.main ?? []).map((o) => (o ? o.length : 0));
    const status: NodeRunStatus =
      last?.executionStatus === 'error' || last?.error ? 'error' : last?.executionStatus === 'running' ? 'running' : last?.executionStatus === 'waiting' ? 'waiting' : 'success';
    nodes[name] = {
      status,
      ms: runs.reduce((acc, r) => acc + (r.executionTime ?? 0), 0),
      startedAt: runs[0]?.startTime ?? null,
      items,
      ...(last?.error?.message ? { error: last.error.message } : {}),
    };
  }
  if (exec.status === 'running') {
    // El siguiente nodo tras el último ejecutado está en marcha.
    const lastName = exec.data?.resultData?.lastNodeExecuted;
    for (const e of graph.edges) {
      if (e.kind === 'main' && e.source === lastName && !nodes[e.target] && (nodes[lastName]?.items[e.output] ?? 0) > 0) {
        nodes[e.target] = { status: 'running', ms: null, startedAt: null, items: [] };
      }
    }
  }
  const taken = graph.edges
    .filter((e) => {
      const src = nodes[e.source];
      if (!src) return false;
      if (e.kind !== 'main') return Boolean(nodes[e.target]); // subnodos usados por un agente que se ejecutó
      return (src.items[e.output] ?? 0) > 0 && Boolean(nodes[e.target]);
    })
    .sort((a, b) => (nodes[a.source].startedAt ?? 0) - (nodes[b.source].startedAt ?? 0))
    .map((e) => e.id);

  const err = exec.data?.resultData?.error;
  return {
    id: String(exec.id),
    workflowId: exec.workflowId,
    status: exec.status,
    mode: exec.mode ?? null,
    startedAt: exec.startedAt ?? null,
    stoppedAt: exec.stoppedAt ?? null,
    ms: executionMs(exec),
    error: err?.message ?? null,
    failedNode: err?.node?.name ?? (Object.entries(nodes).find(([, s]) => s.status === 'error')?.[0] ?? null),
    nodes,
    edgesTaken: taken,
  };
}

// ---------- eventos en vivo ----------
export type InstanceStatus = 'online' | 'offline' | 'unauthorized' | 'unknown';
