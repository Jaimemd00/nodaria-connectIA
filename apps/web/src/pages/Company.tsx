import { useEffect, useState, type FormEvent } from 'react';
import { roleAtLeast } from '@nodaria/connect-shared';
import { Notice, PageHeader } from '../components/ui';
import { api, useAuth, type WorkspaceInfo } from '../lib/api';
import { Section } from './Profile';

const PLAN_LABEL: Record<string, string> = { internal: 'Uso interno', starter: 'Starter', pro: 'Pro', agency: 'Agencia' };

const FIELDS: { name: keyof WorkspaceInfo; label: string; type?: string; placeholder?: string; wide?: boolean }[] = [
  { name: 'name', label: 'Nombre comercial' },
  { name: 'legal_name', label: 'Razón social', placeholder: 'Nodaria Tech S.L.' },
  { name: 'tax_id', label: 'CIF / NIF' },
  { name: 'website', label: 'Web', type: 'url', placeholder: 'https://nodariatech.es' },
  { name: 'contact_email', label: 'Email de contacto', type: 'email' },
  { name: 'phone', label: 'Teléfono', type: 'tel' },
  { name: 'address', label: 'Dirección', wide: true },
];

export default function Company() {
  const role = useAuth((s) => s.session!.role);
  const canEdit = roleAtLeast(role, 'admin');
  const [ws, setWs] = useState<WorkspaceInfo | null>(null);
  const [msg, setMsg] = useState<{ tone: 'error' | 'ok'; text: string } | null>(null);
  const load = () => api<WorkspaceInfo>('GET', '/v1/workspace').then(setWs).catch((e) => setMsg({ tone: 'error', text: e.message }));
  useEffect(() => {
    load();
  }, []);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try {
      const next = await api<WorkspaceInfo>('PATCH', '/v1/workspace', f);
      setWs(next);
      const s = useAuth.getState().session!;
      useAuth.getState().setSession({ ...s, workspace: { ...s.workspace, name: next.name } });
      setMsg({ tone: 'ok', text: 'Datos de la empresa guardados' });
    } catch (err) {
      setMsg({ tone: 'error', text: (err as Error).message });
    }
  }

  if (!ws) return <div className="p-10 text-ink-2">{msg ? <Notice>{msg.text}</Notice> : 'Cargando…'}</div>;
  const stats = [
    { label: 'Clientes', value: ws.stats.clients },
    { label: 'Instancias n8n', value: ws.stats.instances },
    { label: 'Workflows', value: ws.stats.workflows },
    { label: 'Miembros', value: ws.stats.members },
  ];

  return (
    <div className="pb-10">
      <PageHeader title="Empresa" description="Los datos de tu empresa aparecen en los informes que reciben tus clientes." />
      <div className="px-5 md:px-10 grid gap-5 max-w-[860px]">
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

        <div className="panel p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="text-[20px] font-semibold">{ws.name}</div>
            <span className="rounded-full bg-cobalt-soft text-cobalt px-2.5 py-0.5 text-[13px]">{PLAN_LABEL[ws.plan] ?? ws.plan}</span>
          </div>
          <dl className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
            {stats.map((s) => (
              <div key={s.label} className="rounded-md bg-sunken px-3 py-2.5">
                <dt className="text-[13px] text-ink-3">{s.label}</dt>
                <dd className="text-[22px] font-semibold tabular-nums">{s.value}</dd>
              </div>
            ))}
          </dl>
        </div>

        <Section title="Datos de la empresa">
          <form onSubmit={save} className="grid gap-3 sm:grid-cols-2">
            <fieldset disabled={!canEdit} className="contents">
              {FIELDS.map((f) => (
                <div key={f.name} className={f.wide ? 'sm:col-span-2' : ''}>
                  <label className="label" htmlFor={`w-${f.name}`}>{f.label}</label>
                  <input
                    className="input"
                    id={`w-${f.name}`}
                    name={f.name}
                    type={f.type ?? 'text'}
                    placeholder={f.placeholder}
                    defaultValue={(ws[f.name] as string | null) ?? ''}
                    required={f.name === 'name'}
                  />
                </div>
              ))}
              <div>
                <label className="label" htmlFor="w-rate">Valor de una hora de trabajo ({ws.currency})</label>
                <input className="input" id="w-rate" name="hourly_rate" type="number" min={0} step="0.5" defaultValue={ws.hourly_rate} />
                <p className="mt-1 text-[12px] text-ink-3">Se usa para calcular cuánto ahorra cada automatización.</p>
              </div>
            </fieldset>
            {canEdit ? (
              <div className="sm:col-span-2 flex justify-end">
                <button className="btn btn-primary">Guardar</button>
              </div>
            ) : (
              <p className="sm:col-span-2 text-[13px] text-ink-3">Solo un administrador puede cambiar estos datos.</p>
            )}
          </form>
        </Section>
      </div>
    </div>
  );
}
