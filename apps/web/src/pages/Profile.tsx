import { Bot, Copy, BellOff, BellRing, KeyRound, LogOut, Moon, ShieldCheck, Smartphone, Sun, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { renderSVG } from 'uqr';
import { Notice, PageHeader } from '../components/ui';
import { api, logout, useAuth, type Me } from '../lib/api';
import { disablePush, enablePush, pushState, type PushState } from '../lib/push';
import { ROLE_LABEL, ago } from '../lib/format';
import { useTheme } from '../lib/theme';

type Msg = { tone: 'error' | 'ok'; text: string } | null;
const form = (e: FormEvent<HTMLFormElement>) => Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;

export function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('') || '·';
}

export function Avatar({ name, size = 'md' }: { name: string; size?: 'md' | 'lg' }) {
  return (
    <span
      aria-hidden="true"
      className={`grid place-items-center shrink-0 rounded-full bg-cobalt-soft text-cobalt font-semibold ${size === 'lg' ? 'size-14 text-[20px]' : 'size-9 text-[14px]'}`}
    >
      {initials(name)}
    </span>
  );
}

export function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="panel p-5 md:p-6">
      <h2 className="text-[16px] font-semibold">{title}</h2>
      {description && <p className="mt-1 text-[14px] text-ink-2 max-w-[60ch]">{description}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

export default function Profile() {
  const [me, setMe] = useState<Me | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [theme, toggleTheme] = useTheme();
  const load = () => api<Me>('GET', '/v1/me').then(setMe).catch((e) => setMsg({ tone: 'error', text: e.message }));
  useEffect(() => {
    load();
  }, []);

  async function saveProfile(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = form(e);
    try {
      await api('PATCH', '/v1/me', { name: f.name, phone: f.phone, job_title: f.job_title });
      setMsg({ tone: 'ok', text: 'Datos guardados' });
      load();
    } catch (err) {
      setMsg({ tone: 'error', text: (err as Error).message });
    }
  }

  async function changePassword(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const el = e.currentTarget;
    const f = form(e);
    if (f.next !== f.repeat) return setMsg({ tone: 'error', text: 'Las dos contraseñas nuevas no coinciden' });
    try {
      const r = await api<{ token: string }>('POST', '/v1/me/password', { current: f.current, next: f.next });
      const s = useAuth.getState().session!;
      useAuth.getState().setSession({ ...s, token: r.token, mustChangePassword: false });
      el.reset();
      setMsg({ tone: 'ok', text: 'Contraseña cambiada. Las demás sesiones se han cerrado.' });
    } catch (err) {
      setMsg({ tone: 'error', text: (err as Error).message });
    }
  }

  async function revokeAll() {
    if (!confirm('Se cerrará la sesión en todos tus dispositivos, también en este. ¿Seguir?')) return;
    await api('POST', '/v1/me/sessions/revoke-all').catch(() => {});
    useAuth.getState().setSession(null);
  }

  if (!me) return <div className="p-10 text-ink-2">{msg ? <Notice>{msg.text}</Notice> : 'Cargando…'}</div>;

  return (
    <div className="pb-10">
      <PageHeader title="Tu perfil" description="Tus datos, la seguridad de tu cuenta y tus sesiones." />
      <div className="px-5 md:px-10 grid gap-5 max-w-[860px]">
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

        <div className="panel p-5 flex items-center gap-4">
          <Avatar name={me.name} size="lg" />
          <div className="min-w-0 flex-1">
            <div className="text-[18px] font-semibold truncate">{me.name}</div>
            <div className="text-ink-2 truncate">{me.email}</div>
            <div className="mt-1 text-[13px] text-ink-3">
              {ROLE_LABEL[me.role]} en {me.workspace} · último acceso {ago(me.last_login_at)}
            </div>
          </div>
          <button className="btn btn-line hidden sm:inline-flex" onClick={logout}>
            <LogOut className="size-4" /> Cerrar sesión
          </button>
        </div>

        <Section title="Datos personales">
          <form onSubmit={saveProfile} className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="label" htmlFor="p-name">Nombre</label>
              <input className="input" id="p-name" name="name" defaultValue={me.name} required autoComplete="name" />
            </div>
            <div>
              <label className="label" htmlFor="p-job">Cargo</label>
              <input className="input" id="p-job" name="job_title" defaultValue={me.job_title ?? ''} placeholder="CEO" />
            </div>
            <div>
              <label className="label" htmlFor="p-phone">Teléfono</label>
              <input className="input" id="p-phone" name="phone" type="tel" defaultValue={me.phone ?? ''} autoComplete="tel" />
            </div>
            <div className="sm:col-span-2 flex justify-end">
              <button className="btn btn-primary">Guardar datos</button>
            </div>
          </form>
        </Section>

        <TwoFactor me={me} onChange={load} setMsg={setMsg} />

        <Section title="Contraseña" description="Al cambiarla se cierran tus sesiones en los demás dispositivos.">
          <form onSubmit={changePassword} className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="label" htmlFor="pw-cur">Actual</label>
              <input className="input" id="pw-cur" name="current" type="password" autoComplete="current-password" required />
            </div>
            <div>
              <label className="label" htmlFor="pw-new">Nueva</label>
              <input className="input" id="pw-new" name="next" type="password" autoComplete="new-password" minLength={10} required />
            </div>
            <div>
              <label className="label" htmlFor="pw-rep">Repite la nueva</label>
              <input className="input" id="pw-rep" name="repeat" type="password" autoComplete="new-password" minLength={10} required />
            </div>
            <div className="sm:col-span-3 flex justify-end">
              <button className="btn btn-primary">
                <KeyRound className="size-4" /> Cambiar contraseña
              </button>
            </div>
          </form>
        </Section>

        <Section title="Notificaciones" description="Recibe en este dispositivo los avisos de incidencias y, más adelante, las peticiones de aprobación.">
          <PushToggle />
        </Section>

        <Devices />

        <AgentAccess />

        <Section title="Apariencia">
          <button className="btn btn-line" onClick={toggleTheme}>
            {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
            {theme === 'dark' ? 'Usar tema claro' : 'Usar tema oscuro'}
          </button>
        </Section>

        <Section title="Sesiones" description="Si has perdido un móvil o has entrado desde un ordenador ajeno, cierra todas las sesiones.">
          <div className="flex flex-col sm:flex-row gap-2">
            <button className="btn btn-primary" onClick={logout}>
              <LogOut className="size-4" /> Cerrar sesión
            </button>
            <button className="btn btn-line hover:text-err" onClick={revokeAll}>
              Cerrar sesión en todos los dispositivos
            </button>
          </div>
        </Section>
      </div>
    </div>
  );
}

function TwoFactor({ me, onChange, setMsg }: { me: Me; onChange: () => void; setMsg: (m: Msg) => void }) {
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [disabling, setDisabling] = useState(false);

  async function start() {
    try {
      setSetup(await api('POST', '/v1/me/2fa/setup'));
    } catch (err) {
      setMsg({ tone: 'error', text: (err as Error).message });
    }
  }
  async function confirmCode(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    try {
      const r = await api<{ recoveryCodes: string[] }>('POST', '/v1/me/2fa/enable', { code: form(e).code });
      setSetup(null);
      setCodes(r.recoveryCodes);
      setMsg({ tone: 'ok', text: 'Verificación en dos pasos activada' });
      onChange();
    } catch (err) {
      setMsg({ tone: 'error', text: (err as Error).message });
    }
  }
  async function disable(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = form(e);
    try {
      await api('POST', '/v1/me/2fa/disable', { password: f.password, code: f.code });
      setDisabling(false);
      setMsg({ tone: 'ok', text: 'Verificación en dos pasos desactivada' });
      onChange();
    } catch (err) {
      setMsg({ tone: 'error', text: (err as Error).message });
    }
  }

  return (
    <Section
      title="Verificación en dos pasos"
      description="Además de la contraseña, al entrar se pide un código de una app como Google Authenticator, 1Password o Authy. Muy recomendable: desde aquí se controlan los sistemas de tus clientes."
    >
      {codes && (
        <div className="mb-4 rounded-md border border-wait/50 bg-sunken p-4">
          <p className="font-medium">Guarda estos códigos de recuperación</p>
          <p className="text-[14px] text-ink-2 mt-1">Cada uno sirve una vez si pierdes el móvil. No se volverán a mostrar.</p>
          <ul className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2 code">
            {codes.map((c) => (
              <li key={c} className="rounded bg-surface border border-line px-2 py-1 text-center">{c}</li>
            ))}
          </ul>
          <button className="btn btn-line mt-3" onClick={() => navigator.clipboard?.writeText(codes.join('\n'))}>Copiar códigos</button>
        </div>
      )}

      {me.mfa ? (
        <div className="space-y-3">
          <p className="flex items-center gap-2 text-ok">
            <ShieldCheck className="size-5" /> Activada {ago(me.totp_enabled_at)} · {me.recovery_left} códigos de recuperación sin usar
          </p>
          {!disabling ? (
            <button className="btn btn-line" onClick={() => setDisabling(true)}>Desactivar</button>
          ) : (
            <form onSubmit={disable} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <div>
                <label className="label" htmlFor="d-pw">Contraseña</label>
                <input className="input" id="d-pw" name="password" type="password" autoComplete="current-password" required />
              </div>
              <div>
                <label className="label" htmlFor="d-code">Código o código de recuperación</label>
                <input className="input code" id="d-code" name="code" inputMode="numeric" autoComplete="one-time-code" required />
              </div>
              <button className="btn btn-primary">Desactivar</button>
            </form>
          )}
        </div>
      ) : setup ? (
        <form onSubmit={confirmCode} className="grid gap-5 sm:grid-cols-[180px_1fr] items-start">
          <div
            className="rounded-md bg-white p-2 border border-line [&_svg]:w-full [&_svg]:h-auto"
            role="img"
            aria-label="Código QR para la app de verificación"
            dangerouslySetInnerHTML={{ __html: renderSVG(setup.uri, { border: 1 }) }}
          />
          <div className="space-y-3">
            <p className="text-[14px] text-ink-2">
              1. Escanea el código con tu app. Si estás en el móvil, copia la clave a mano:
            </p>
            <p className="code break-all rounded bg-sunken px-2 py-1">{setup.secret.match(/.{1,4}/g)?.join(' ')}</p>
            <div>
              <label className="label" htmlFor="c-code">2. Escribe el código de 6 cifras que muestra</label>
              <input className="input code max-w-[180px]" id="c-code" name="code" inputMode="numeric" pattern="\d{6}" autoComplete="one-time-code" required />
            </div>
            <div className="flex gap-2">
              <button type="button" className="btn btn-ghost" onClick={() => setSetup(null)}>Cancelar</button>
              <button className="btn btn-primary">Activar</button>
            </div>
          </div>
        </form>
      ) : (
        <button className="btn btn-cobalt" onClick={start}>
          <Smartphone className="size-4" /> Activar verificación en dos pasos
        </button>
      )}
    </Section>
  );
}

const PUSH_TEXT: Record<PushState, string> = {
  on: 'Activadas en este dispositivo',
  off: 'Desactivadas en este dispositivo',
  denied: 'El navegador las tiene bloqueadas: permítelas en los ajustes del sitio',
  unsupported: 'Este navegador no admite notificaciones',
  'ios-install': 'En iPhone: pulsa Compartir → «Añadir a pantalla de inicio» y abre Connect IA desde ahí',
};

export function PushToggle() {
  const [state, setState] = useState<PushState | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    pushState().then(setState);
  }, []);
  const run = async (fn: () => Promise<PushState>) => {
    setErr('');
    try {
      setState(await fn());
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  if (!state) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {state === 'off' && (
        <button className="btn btn-cobalt" onClick={() => run(enablePush)}>
          <BellRing className="size-4" /> Activar avisos aquí
        </button>
      )}
      {state === 'on' && (
        <>
          <button className="btn btn-line" onClick={() => api('POST', '/v1/push/test').catch((e) => setErr(e.message))}>Enviar prueba</button>
          <button className="btn btn-ghost" onClick={() => run(disablePush)}>
            <BellOff className="size-4" /> Desactivar
          </button>
        </>
      )}
      <span className={`text-[14px] ${state === 'on' ? 'text-ok' : 'text-ink-2'}`}>{PUSH_TEXT[state]}</span>
      {err && <span className="text-[14px] text-err">{err}</span>}
    </div>
  );
}

function Devices() {
  const [list, setList] = useState<{ id: string; name: string; last_used_at: string; created_at: string }[] | null>(null);
  const load = () => api<{ devices: NonNullable<typeof list> }>('GET', '/v1/me/devices').then((r) => setList(r.devices));
  useEffect(() => {
    load().catch(() => setList([]));
  }, []);
  if (!list?.length) return null;
  return (
    <Section title="Dispositivos con la sesión guardada" description="Entran sin contraseña durante 30 días. Quita los que ya no uses.">
      <ul className="divide-y divide-line">
        {list.map((d) => (
          <li key={d.id} className="flex items-center gap-3 py-2.5">
            <Smartphone className="size-5 text-ink-3" />
            <div className="flex-1 min-w-0">
              <div className="truncate">{d.name}</div>
              <div className="text-[13px] text-ink-3">Usado {ago(d.last_used_at)}</div>
            </div>
            <button
              className="btn btn-ghost px-2 hover:text-err"
              aria-label={`Quitar ${d.name}`}
              onClick={async () => {
                await api('DELETE', `/v1/me/devices/${d.id}`);
                load();
              }}
            >
              <Trash2 className="size-4" />
            </button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

interface ApiToken {
  id: string;
  name: string;
  hint: string;
  can_act: boolean;
  last_used_at: string | null;
  expires_at: string | null;
}

/** Tokens para conectar Claude (u otro agente) a Connect IA por MCP. */
function AgentAccess() {
  const [list, setList] = useState<ApiToken[]>([]);
  const [created, setCreated] = useState<{ token: string; mcpUrl: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const load = () => api<{ tokens: ApiToken[] }>('GET', '/v1/me/tokens').then((r) => setList(r.tokens));
  useEffect(() => {
    load().catch(() => {});
  }, []);

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = form(e);
    const r = await api<{ token: string; mcpUrl: string }>('POST', '/v1/me/tokens', { name: f.name, can_act: f.can_act === 'on', days: Number(f.days) });
    setCreated(r);
    setAdding(false);
    load();
  }

  const claudeCode = created ? `claude mcp add --transport http connect-ia ${created.mcpUrl} --header "Authorization: Bearer ${created.token}"` : '';

  return (
    <Section
      title="Acceso para agentes (MCP)"
      description="Conecta Claude u otro agente de IA a Connect IA: podrá consultar el estado de todos tus clientes y pedir acciones, que siempre aprueba una persona."
    >
      {created && (
        <div className="mb-4 rounded-md border border-cobalt/50 bg-sunken p-4 space-y-2">
          <p className="font-medium">Copia el token ahora: no se volverá a mostrar</p>
          <div className="flex gap-2">
            <code className="code flex-1 break-all rounded bg-surface border border-line px-2 py-1.5">{created.token}</code>
            <button className="btn btn-line" aria-label="Copiar token" onClick={() => navigator.clipboard?.writeText(created.token)}>
              <Copy className="size-4" />
            </button>
          </div>
          <p className="text-[14px] text-ink-2">Con Claude Code:</p>
          <pre className="code whitespace-pre-wrap break-all rounded bg-surface border border-line p-2">{claudeCode}</pre>
          <p className="text-[13px] text-ink-3">
            Cualquier otro cliente MCP: URL {created.mcpUrl} y la cabecera Authorization: Bearer más el token.
          </p>
          <div className="text-right">
            <button className="btn btn-ghost" onClick={() => setCreated(null)}>Hecho</button>
          </div>
        </div>
      )}
      {list.length > 0 && (
        <ul className="divide-y divide-line mb-3">
          {list.map((t) => (
            <li key={t.id} className="flex items-center gap-3 py-2.5">
              <Bot className="size-5 text-ink-3" />
              <div className="flex-1 min-w-0">
                <div className="truncate">
                  {t.name} <span className="code text-ink-3">…{t.hint}</span>
                </div>
                <div className="text-[13px] text-ink-3">
                  {t.can_act ? 'Consulta y pide acciones' : 'Solo consulta'} · usado {ago(t.last_used_at)}
                  {t.expires_at && ` · caduca ${ago(t.expires_at)}`}
                </div>
              </div>
              <button
                className="btn btn-ghost px-2 hover:text-err"
                aria-label={`Revocar ${t.name}`}
                onClick={async () => {
                  if (!confirm(`¿Revocar «${t.name}»? El agente perderá el acceso al momento.`)) return;
                  await api('DELETE', `/v1/me/tokens/${t.id}`);
                  load();
                }}
              >
                <Trash2 className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <form onSubmit={create} className="grid gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end">
          <div>
            <label className="label" htmlFor="t-name">Nombre</label>
            <input className="input" id="t-name" name="name" required defaultValue="Claude" />
          </div>
          <div>
            <label className="label" htmlFor="t-days">Caduca</label>
            <select className="input" id="t-days" name="days" defaultValue="90">
              <option value="30">30 días</option>
              <option value="90">90 días</option>
              <option value="365">1 año</option>
              <option value="0">Nunca</option>
            </select>
          </div>
          <label className="flex items-center gap-2 text-[14px] h-9">
            <input type="checkbox" name="can_act" className="size-4" /> Puede pedir acciones
          </label>
          <div className="sm:col-span-3 flex justify-end gap-2">
            <button type="button" className="btn btn-ghost" onClick={() => setAdding(false)}>Cancelar</button>
            <button className="btn btn-primary">Crear token</button>
          </div>
        </form>
      ) : (
        <button className="btn btn-line" onClick={() => setAdding(true)}>
          <Bot className="size-4" /> Crear token de acceso
        </button>
      )}
    </Section>
  );
}
