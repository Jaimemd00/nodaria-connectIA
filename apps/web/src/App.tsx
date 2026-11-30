import { KeyRound, LogOut, Moon, Server, ShieldCheck, Sun, Workflow } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Logo } from './components/Logo';
import { startSessionRefresh, useAuth } from './lib/api';
import { ROLE_LABEL } from './lib/format';
import { startLive, useLive } from './lib/live';
import { go, useRoute } from './lib/router';
import FlowEditor from './pages/FlowEditor';
import Flows from './pages/Flows';
import Login from './pages/Login';
import Secrets from './pages/Secrets';
import Security from './pages/Security';
import Servers from './pages/Servers';

const NAV = [
  { key: 'flujos', label: 'Flujos', icon: Workflow },
  { key: 'servidores', label: 'Servidores MCP', icon: Server },
  { key: 'secretos', label: 'Secretos', icon: KeyRound },
  { key: 'seguridad', label: 'Seguridad', icon: ShieldCheck },
] as const;

export default function App() {
  const session = useAuth((s) => s.session);
  useEffect(() => {
    if (!session) return;
    const a = startLive();
    const b = startSessionRefresh();
    return () => {
      a();
      b();
    };
  }, [session?.workspace.id]);

  if (!session) return <Login />;
  return <Shell />;
}

function Shell() {
  const [section, id] = useRoute();
  const session = useAuth((s) => s.session)!;
  const connected = useLive((s) => s.connected);
  const [theme, setTheme] = useState(document.documentElement.dataset.theme ?? 'light');
  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('connect.theme', next);
    setTheme(next);
  };
  const editing = section === 'flujos' && id;

  return (
    <div className="flex h-full flex-col md:flex-row">
      <aside className="hidden md:flex w-[232px] shrink-0 flex-col border-r border-line bg-surface">
        <div className="flex items-center gap-2.5 px-5 h-16">
          <Logo className="size-7" />
          <div className="leading-tight">
            <div className="font-semibold tracking-tight">Connect IA</div>
            <div className="text-[12px] text-ink-3">{session.workspace.name}</div>
          </div>
        </div>
        <nav className="flex-1 px-3 py-2 space-y-0.5" aria-label="Principal">
          {NAV.map(({ key, label, icon: Icon }) => (
            <a
              key={key}
              href={`#/${key}`}
              aria-current={section === key ? 'page' : undefined}
              className={`flex items-center gap-3 rounded-md px-3 h-9 text-[14px] ${
                section === key ? 'bg-cobalt-soft text-cobalt font-medium' : 'text-ink-2 hover:bg-sunken hover:text-ink'
              }`}
            >
              <Icon className="size-[18px]" strokeWidth={1.8} />
              {label}
            </a>
          ))}
        </nav>
        <div className="px-4 py-4 border-t border-line space-y-3">
          <div className="flex items-center gap-2 text-[13px] text-ink-2" role="status">
            <span className={`size-2 rounded-full ${connected ? 'bg-ok' : 'bg-ink-3'}`} />
            {connected ? 'Conectado en vivo' : 'Reconectando…'}
          </div>
          <div className="flex items-center justify-between">
            <div className="min-w-0">
              <div className="truncate text-[13px] text-ink">{session.email}</div>
              <div className="text-[12px] text-ink-3">{ROLE_LABEL[session.role]}</div>
            </div>
            <div className="flex">
              <button className="btn btn-ghost px-2" onClick={toggleTheme} aria-label={theme === 'dark' ? 'Usar tema claro' : 'Usar tema oscuro'}>
                {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
              </button>
              <button className="btn btn-ghost px-2" onClick={() => useAuth.getState().setSession(null)} aria-label="Cerrar sesión">
                <LogOut className="size-4" />
              </button>
            </div>
          </div>
        </div>
      </aside>

      <main className={`flex-1 min-h-0 min-w-0 ${editing ? '' : 'overflow-y-auto'}`}>
        {section === 'flujos' && !id && <Flows />}
        {editing && <FlowEditor id={id} key={id} />}
        {section === 'servidores' && <Servers />}
        {section === 'secretos' && <Secrets />}
        {section === 'seguridad' && <Security />}
      </main>

      {/* barra inferior en móvil */}
      <nav className="md:hidden flex border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]" aria-label="Principal">
        {NAV.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            onClick={() => go(key)}
            aria-current={section === key ? 'page' : undefined}
            className={`flex-1 flex flex-col items-center gap-0.5 py-2 text-[11px] ${section === key ? 'text-cobalt' : 'text-ink-3'}`}
          >
            <Icon className="size-5" strokeWidth={1.8} />
            {label.replace(' MCP', '')}
          </button>
        ))}
      </nav>
    </div>
  );
}
