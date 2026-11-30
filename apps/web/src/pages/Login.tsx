import { useEffect, useState, type FormEvent } from 'react';
import { Logo } from '../components/Logo';
import { Notice } from '../components/ui';
import { api, deviceName, deviceToken, useAuth, type ApiError, type Session } from '../lib/api';

interface AuthResponse {
  token: string;
  deviceToken?: string;
  mustChangePassword?: boolean;
  workspace: { id: string; name: string };
  role: Session['role'];
}

export default function Login() {
  const [mode, setMode] = useState<'loading' | 'login' | 'bootstrap'>('loading');
  const [needsToken, setNeedsToken] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [mfa, setMfa] = useState(false);

  useEffect(() => {
    api<{ bootstrapped: boolean; setupTokenRequired?: boolean }>('GET', '/v1/auth/status')
      .then((r) => {
        setMode(r.bootstrapped ? 'login' : 'bootstrap');
        setNeedsToken(Boolean(r.setupTokenRequired));
      })
      .catch(() => setError('No se puede contactar con la API. Comprueba que está arrancada.'));
  }, []);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    setBusy(true);
    setError('');
    try {
      const r =
        mode === 'bootstrap'
          ? await api<AuthResponse>('POST', '/v1/auth/bootstrap', { workspace: f.workspace, name: f.name, email: f.email, password: f.password, setupToken: f.setupToken })
          : await api<AuthResponse>('POST', '/v1/auth/login', { email: f.email, password: f.password, code: f.code || undefined, remember: f.remember === 'on', device: deviceName() });
      deviceToken.set(r.deviceToken);
      useAuth.getState().setSession({ token: r.token, workspace: r.workspace, role: r.role, email: f.email.toLowerCase(), mustChangePassword: r.mustChangePassword });
      if (r.mustChangePassword) location.hash = '/perfil';
    } catch (err) {
      if ((err as ApiError).data?.mfaRequired) setMfa(true);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="min-h-full grid place-items-center px-4 py-10"
      style={{ backgroundImage: 'radial-gradient(var(--c-grid) 1px, transparent 1px)', backgroundSize: '22px 22px' }}
    >
      <div className="w-full max-w-[400px]">
        <div className="flex items-center gap-3 mb-6">
          <Logo className="size-10" />
          <div>
            <div className="text-[20px] font-semibold tracking-tight leading-tight">Nodaria Connect IA</div>
            <div className="text-ink-2 text-[14px]">Los n8n y agentes IA de tus clientes, en un solo sitio</div>
          </div>
        </div>

        <form onSubmit={submit} className="panel p-6 space-y-4">
          <h1 className="text-[18px] font-semibold">{mode === 'bootstrap' ? 'Crea el espacio de trabajo' : 'Inicia sesión'}</h1>
          {mode === 'bootstrap' && (
            <p className="text-[14px] text-ink-2">Es la primera vez que se abre Connect IA. Esta cuenta será la propietaria.</p>
          )}
          {error && <Notice>{error}</Notice>}

          {mode === 'bootstrap' && (
            <>
              <div>
                <label className="label" htmlFor="workspace">Nombre del espacio</label>
                <input className="input" id="workspace" name="workspace" defaultValue="Nodaria Tech" required minLength={2} />
              </div>
              {needsToken && (
                <div>
                  <label className="label" htmlFor="setupToken">Código de instalación</label>
                  <input className="input code" id="setupToken" name="setupToken" autoComplete="off" required />
                  <p className="mt-1 text-[12px] text-ink-3">Es el valor de SETUP_TOKEN en el .env del servidor.</p>
                </div>
              )}
              <div>
                <label className="label" htmlFor="name">Tu nombre</label>
                <input className="input" id="name" name="name" autoComplete="name" required />
              </div>
            </>
          )}
          <div>
            <label className="label" htmlFor="email">Email</label>
            <input className="input" id="email" name="email" type="email" autoComplete="email" required />
          </div>
          <div>
            <label className="label" htmlFor="password">Contraseña</label>
            <input
              className="input"
              id="password"
              name="password"
              type="password"
              autoComplete={mode === 'bootstrap' ? 'new-password' : 'current-password'}
              minLength={mode === 'bootstrap' ? 10 : 1}
              required
            />
            {mode === 'bootstrap' && <p className="mt-1 text-[12px] text-ink-3">Mínimo 10 caracteres.</p>}
          </div>
          {mfa && mode === 'login' && (
            <div>
              <label className="label" htmlFor="code">Código de verificación</label>
              <input className="input code" id="code" name="code" inputMode="numeric" autoComplete="one-time-code" autoFocus required />
              <p className="mt-1 text-[12px] text-ink-3">El de tu app de verificación, o uno de tus códigos de recuperación.</p>
            </div>
          )}
          {mode === 'login' && (
            <label className="flex items-center gap-2 text-[14px] text-ink-2">
              <input type="checkbox" name="remember" className="size-4 accent-[var(--c-cobalt)]" defaultChecked={matchMedia('(display-mode: standalone)').matches} />
              Mantener la sesión iniciada en este dispositivo (30 días)
            </label>
          )}
          <button className="btn btn-primary w-full h-10" disabled={busy || mode === 'loading'}>
            {mode === 'bootstrap' ? 'Crear espacio y entrar' : 'Entrar'}
          </button>
        </form>
        <p className="mt-4 text-center text-[12px] text-ink-3">Uso interno de Nodaria Tech</p>
      </div>
    </div>
  );
}
