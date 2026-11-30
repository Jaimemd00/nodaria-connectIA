import { PiggyBank } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { roleAtLeast, savings } from '@nodaria/connect-shared';
import { api, useAuth } from '../lib/api';
import { money } from '../lib/format';

interface Value {
  minutes_per_run: number;
  unit: string | null;
  hourly_rate: number;
  currency: string;
  month: { runs: number; ok: number; errors: number; ai_cost: number; tokens: string };
}

/** Cuánto vale este workflow: minutos que ahorra cada ejecución correcta, y el resultado del mes. */
export function ValuePanel({ instanceId, workflowId }: { instanceId: string; workflowId: string }) {
  const canEdit = roleAtLeast(useAuth((s) => s.session!.role), 'editor');
  const [v, setV] = useState<Value | null>(null);
  const [editing, setEditing] = useState(false);
  const load = () => api<Value>('GET', `/v1/n8n/workflows/${instanceId}/${workflowId}/value`).then(setV).catch(() => {});
  useEffect(() => {
    load();
  }, [instanceId, workflowId]);
  if (!v) return null;
  const s = savings(v.month.ok, v.minutes_per_run, v.hourly_rate);
  const tokens = Number(v.month.tokens);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    await api('PUT', `/v1/n8n/workflows/${instanceId}/${workflowId}/value`, { minutes_per_run: f.minutes, unit: f.unit });
    setEditing(false);
    load();
  }

  return (
    <section className="p-4 border-b border-line text-[13.5px]">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold inline-flex items-center gap-2">
          <PiggyBank className="size-4 text-cobalt" /> Este mes
        </h2>
        {canEdit && !editing && (
          <button className="text-[13px] text-cobalt hover:underline" onClick={() => setEditing(true)}>
            {v.minutes_per_run ? 'Cambiar valor' : 'Indicar cuánto ahorra'}
          </button>
        )}
      </div>
      {editing ? (
        <form onSubmit={save} className="mt-2 grid grid-cols-2 gap-2">
          <div>
            <label className="label" htmlFor="v-min">Minutos que ahorra cada ejecución correcta</label>
            <input className="input" id="v-min" name="minutes" type="number" min={0} step="0.5" defaultValue={v.minutes_per_run || ''} required />
          </div>
          <div>
            <label className="label" htmlFor="v-unit">Qué produce</label>
            <input className="input" id="v-unit" name="unit" defaultValue={v.unit ?? ''} placeholder="leads clasificados" />
          </div>
          <div className="col-span-2 flex justify-end gap-2">
            <button type="button" className="btn btn-ghost h-8" onClick={() => setEditing(false)}>Cancelar</button>
            <button className="btn btn-primary h-8">Guardar</button>
          </div>
        </form>
      ) : (
        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1">
          <dt className="text-ink-3">{v.unit ? v.unit.charAt(0).toUpperCase() + v.unit.slice(1) : 'Correctas'}</dt>
          <dd className="text-right tabular-nums">{v.month.ok.toLocaleString('es-ES')} <span className="text-ink-3">de {v.month.runs}</span></dd>
          <dt className="text-ink-3">Tiempo ahorrado</dt>
          <dd className="text-right tabular-nums">{v.minutes_per_run ? `${s.hours.toLocaleString('es-ES')} h · ${money(s.value, v.currency)}` : '—'}</dd>
          {(tokens > 0 || v.month.ai_cost > 0) && (
            <>
              <dt className="text-ink-3">Coste de IA</dt>
              <dd className="text-right tabular-nums">{money(v.month.ai_cost, v.currency)} <span className="text-ink-3">· {tokens.toLocaleString('es-ES')} tokens</span></dd>
            </>
          )}
        </dl>
      )}
    </section>
  );
}
