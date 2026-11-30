import { Check, ChevronDown, ChevronUp, Play, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { RunStatus } from './ui';
import { time, dateTime } from '../lib/format';

export interface LogLine {
  at: string;
  text: string;
  tone: 'info' | 'ok' | 'error' | 'wait' | 'run';
}

export interface RunRow {
  id: string;
  status: string;
  input: string;
  output: string | null;
  started_at: string;
}

interface Props {
  log: LogLine[];
  runs: RunRow[];
  running: boolean;
  approval: { runId: string; nodeLabel: string; tool: string; reason: string } | null;
  canApprove: boolean;
  onRun: (input: string) => void;
  onDecide: (approve: boolean) => void;
  onShowRun: (runId: string) => void;
}

const TONE: Record<LogLine['tone'], string> = {
  info: 'bg-ink-3',
  ok: 'bg-ok',
  error: 'bg-err',
  wait: 'bg-wait',
  run: 'bg-run',
};

export function RunConsole({ log, runs, running, approval, canApprove, onRun, onDecide, onShowRun }: Props) {
  const [open, setOpen] = useState(true);
  const [tab, setTab] = useState<'live' | 'history'>('live');
  const [input, setInput] = useState('');
  const end = useRef<HTMLLIElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [log.length]);

  return (
    <section className={`border-t border-line bg-surface flex flex-col shrink-0 ${open ? 'h-[300px] md:h-[240px]' : 'h-11'}`} aria-label="Consola de ejecución">
      <div className="flex items-center gap-1 px-3 h-11 border-b border-line shrink-0">
        {(['live', 'history'] as const).map((t) => (
          <button
            key={t}
            onClick={() => {
              setTab(t);
              setOpen(true);
            }}
            className={`px-3 h-8 rounded-md text-[13px] ${tab === t && open ? 'bg-sunken text-ink font-medium' : 'text-ink-2 hover:text-ink'}`}
          >
            {t === 'live' ? 'En vivo' : `Historial (${runs.length})`}
          </button>
        ))}
        <div className="flex-1" />
        <button className="btn btn-ghost px-2" onClick={() => setOpen(!open)} aria-label={open ? 'Plegar consola' : 'Desplegar consola'}>
          {open ? <ChevronDown className="size-4" /> : <ChevronUp className="size-4" />}
        </button>
      </div>

      {open && tab === 'live' && (
        <div className="flex-1 min-h-0 flex flex-col md:flex-row">
          <form
            className="md:w-[340px] shrink-0 p-3 flex flex-col gap-2 border-b md:border-b-0 md:border-r border-line"
            onSubmit={(e) => {
              e.preventDefault();
              onRun(input);
            }}
          >
            <label className="label mb-0" htmlFor="run-input">Entrada de prueba</label>
            <textarea id="run-input" className="textarea flex-1 min-h-[52px] resize-none" placeholder="Texto con el que arranca el flujo, por ejemplo un email de cliente" value={input} onChange={(e) => setInput(e.target.value)} />
            <button className="btn btn-cobalt" disabled={running}>
              <Play className="size-4" /> {running ? 'Ejecutando…' : 'Ejecutar flujo'}
            </button>
          </form>

          <div className="flex-1 min-h-0 flex flex-col">
            {approval && (
              <div className="m-3 mb-0 rounded-md border border-wait/50 bg-wait/8 p-3 flex flex-wrap items-center gap-3" role="alert">
                <div className="flex-1 min-w-[200px] text-[14px]">
                  <span className="font-medium">{approval.nodeLabel}</span> quiere usar <span className="code">{approval.tool}</span>.{' '}
                  <span className="text-ink-2">Motivo: {approval.reason}.</span>
                </div>
                {canApprove ? (
                  <div className="flex gap-2">
                    <button className="btn btn-line" onClick={() => onDecide(false)}>
                      <X className="size-4" /> Rechazar
                    </button>
                    <button className="btn btn-primary" onClick={() => onDecide(true)}>
                      <Check className="size-4" /> Aprobar y continuar
                    </button>
                  </div>
                ) : (
                  <span className="text-[13px] text-ink-2">Un administrador debe aprobarlo.</span>
                )}
              </div>
            )}
            <ol className="flex-1 overflow-y-auto px-4 py-2 space-y-1 text-[13.5px]" aria-live="polite">
              {log.length === 0 && <li className="text-ink-3 py-2">Ejecuta el flujo para ver aquí cada paso en tiempo real.</li>}
              {log.map((l, i) => (
                <li key={i} className="flex items-baseline gap-3">
                  <span className="tabular-nums text-ink-3 text-[12px] shrink-0">{time(l.at)}</span>
                  <span className={`size-1.5 rounded-full shrink-0 translate-y-[-2px] ${TONE[l.tone]}`} />
                  <span className="break-words min-w-0">{l.text}</span>
                </li>
              ))}
              <li ref={end} />
            </ol>
          </div>
        </div>
      )}

      {open && tab === 'history' && (
        <div className="flex-1 overflow-y-auto">
          {runs.length === 0 ? (
            <p className="p-4 text-ink-3">Este flujo aún no se ha ejecutado.</p>
          ) : (
            <table className="table">
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id} className="hover:bg-sunken cursor-pointer" onClick={() => onShowRun(r.id)}>
                    <td className="w-[150px] text-ink-2 tabular-nums">{dateTime(r.started_at)}</td>
                    <td className="w-[200px]"><RunStatus status={r.status} /></td>
                    <td className="text-ink-2 truncate max-w-[420px]">{r.output ?? r.input}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </section>
  );
}
