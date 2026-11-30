import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { memo } from 'react';
import type { NodeKind } from '@nodaria/connect-shared';
import { KINDS, STATUS_TEXT, type NodeStatus } from './kinds';

export type FlowNodeData = Record<string, unknown> & {
  label?: string;
  status?: NodeStatus;
  preview?: string;
  error?: string;
  subtitle?: string;
};
export type FlowNodeType = Node<FlowNodeData, NodeKind>;

const BORDER: Record<NodeStatus, string> = {
  idle: 'var(--c-line)',
  running: 'var(--c-run)',
  ok: 'var(--c-ok)',
  error: 'var(--c-err)',
  waiting: 'var(--c-wait)',
  issue: 'var(--c-err)',
};

function FlowNodeImpl({ data, type, selected }: NodeProps<FlowNodeType>) {
  const kind = KINDS[type as NodeKind];
  const Icon = kind.icon;
  const status = (data.status ?? 'idle') as NodeStatus;
  const message = status === 'error' || status === 'issue' ? data.error : data.preview;

  return (
    <div
      className={`relative w-[232px] rounded-lg bg-surface border-[1.5px] transition-[border-color] ${status === 'running' ? 'node-running' : ''}`}
      style={{
        borderColor: BORDER[status],
        boxShadow: selected ? '0 0 0 3px color-mix(in srgb, var(--c-cobalt) 35%, transparent)' : undefined,
      }}
    >
      {type !== 'trigger' && <Handle type="target" position={Position.Left} />}
      <div className="flex items-start gap-3 p-3">
        <span className="grid place-items-center size-8 shrink-0 rounded-md text-white" style={{ background: kind.color }}>
          <Icon className="size-4" strokeWidth={2} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-medium leading-snug truncate">{data.label || kind.label}</div>
          <div className="text-[12.5px] text-ink-3 truncate">{data.subtitle || kind.label}</div>
        </div>
      </div>
      {status !== 'idle' && (
        <div className="border-t border-line px-3 py-2 text-[12.5px]">
          <div className="font-medium" style={{ color: BORDER[status] }}>{STATUS_TEXT[status]}</div>
          {message && <div className="text-ink-2 line-clamp-2 break-words">{message}</div>}
        </div>
      )}
      {type === 'condition' ? (
        <>
          <Handle type="source" id="true" position={Position.Right} style={{ top: '34%' }} />
          <Handle type="source" id="false" position={Position.Right} style={{ top: '70%' }} />
          <span className="absolute -right-7 text-[11px] font-medium text-ok" style={{ top: 'calc(34% - 9px)' }}>sí</span>
          <span className="absolute -right-7 text-[11px] font-medium text-err" style={{ top: 'calc(70% - 9px)' }}>no</span>
        </>
      ) : (
        type !== 'output' && <Handle type="source" position={Position.Right} />
      )}
    </div>
  );
}

export const FlowNode = memo(FlowNodeImpl);
export const nodeTypes = { trigger: FlowNode, mcp_tool: FlowNode, agent: FlowNode, condition: FlowNode, output: FlowNode };
