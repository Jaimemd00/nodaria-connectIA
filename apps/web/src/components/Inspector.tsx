import { Trash2, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { NodeKind } from '@nodaria/connect-shared';
import type { McpServer, Tool } from '../lib/api';
import { RISK_LABEL } from '../lib/format';
import { KINDS } from './nodes/kinds';
import type { FlowNodeType } from './nodes/FlowNode';

interface Props {
  node: FlowNodeType;
  servers: McpServer[];
  tools: Tool[];
  onChange: (patch: Record<string, unknown>) => void;
  onDelete: () => void;
  onClose: () => void;
}

const TEMPLATE_HINT = (
  <p className="text-[12px] text-ink-3 mt-1">
    Usa <code className="code">{'{{input}}'}</code> para el texto de entrada, <code className="code">{'{{last.text}}'}</code> para el paso anterior o{' '}
    <code className="code">{'{{steps.<id>.text}}'}</code> para un paso concreto.
  </p>
);

export function Inspector({ node, servers, tools, onChange, onDelete, onClose }: Props) {
  const kind = KINDS[node.type as NodeKind];
  const d = node.data;
  const str = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : '');

  return (
    <aside
      className="absolute z-10 bg-surface border-line flex flex-col
                 inset-x-0 bottom-0 max-h-[72%] border-t rounded-t-xl
                 md:inset-x-auto md:right-3 md:top-3 md:bottom-3 md:max-h-none md:w-[360px] md:border md:rounded-lg"
      aria-label={`Ajustes de ${d.label || kind.label}`}
    >
      <div className="flex items-center gap-3 px-4 h-14 border-b border-line shrink-0">
        <span className="grid place-items-center size-7 rounded-md text-white" style={{ background: kind.color }}>
          <kind.icon className="size-3.5" />
        </span>
        <div className="flex-1 min-w-0">
          <div className="font-medium truncate">{kind.label}</div>
          <div className="text-[12px] text-ink-3 truncate">Id para plantillas: <span className="code">{node.id}</span></div>
        </div>
        <button className="btn btn-ghost px-2" onClick={onClose} aria-label="Cerrar ajustes">
          <X className="size-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        <Field label="Nombre visible">
          <input className="input" value={str('label')} onChange={(e) => onChange({ label: e.target.value })} />
        </Field>

        {node.type === 'trigger' && (
          <Field label="Cómo se lanza">
            <select className="input" value={str('kind') || 'manual'} onChange={(e) => onChange({ kind: e.target.value })}>
              <option value="manual">A mano, desde la consola</option>
              <option value="webhook" disabled>Webhook (fase F3)</option>
              <option value="cron" disabled>Programado (fase F3)</option>
            </select>
          </Field>
        )}

        {node.type === 'mcp_tool' && <ToolFields node={node} servers={servers} tools={tools} onChange={onChange} />}

        {node.type === 'agent' && (
          <>
            <Field label="Instrucciones del agente">
              <textarea className="textarea" rows={4} value={str('instructions')} onChange={(e) => onChange({ instructions: e.target.value })} />
            </Field>
            <Field label="Mensaje que recibe">
              <textarea className="textarea code" rows={3} value={str('prompt')} onChange={(e) => onChange({ prompt: e.target.value })} />
              {TEMPLATE_HINT}
            </Field>
            <Field label="Modelo">
              <input className="input" placeholder="Por defecto: el configurado en la API" value={str('model')} onChange={(e) => onChange({ model: e.target.value || undefined })} />
            </Field>
          </>
        )}

        {node.type === 'condition' && (
          <>
            <Field label="Valor a comprobar">
              <input className="input code" value={str('value')} onChange={(e) => onChange({ value: e.target.value })} />
              {TEMPLATE_HINT}
            </Field>
            <Field label="Condición">
              <select className="input" value={str('operator') || 'contains'} onChange={(e) => onChange({ operator: e.target.value })}>
                <option value="contains">Contiene</option>
                <option value="equals">Es igual a</option>
                <option value="not_empty">No está vacío</option>
              </select>
            </Field>
            {str('operator') !== 'not_empty' && (
              <Field label="Comparar con">
                <input className="input" value={str('compare')} onChange={(e) => onChange({ compare: e.target.value })} />
              </Field>
            )}
            <p className="text-[13px] text-ink-2">Conecta la salida <span className="text-ok font-medium">sí</span> y la salida <span className="text-err font-medium">no</span> a pasos distintos.</p>
          </>
        )}

        {node.type === 'output' && (
          <Field label="Resultado">
            <textarea className="textarea code" rows={4} value={str('template')} onChange={(e) => onChange({ template: e.target.value })} />
            {TEMPLATE_HINT}
          </Field>
        )}
      </div>

      <div className="border-t border-line p-3 shrink-0">
        <button className="btn btn-ghost text-err w-full" onClick={onDelete}>
          <Trash2 className="size-4" /> Quitar este nodo
        </button>
      </div>
    </aside>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <span className="label">{label}</span>
      {children}
    </div>
  );
}

function ToolFields({ node, servers, tools, onChange }: Omit<Props, 'onDelete' | 'onClose'>) {
  const d = node.data;
  const serverId = d.serverId as string | undefined;
  const toolName = d.tool as string | undefined;
  const args = (d.args as Record<string, unknown>) ?? {};
  const serverTools = tools.filter((t) => t.server_id === serverId);
  const tool = serverTools.find((t) => t.name === toolName);
  const [raw, setRaw] = useState(false);
  const [rawText, setRawText] = useState(JSON.stringify(args, null, 2));
  const [rawError, setRawError] = useState('');

  if (!servers.length) {
    return <p className="text-[14px] text-ink-2">No hay servidores MCP registrados. Añade uno en <a className="text-cobalt underline" href="#/servidores">Servidores MCP</a>.</p>;
  }

  const setArg = (k: string, v: string, type?: string) => {
    let value: unknown = v;
    if ((type === 'number' || type === 'integer') && /^-?\d+(\.\d+)?$/.test(v)) value = Number(v);
    if (type === 'boolean' && (v === 'true' || v === 'false')) value = v === 'true';
    onChange({ args: { ...args, [k]: value } });
  };

  return (
    <>
      <Field label="Servidor">
        <select className="input" value={serverId ?? ''} onChange={(e) => onChange({ serverId: e.target.value, tool: undefined, args: {} })}>
          <option value="" disabled>Elige un servidor</option>
          {servers.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>
      </Field>
      {serverId && (
        <Field label="Herramienta">
          <select className="input" value={toolName ?? ''} onChange={(e) => onChange({ tool: e.target.value, args: {}, label: e.target.value.replace(/_/g, ' ') })}>
            <option value="" disabled>{serverTools.length ? 'Elige una herramienta' : 'Descubre las herramientas del servidor primero'}</option>
            {serverTools.map((t) => (
              <option key={t.id} value={t.name}>{t.name}</option>
            ))}
          </select>
          {tool && (
            <p className="mt-1.5 text-[13px] text-ink-2">
              {tool.description} <span className="text-ink-3">· {RISK_LABEL[tool.risk]}{tool.risk !== 'read' ? ', pedirá aprobación salvo que una política diga otra cosa' : ''}</span>
            </p>
          )}
        </Field>
      )}

      {tool && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="label mb-0">Argumentos</span>
            <button
              className="text-[13px] text-cobalt"
              onClick={() => {
                setRaw(!raw);
                setRawText(JSON.stringify(args, null, 2));
                setRawError('');
              }}
            >
              {raw ? 'Ver como formulario' : 'Editar como JSON'}
            </button>
          </div>
          {raw ? (
            <>
              <textarea
                className="textarea code"
                rows={8}
                value={rawText}
                onChange={(e) => {
                  setRawText(e.target.value);
                  try {
                    onChange({ args: JSON.parse(e.target.value) });
                    setRawError('');
                  } catch {
                    setRawError('JSON no válido todavía');
                  }
                }}
              />
              {rawError && <p className="text-[12px] text-err">{rawError}</p>}
            </>
          ) : (
            Object.entries(tool.input_schema.properties ?? {}).map(([k, p]) => (
              <div key={k}>
                <label className="label" htmlFor={`arg-${k}`}>
                  {k}
                  {tool.input_schema.required?.includes(k) && <span className="text-err"> *</span>}
                </label>
                {p.enum ? (
                  <select id={`arg-${k}`} className="input" value={String(args[k] ?? '')} onChange={(e) => setArg(k, e.target.value)}>
                    <option value="">—</option>
                    {p.enum.map((v) => <option key={v}>{v}</option>)}
                  </select>
                ) : (
                  <input
                    id={`arg-${k}`}
                    className="input code"
                    placeholder={p.type === 'number' ? '0 o {{…}}' : p.default !== undefined ? String(p.default) : '{{input}}'}
                    value={args[k] === undefined ? '' : String(args[k])}
                    onChange={(e) => setArg(k, e.target.value, p.type)}
                  />
                )}
                {p.description && <p className="text-[12px] text-ink-3 mt-1">{p.description}</p>}
              </div>
            ))
          )}
          {TEMPLATE_HINT}
        </div>
      )}
    </>
  );
}
