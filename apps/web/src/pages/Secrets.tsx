import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { roleAtLeast } from '@nodaria/connect-shared';
import { Empty, Notice, PageHeader } from '../components/ui';
import { api, useAuth, type Secret } from '../lib/api';
import { ago } from '../lib/format';

export default function Secrets() {
  const role = useAuth((s) => s.session!.role);
  const isAdmin = roleAtLeast(role, 'admin');
  const [secrets, setSecrets] = useState<Secret[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'error' | 'ok'; text: string } | null>(null);

  const load = () => api<{ secrets: Secret[] }>('GET', '/v1/secrets').then((r) => setSecrets(r.secrets)).catch((e) => setMsg({ tone: 'error', text: e.message }));
  useEffect(() => {
    load();
  }, []);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = Object.fromEntries(new FormData(form)) as Record<string, string>;
    try {
      await api('POST', '/v1/secrets', { name: f.name, value: f.value });
      form.reset();
      setAdding(false);
      setMsg({ tone: 'ok', text: `${f.name} guardado y cifrado` });
      load();
    } catch (err) {
      setMsg({ tone: 'error', text: (err as Error).message });
    }
  }

  return (
    <div className="pb-10">
      <PageHeader
        title="Secretos"
        description="Claves de API y tokens que usan los servidores MCP. Se cifran en el servicio de seguridad y nadie puede volver a verlos: solo reemplazarlos."
        actions={
          isAdmin && (
            <button className="btn btn-primary" onClick={() => setAdding(true)}>
              <Plus className="size-4" /> Guardar secreto
            </button>
          )
        }
      />
      <div className="px-5 md:px-10 space-y-4">
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
        {adding && (
          <form onSubmit={save} className="panel p-4 grid gap-3 md:grid-cols-[1fr_1.6fr_auto] md:items-end" autoComplete="off">
            <div>
              <label className="label" htmlFor="sec-name">Nombre</label>
              <input className="input code" id="sec-name" name="name" placeholder="EVEREST_CRM_TOKEN" pattern="[A-Za-z0-9_.\-]{1,80}" required />
            </div>
            <div>
              <label className="label" htmlFor="sec-value">Valor</label>
              <input className="input code" id="sec-value" name="value" type="password" required />
            </div>
            <div className="flex gap-2">
              <button type="button" className="btn btn-ghost" onClick={() => setAdding(false)}>Cancelar</button>
              <button className="btn btn-primary">Cifrar y guardar</button>
            </div>
            <p className="md:col-span-3 text-[12px] text-ink-3">Si el nombre ya existe, el valor se reemplaza.</p>
          </form>
        )}
        <div className="panel overflow-x-auto">
          {secrets === null ? (
            <Empty title="Cargando…" />
          ) : secrets.length === 0 ? (
            <Empty title="No hay secretos guardados">Guarda aquí los tokens de los servidores MCP en lugar de escribirlos en los flujos.</Empty>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Nombre</th>
                  <th>Último uso</th>
                  <th className="hidden sm:table-cell">Actualizado</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {secrets.map((s) => (
                  <tr key={s.id}>
                    <td className="code">{s.name}</td>
                    <td className="text-ink-2">{ago(s.last_used_at)}</td>
                    <td className="hidden sm:table-cell text-ink-2">{ago(s.updated_at)}</td>
                    <td className="text-right">
                      {isAdmin && (
                        <button
                          className="btn btn-ghost px-2 hover:text-err"
                          aria-label={`Borrar ${s.name}`}
                          onClick={async () => {
                            if (!confirm(`¿Borrar ${s.name}? Los servidores que lo usen dejarán de autenticarse.`)) return;
                            await api('DELETE', `/v1/secrets/${s.id}`);
                            load();
                          }}
                        >
                          <Trash2 className="size-4" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
