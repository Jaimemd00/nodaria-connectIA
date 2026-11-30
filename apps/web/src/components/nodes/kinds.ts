import { Bot, Flag, GitBranch, Play, Wrench, type LucideIcon } from 'lucide-react';
import type { NodeKind } from '@nodaria/connect-shared';

export interface KindInfo {
  label: string;
  hint: string;
  icon: LucideIcon;
  color: string;
  defaults: Record<string, unknown>;
}

export const KINDS: Record<NodeKind, KindInfo> = {
  trigger: { label: 'Inicio', hint: 'Dónde empieza el flujo', icon: Play, color: 'var(--c-kind-trigger)', defaults: { label: 'Inicio', kind: 'manual' } },
  mcp_tool: { label: 'Herramienta MCP', hint: 'Llama a una herramienta de un servidor', icon: Wrench, color: 'var(--c-kind-tool)', defaults: { label: 'Herramienta MCP', args: {} } },
  agent: {
    label: 'Agente IA',
    hint: 'Un modelo redacta, resume o decide',
    icon: Bot,
    color: 'var(--c-kind-agent)',
    defaults: { label: 'Agente IA', instructions: 'Eres un asistente útil de Nodaria. Responde en español.', prompt: '{{last.text}}' },
  },
  condition: {
    label: 'Condición',
    hint: 'Divide el camino en sí o no',
    icon: GitBranch,
    color: 'var(--c-kind-condition)',
    defaults: { label: 'Condición', value: '{{last.text}}', operator: 'contains', compare: '' },
  },
  output: { label: 'Salida', hint: 'El resultado final', icon: Flag, color: 'var(--c-kind-output)', defaults: { label: 'Salida', template: '{{last.text}}' } },
};

export const PALETTE: NodeKind[] = ['mcp_tool', 'agent', 'condition', 'output', 'trigger'];

export type NodeStatus = 'idle' | 'running' | 'ok' | 'error' | 'waiting' | 'issue';

export const STATUS_TEXT: Record<NodeStatus, string> = {
  idle: '',
  running: 'Ejecutando…',
  ok: 'Completado',
  error: 'Error',
  waiting: 'Esperando aprobación',
  issue: 'Revisa este nodo',
};
