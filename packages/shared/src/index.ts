/**
 * Tipos y esquemas compartidos entre la API, el motor y la web de Nodaria Connect IA.
 * Una sola fuente de verdad: lo que valida la API es exactamente lo que dibuja el lienzo.
 */
import { z } from 'zod';

// ---------- roles ----------
export const ROLES = ['viewer', 'operator', 'editor', 'admin', 'owner'] as const;
export type Role = (typeof ROLES)[number];
export const roleAtLeast = (role: Role, min: Role) => ROLES.indexOf(role) >= ROLES.indexOf(min);

// ---------- nodos del flujo ----------
export const NODE_KINDS = ['trigger', 'mcp_tool', 'agent', 'condition', 'output'] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

export const TriggerData = z.object({
  label: z.string().max(80).default('Inicio'),
  kind: z.enum(['manual', 'webhook', 'cron']).default('manual'),
});
export const McpToolData = z.object({
  label: z.string().max(80).default('Herramienta MCP'),
  serverId: z.string().uuid().optional(),
  tool: z.string().max(120).optional(),
  /** Argumentos con plantillas: {{input}}, {{steps.<id>.text}} */
  args: z.record(z.string(), z.unknown()).default({}),
});
export const AgentData = z.object({
  label: z.string().max(80).default('Agente IA'),
  model: z.string().max(80).optional(),
  instructions: z.string().max(8000).default('Eres un asistente útil de Nodaria.'),
  prompt: z.string().max(8000).default('{{input}}'),
});
export const ConditionData = z.object({
  label: z.string().max(80).default('Condición'),
  /** Texto a evaluar (con plantillas) y operador. */
  value: z.string().max(2000).default('{{input}}'),
  operator: z.enum(['contains', 'equals', 'not_empty']).default('contains'),
  compare: z.string().max(2000).default(''),
});
export const OutputData = z.object({
  label: z.string().max(80).default('Salida'),
  template: z.string().max(8000).default('{{last.text}}'),
});

export const NODE_DATA = {
  trigger: TriggerData,
  mcp_tool: McpToolData,
  agent: AgentData,
  condition: ConditionData,
  output: OutputData,
} as const;

export const GraphNode = z.object({
  id: z.string().min(1).max(64),
  type: z.enum(NODE_KINDS),
  position: z.object({ x: z.number(), y: z.number() }),
  data: z.record(z.string(), z.unknown()).default({}),
});
export type GraphNode = z.infer<typeof GraphNode>;

export const GraphEdge = z.object({
  id: z.string().min(1).max(128),
  source: z.string(),
  target: z.string(),
  sourceHandle: z.string().nullable().optional(),
});
export type GraphEdge = z.infer<typeof GraphEdge>;

export const WorkflowGraph = z.object({
  nodes: z.array(GraphNode).max(200),
  edges: z.array(GraphEdge).max(400),
});
export type WorkflowGraph = z.infer<typeof WorkflowGraph>;

export interface GraphIssue {
  nodeId?: string;
  message: string;
}

/** Validación estructural del grafo antes de guardarlo o ejecutarlo. */
export function validateGraph(graph: WorkflowGraph, opts: { forRun?: boolean } = {}): GraphIssue[] {
  const issues: GraphIssue[] = [];
  const ids = new Set<string>();
  for (const n of graph.nodes) {
    if (ids.has(n.id)) issues.push({ nodeId: n.id, message: 'Id de nodo duplicado' });
    ids.add(n.id);
    const parsed = NODE_DATA[n.type].safeParse(n.data);
    if (!parsed.success) issues.push({ nodeId: n.id, message: `Datos no válidos: ${parsed.error.issues[0]?.message}` });
  }
  const triggers = graph.nodes.filter((n) => n.type === 'trigger');
  if (triggers.length !== 1) issues.push({ message: 'El flujo necesita exactamente un nodo de inicio' });

  for (const e of graph.edges) {
    if (!ids.has(e.source) || !ids.has(e.target)) issues.push({ message: `La conexión ${e.id} apunta a un nodo que no existe` });
    const src = graph.nodes.find((n) => n.id === e.source);
    if (src?.type === 'condition' && e.sourceHandle !== 'true' && e.sourceHandle !== 'false') {
      issues.push({ nodeId: src.id, message: 'Las salidas de una condición deben ser "sí" o "no"' });
    }
  }
  if (hasCycle(graph)) issues.push({ message: 'El flujo tiene un ciclo (los bucles llegan en la fase F1)' });

  if (opts.forRun) {
    for (const n of graph.nodes) {
      if (n.type === 'mcp_tool') {
        const d = McpToolData.parse(n.data);
        if (!d.serverId || !d.tool) issues.push({ nodeId: n.id, message: 'Elige servidor y herramienta' });
      }
    }
  }
  return issues;
}

export function hasCycle(graph: WorkflowGraph): boolean {
  const adj = new Map<string, string[]>();
  for (const e of graph.edges) adj.set(e.source, [...(adj.get(e.source) ?? []), e.target]);
  const state = new Map<string, 0 | 1 | 2>();
  const visit = (id: string): boolean => {
    const s = state.get(id) ?? 0;
    if (s === 1) return true;
    if (s === 2) return false;
    state.set(id, 1);
    for (const next of adj.get(id) ?? []) if (visit(next)) return true;
    state.set(id, 2);
    return false;
  };
  return graph.nodes.some((n) => visit(n.id));
}

// ---------- plantillas ----------
export interface TemplateContext {
  input: string;
  steps: Record<string, { text: string; json?: unknown }>;
  last: { text: string; json?: unknown };
}

const lookup = (ctx: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((acc, key) => (acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[key] : undefined), ctx);

/** Sustituye {{ruta}} por su valor. Si el texto es solo una plantilla, conserva el tipo (número, objeto...). */
export function renderTemplate(value: unknown, ctx: TemplateContext): unknown {
  if (typeof value === 'string') {
    const whole = value.match(/^\{\{\s*([\w.-]+)\s*\}\}$/);
    if (whole) {
      const v = lookup(ctx, whole[1]);
      return v === undefined ? '' : v;
    }
    return value.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, p: string) => {
      const v = lookup(ctx, p);
      return v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v);
    });
  }
  if (Array.isArray(value)) return value.map((v) => renderTemplate(v, ctx));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, renderTemplate(v, ctx)]));
  }
  return value;
}

// ---------- eventos en vivo ----------
export type StepStatus = 'queued' | 'running' | 'ok' | 'error' | 'waiting' | 'skipped';
export type RunStatus = 'running' | 'ok' | 'error' | 'paused';

export type LiveEvent =
  | { type: 'run.started'; runId: string; workflowId: string; at: string }
  | { type: 'step.started'; runId: string; nodeId: string; at: string }
  | { type: 'tool.called'; runId: string; nodeId: string; serverId: string; tool: string; at: string }
  | { type: 'tool.result'; runId: string; nodeId: string; ms: number; preview: string; at: string }
  | { type: 'step.finished'; runId: string; nodeId: string; status: StepStatus; preview?: string; edgeIds?: string[]; at: string }
  | { type: 'step.failed'; runId: string; nodeId: string; error: string; at: string }
  | { type: 'approval.requested'; runId: string; nodeId: string; tool: string; reason: string; at: string }
  | { type: 'run.finished'; runId: string; status: RunStatus; ms: number; output?: string; at: string }
  | { type: 'server.health'; serverId: string; status: 'online' | 'offline' | 'unknown'; latencyMs?: number; at: string };

// ---------- servidores MCP ----------
export const TOOL_RISKS = ['read', 'write', 'destructive', 'unknown'] as const;
export type ToolRisk = (typeof TOOL_RISKS)[number];

export const CreateServerBody = z.object({
  name: z.string().min(1).max(80),
  url: z.url().refine((u) => /^https?:\/\//.test(u), 'Solo http(s)'),
  authSecret: z.string().regex(/^[A-Za-z0-9_.-]{1,80}$/).nullable().optional(),
});

export const SECRET_NAME = /^[A-Za-z0-9_.-]{1,80}$/;
