import { Copy, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { roleAtLeast } from '@nodaria/connect-shared';
import { Empty, Notice, PageHeader } from '../components/ui';
import { api, useAuth } from '../lib/api';
import { ago, ROLE_LABEL } from '../lib/format';
import { Avatar } from './Profile';

interface Member {
  id: string;
  name: string;
  email: string;
  job_title: string | null;
  role: string;
  last_login_at: string | null;
  mfa: boolean;
  must_change_password: boolean;
}

const ROLE_HELP: Record<string, string> = {
  viewer: 'Solo mira: panel, ejecuciones, avisos e informes.',
  operator: 'Además reintenta y para ejecuciones, y marca avisos (lo delicado pide aprobación).',
  editor: 'Además configura webs, señales, reglas de aviso y el valor de cada workflow.',
  admin: 'Además conecta n8n, guarda secretos, gestiona el equipo y aprueba acciones.',
  owner: 'Todo, incluido traspasar la propiedad.',
};

export default function Team() {
  const session = useAuth((s) => s.session)!;
  const isAdmin = roleAtLeast(session.role, 'admin');
  const [list, setList] = useState<Member[] | null>(null);
  const [inviting, setInviting] = useState(false);
  const [created, setCreated] = useState<{ email: string; password: string | null } | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const load = () => api<{ members: Member[] }>('GET', '/v1/members').then((r) => setList(r.members)).catch((e) => setMsg({ tone: 'error', text: e.message }));
  useEffect(() => {
    load();
  }, []);

  async function invite(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try {
      const r = await api<{ temporaryPassword: string | null }>('POST', '/v1/members', f);
      setCreated({ email: f.email, password: r.temporaryPassword });
      setInviting(false);
      load();
    } catch (err) {
      setMsg({ tone: 'error', text: (err as Error).message });
    }
  }

  const setRole = async (m: Member, role: string) => {
    if (role === 'owner' && !confirm(`¿Traspasar la propiedad a ${m.name}? Tú pasarás a administrador.`)) return load();
    try {
      await api('PATCH', `/v1/members/${m.id}`, { role });
      setMsg({ tone: 'ok', text: `${m.name} ahora es ${ROLE_LABEL[role].toLowerCase()}. Tendrá que volver a entrar.` });
    } catch (err) {
      setMsg({ tone: 'error', text: (err as Error).message });
    }
    load();
  };

  return (
    <div className="pb-10">
      <PageHeader
        title="Equipo"
        description="Quién tiene acceso a Connect IA y qué puede hacer. Cada persona entra con su cuenta; todo lo que hace queda en la auditoría."
        actions={
          isAdmin && (
            <button className="btn btn-primary" onClick={() => setInviting(true)}>
              <UserPlus className="size-4" /> Añadir persona
            </button>
          )
        }
      />
      <div className="px-5 md:px-10 space-y-4 max-w-[900px]">
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
        {created && (
          <div className="panel p-4 border-cobalt space-y-2">
            <p className="font-medium">{created.email} ya tiene acceso</p>
            {created.password ? (
              <>
                <p className="text-[14px] text-ink-2">Pásale esta contraseña temporal por un canal seguro. Tendrá que cambiarla al entrar. No se volverá a mostrar.</p>
                <div className="flex gap-2">
                  <code className="code flex-1 rounded-md bg-sunken px-3 py-2">{created.password}</code>
                  <button className="btn btn-line" aria-label="Copiar contraseña" onClick={() => navigator.clipboard?.writeText(created.password!)}>
                    <Copy className="size-4" />
                  </button>
                </div>
              </>
            ) : (
              <p className="text-[14px] text-ink-2">Ya tenía cuenta en Connect IA: entra con su contraseña de siempre.</p>
            )}
            <div className="text-right"><button className="btn btn-ghost" onClick={() => setCreated(null)}>Hecho</button></div>
          </div>
        )}
        {inviting && (
          <form onSubmit={invite} className="panel p-4 grid gap-3 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="i-name">Nombre</label>
              <input className="input" id="i-name" name="name" required />
            </div>
            <div>
              <label className="label" htmlFor="i-email">Email</label>
              <input className="input" id="i-email" name="email" type="email" required />
            </div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="i-role">Rol</label>
              <select className="input" id="i-role" name="role" defaultValue="operator">
                {['viewer', 'operator', 'editor', 'admin'].map((r) => (
                  <option key={r} value={r}>{ROLE_LABEL[r]} — {ROLE_HELP[r]}</option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2 flex justify-end gap-2">
              <button type="button" className="btn btn-ghost" onClick={() => setInviting(false)}>Cancelar</button>
              <button className="btn btn-primary">Añadir</button>
            </div>
          </form>
        )}
        <div className="panel">
          {list === null ? (
            <Empty title="Cargando…" />
          ) : (
            <ul className="divide-y divide-line">
              {list.map((m) => (
                <li key={m.id} className="p-4 flex flex-wrap items-center gap-3">
                  <Avatar name={m.name} />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium truncate">{m.name}</div>
                    <div className="text-[13px] text-ink-3 truncate">
                      {m.email} · {m.must_change_password ? 'aún no ha entrado' : `último acceso ${ago(m.last_login_at)}`}
                    </div>
                  </div>
                  {m.mfa && (
                    <span className="inline-flex items-center gap-1 text-[13px] text-ok" title="Verificación en dos pasos activada">
                      <ShieldCheck className="size-4" /> 2FA
                    </span>
                  )}
                  {isAdmin && m.email !== session.email ? (
                    <select className="input w-auto h-8" value={m.role} onChange={(e) => setRole(m, e.target.value)} aria-label={`Rol de ${m.name}`}>
                      {(session.role === 'owner' ? ['viewer', 'operator', 'editor', 'admin', 'owner'] : ['viewer', 'operator', 'editor', 'admin']).map((r) => (
                        <option key={r} value={r} disabled={m.role === 'owner' && session.role !== 'owner'}>{ROLE_LABEL[r]}</option>
                      ))}
                    </select>
                  ) : (
                    <span className="text-[14px] text-ink-2">{ROLE_LABEL[m.role]}</span>
                  )}
                  {isAdmin && m.email !== session.email && m.role !== 'owner' && (
                    <button
                      className="btn btn-ghost px-2 hover:text-err"
                      aria-label={`Quitar a ${m.name}`}
                      onClick={async () => {
                        if (!confirm(`¿Quitar el acceso a ${m.name}? Se cierran sus sesiones y sus tokens de agente.`)) return;
                        await api('DELETE', `/v1/members/${m.id}`).catch((e) => setMsg({ tone: 'error', text: e.message }));
                        load();
                      }}
                    >
                      <Trash2 className="size-4" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
        <section className="text-[14px] text-ink-2 space-y-1">
          <h2 className="font-semibold text-ink">Qué puede hacer cada rol</h2>
          {['viewer', 'operator', 'editor', 'admin', 'owner'].map((r) => (
            <p key={r}><strong className="text-ink">{ROLE_LABEL[r]}:</strong> {ROLE_HELP[r]}</p>
          ))}
        </section>
      </div>
    </div>
  );
}
