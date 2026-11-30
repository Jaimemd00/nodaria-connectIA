import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { memo } from 'react';
import type { NodeRole, NodeRunStatus } from '@nodaria/connect-shared';
import { duration } from '../../lib/format';
import { ROLES } from './roles';

export type NodeState = NodeRunStatus | 'idle' | 'unused';

export type FlowNodeData = {
  label: string;
  detail: string;
  role: NodeRole;
  outputs: number;
  disabled: boolean;
  hasAiInputs: boolean;
  state: NodeState;
  ms?: number | null;
  items?: number[];
  error?: string;
};
export type FlowNodeType = Node<FlowNodeData, 'n8n'>;

const BORDER: Record<NodeState, string> = {
  idle: 'var(--c-line)',
  unused: 'var(--c-line)',
  success: 'var(--c-ok)',
  error: 'var(--c-err)',
  running: 'var(--c-run)',
  waiting: 'var(--c-wait)',
  skipped: 'var(--c-line)',
};
const STATE_TEXT: Partial<Record<NodeState, string>> = { success: 'Correcto', error: 'Error', running: 'En marcha…', waiting: 'Esperando' };

const OUTPUT_LABEL = (role: NodeRole, outputs: number, i: number) => (outputs === 2 && role === 'logic' ? (i === 0 ? 'sí' : 'no') : outputs > 1 ? String(i + 1) : '');

function FlowNodeImpl({ data, selected }: NodeProps<FlowNodeType>) {
  const role = ROLES[data.role];
  const Icon = role.icon;
  const state = data.state;
  const dim = state === 'unused' || data.disabled;
  const items = data.items?.reduce((a, b) => a + b, 0);

  if (role.sub) {
    return (
      <div
        className="relative w-[156px] rounded-full bg-surface border-[1.5px] pl-1.5 pr-3 py-1.5 flex items-center gap-2 transition-[opacity,border-color]"
        style={{ borderColor: BORDER[state], opacity: dim ? 0.45 : 1, boxShadow: selected ? '0 0 0 3px color-mix(in srgb, var(--c-cobalt) 35%, transparent)' : undefined }}
      >
        <Handle type="source" id="ai" position={Position.Top} isConnectable={false} />
        <span className="grid place-items-center size-6 shrink-0 rounded-full text-white" style={{ background: role.color }}>
          <Icon className="size-3.5" strokeWidth={2} />
        </span>
        <div className="min-w-0">
          <div className="text-[12.5px] font-medium leading-tight truncate">{data.label}</div>
          <div className="text-[11px] text-ink-3 leading-tight truncate">{data.detail}</div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`relative w-[208px] rounded-lg bg-surface border-[1.5px] transition-[opacity,border-color] ${state === 'running' ? 'node-running' : ''}`}
      style={{ borderColor: BORDER[state], opacity: dim ? 0.45 : 1, boxShadow: selected ? '0 0 0 3px color-mix(in srgb, var(--c-cobalt) 35%, transparent)' : undefined }}
    >
      {data.role !== 'trigger' && data.role !== 'mcp_server' && <Handle type="target" position={Position.Left} isConnectable={false} />}
      <div className="flex items-start gap-2.5 p-2.5">
        <span className="grid place-items-center size-8 shrink-0 rounded-md text-white" style={{ background: role.color }}>
          <Icon className="size-4" strokeWidth={2} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-medium leading-snug truncate">{data.label}</div>
          <div className="text-[12px] text-ink-3 truncate">{data.disabled ? 'Desactivado en n8n' : data.detail}</div>
        </div>
      </div>
      {(state === 'success' || state === 'error' || state === 'running' || state === 'waiting') && (
        <div className="border-t border-line px-2.5 py-1.5 text-[12px] flex items-baseline gap-2">
          <span className="font-medium" style={{ color: BORDER[state] }}>{STATE_TEXT[state]}</span>
          {state === 'success' && (
            <span className="text-ink-3 tabular-nums">
              {duration(data.ms)}
              {items !== undefined && ` · ${items} ${items === 1 ? 'elemento' : 'elementos'}`}
            </span>
          )}
        </div>
      )}
      {state === 'error' && data.error && <div className="px-2.5 pb-2 -mt-0.5 text-[12px] text-ink-2 line-clamp-2 break-words">{data.error}</div>}

      {data.hasAiInputs && <Handle type="target" id="ai" position={Position.Bottom} isConnectable={false} />}
      {data.role !== 'error' &&
        Array.from({ length: Math.max(1, data.outputs) }, (_, i) => {
          const top = `${((i + 1) / (data.outputs + 1)) * 100}%`;
          const label = OUTPUT_LABEL(data.role, data.outputs, i);
          return (
            <div key={i}>
              <Handle type="source" id={`o${i}`} position={Position.Right} style={{ top }} isConnectable={false} />
              {label && (
                <span className={`absolute -right-6 text-[11px] font-medium ${label === 'no' ? 'text-err' : label === 'sí' ? 'text-ok' : 'text-ink-3'}`} style={{ top: `calc(${top} - 9px)` }}>
                  {label}
                </span>
              )}
            </div>
          );
        })}
    </div>
  );
}

export const FlowNode = memo(FlowNodeImpl);
export const nodeTypes = { n8n: FlowNode };
