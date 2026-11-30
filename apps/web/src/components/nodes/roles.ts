import { Bot, Box, Brain, Database, GitBranch, OctagonAlert, Plug, RadioTower, Wrench, Zap, type LucideIcon } from 'lucide-react';
import type { NodeRole } from '@nodaria/connect-shared';

export interface RoleInfo {
  label: string;
  icon: LucideIcon;
  color: string;
  /** Subnodo de IA (modelo, memoria, herramienta): se dibuja compacto, debajo de su agente. */
  sub: boolean;
}

export const ROLES: Record<NodeRole, RoleInfo> = {
  trigger: { label: 'Disparador', icon: Zap, color: 'var(--c-kind-trigger)', sub: false },
  agent: { label: 'Agente IA', icon: Bot, color: 'var(--c-kind-agent)', sub: false },
  model: { label: 'Modelo', icon: Brain, color: 'var(--c-kind-model)', sub: true },
  memory: { label: 'Memoria', icon: Database, color: 'var(--c-kind-output)', sub: true },
  tool: { label: 'Herramienta', icon: Wrench, color: 'var(--c-kind-tool)', sub: true },
  mcp_client: { label: 'Cliente MCP', icon: Plug, color: 'var(--c-kind-tool)', sub: true },
  mcp_server: { label: 'Servidor MCP', icon: RadioTower, color: 'var(--c-kind-tool)', sub: false },
  logic: { label: 'Lógica', icon: GitBranch, color: 'var(--c-kind-condition)', sub: false },
  action: { label: 'Acción', icon: Box, color: 'var(--c-kind-output)', sub: false },
  error: { label: 'Parar con error', icon: OctagonAlert, color: 'var(--c-err)', sub: false },
};
