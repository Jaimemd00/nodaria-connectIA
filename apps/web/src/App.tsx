import { LogOut, Menu, Moon, Sun } from 'lucide-react';
import { MOBILE_TABS, NAV, NAV_GROUPS } from './lib/nav';
import { useEffect, useState } from 'react';
import { Logo } from './components/Logo';
import { deviceToken, logout, restoreSession, startSessionRefresh, useAuth } from './lib/api';
import { ROLE_LABEL } from './lib/format';
import { startLive, useLive } from './lib/live';
import { go, useRoute } from './lib/router';
import Agents from './pages/Agents';
import Alerts from './pages/Alerts';
import Approvals from './pages/Approvals';
import Portal from './pages/Portal';
import Team from './pages/Team';
import Clients from './pages/Clients';
import Billing from './pages/Billing';
import Reports from './pages/Reports';
import Monitors from './pages/Monitors';
import Signals from './pages/Signals';
import Company from './pages/Company';
import More from './pages/More';
import Profile from './pages/Profile';
import { useTheme } from './lib/theme';
import Executions from './pages/Executions';
import Instances from './pages/Instances';
import Login from './pages/Login';
import Overview from './pages/Overview';
import Secrets from './pages/Secrets';
import Security from './pages/Security';
import Servers from './pages/Servers';
import WorkflowView from './pages/WorkflowView';
import Workflows from './pages/Workflows';
import Pulso from './pages/Pulso';
import PulsoSite from './pages/PulsoSite';
import Hosts from './pages/Hosts';
import ShopAgents from './pages/ShopAgents';
import Scanner from './pages/Scanner';
import Seal from './pages/Seal';



export default function App() {
  const session = useAuth((s) => s.session);
  // Se vuelve a pintar al cambiar la dirección, para las páginas públicas (escáner, sello, portal).
  useRoute();
  useEffect(() => {
    if (!session) return;
    const a = startLive();
    const b = startSessionRefresh();
    return () => {
      a();
      b();
    };
  }, [session?.workspace.id]);

  // Si el dispositivo tiene la sesión guardada, se recupera antes de enseñar el login.
  const [restoring, setRestoring] = useState(() => !session && Boolean(deviceToken.get()));
  useEffect(() => {
    if (restoring) void restoreSession().finally(() => setRestoring(false));
  }, []);

  // Páginas públicas, sin sesión: portal del cliente, escáner gratuito y sello «Web verificada».
  const portal = location.hash.match(/^#\/portal\/([A-Za-z0-9_-]{20,80})/);
  if (portal) return <Portal token={portal[1]} />;
  if (/^#\/escaner\/?$/.test(location.hash)) return <Scanner />;
  const seal = location.hash.match(/^#\/sello\/([A-Za-z0-9_-]{10,60})/);
  if (seal) return <Seal token={seal[1]} />;

  if (restoring) return <div className="h-full grid place-items-center text-ink-3">Entrando…</div>;
  if (!session) return <Login />;
  return <Shell />;
}

function Shell() {
  const [section, a, b] = useRoute();
  const session = useAuth((s) => s.session)!;
  const connected = useLive((s) => s.connected);
  const openIncidents = useLive((s) => s.openIncidents);
  const pendingApprovals = useLive((s) => s.pendingApprovals);
  const [theme, toggleTheme] = useTheme();
  const editing = section === 'workflows' && a && b;


  return (
    <div className="flex h-full flex-col md:flex-row">
      <aside className="no-print hidden md:flex w-[232px] shrink-0 flex-col border-r border-line bg-surface">
        <div className="flex items-center gap-2.5 px-5 h-16">
          <Logo className="size-7" />
          <div className="leading-tight">
            <div className="font-semibold tracking-tight">Connect IA</div>
            <div className="text-[12px] text-ink-3">{session.workspace.name}</div>
          </div>
        </div>
        <nav className="flex-1 overflow-y-auto px-3 pb-2 space-y-4" aria-label="Principal">
          {NAV_GROUPS.map((g) => (
            <div key={g.title}>
              <div className="px-3 pb-1 text-[12px] text-ink-3">{g.title}</div>
              <div className="space-y-0.5">
                {g.items.map(({ key, label, icon: Icon }) => (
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
                    {key === 'avisos' && openIncidents > 0 && <Badge n={openIncidents} className="ml-auto" />}
                    {key === 'aprobaciones' && pendingApprovals > 0 && <Badge n={pendingApprovals} className="ml-auto" />}
                  </a>
                ))}
              </div>
            </div>
          ))}
        </nav>
        <div className="px-4 py-4 border-t border-line space-y-3">
          <div className="flex items-center gap-2 text-[13px] text-ink-2" role="status">
            <span className={`size-2 rounded-full ${connected ? 'bg-ok' : 'bg-ink-3'}`} />
            {connected ? 'Conectado en vivo' : 'Reconectando…'}
          </div>
          <div className="flex items-center justify-between">
            <a href="#/perfil" className="min-w-0 hover:text-cobalt">
              <div className="truncate text-[13px]">{session.email}</div>
              <div className="text-[12px] text-ink-3">{ROLE_LABEL[session.role]}</div>
            </a>
            <div className="flex">
              <button className="btn btn-ghost px-2" onClick={toggleTheme} aria-label={theme === 'dark' ? 'Usar tema claro' : 'Usar tema oscuro'}>
                {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
              </button>
              <button className="btn btn-ghost px-2" onClick={logout} aria-label="Cerrar sesión">
                <LogOut className="size-4" />
              </button>
            </div>
          </div>
        </div>
      </aside>

      <main className={`flex-1 min-h-0 min-w-0 ${editing ? '' : 'overflow-y-auto'}`}>
        {session.mustChangePassword && section !== 'perfil' && (
          <a href="#/perfil" className="no-print block bg-wait/20 px-5 py-2 text-[14px]">
            Entraste con una contraseña temporal: <strong>cámbiala ahora</strong> en tu perfil.
          </a>
        )}
        {section === 'panel' && <Overview />}
        {section === 'workflows' && !editing && <Workflows key={location.hash} />}
        {editing && <WorkflowView instanceId={a} workflowId={b} key={`${a}/${b}/${location.hash.split('?')[1] ?? ''}`} />}
        {section === 'agentes' && <Agents />}
        {section === 'ejecuciones' && <Executions />}
        {section === 'instancias' && <Instances />}
        {section === 'servidores' && <Servers />}
        {section === 'secretos' && <Secrets />}
        {section === 'seguridad' && <Security />}
        {section === 'avisos' && <Alerts />}
        {section === 'aprobaciones' && <Approvals />}
        {section === 'clientes' && <Clients />}
        {section === 'cobros' && <Billing />}
        {section === 'informes' && <Reports />}
        {section === 'monitores' && <Monitors />}
        {section === 'pulso' && (!a || a === 'arreglos' || a === 'contactos') && <Pulso tab={a ?? ''} key={a ?? ''} />}
        {section === 'pulso' && a && a !== 'arreglos' && a !== 'contactos' && <PulsoSite id={a} key={a} />}
        {section === 'agente' && <ShopAgents id={a} conversation={b} key={a ?? ''} />}
        {section === 'vps' && <Hosts />}
        {section === 'senales' && <Signals />}
        {section === 'empresa' && <Company />}
        {section === 'equipo' && <Team />}
        {section === 'perfil' && <Profile />}
        {section === 'mas' && <More />}
      </main>

      {/* barra inferior en móvil */}
      <nav className="no-print md:hidden flex border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]" aria-label="Principal">
        {NAV.filter((n) => MOBILE_TABS.includes(n.key)).map(({ key, short, icon: Icon }) => (
          <button
            key={key}
            onClick={() => go(key)}
            aria-current={section === key ? 'page' : undefined}
            className={`flex-1 flex flex-col items-center gap-0.5 py-2 text-[11px] ${section === key ? 'text-cobalt' : 'text-ink-3'}`}
          >
            <span className="relative">
              <Icon className="size-5" strokeWidth={1.8} />
              {key === 'avisos' && openIncidents > 0 && <Badge n={openIncidents} className="absolute -top-1.5 -right-2.5" />}
            </span>
            {short}
          </button>
        ))}
        {(() => {
          const inMore = section === 'mas' || !MOBILE_TABS.includes(section);
          return (
            <button
              onClick={() => go('mas')}
              aria-current={inMore ? 'page' : undefined}
              className={`flex-1 flex flex-col items-center gap-0.5 py-2 text-[11px] ${inMore ? 'text-cobalt' : 'text-ink-3'}`}
            >
              <span className="relative">
                <Menu className="size-5" strokeWidth={1.8} />
                {pendingApprovals > 0 && <Badge n={pendingApprovals} className="absolute -top-1.5 -right-2.5" />}
              </span>
              Más
            </button>
          );
        })()}
      </nav>
    </div>
  );
}

function Badge({ n, className = '' }: { n: number; className?: string }) {
  return (
    <span className={`min-w-[18px] h-[18px] px-1 rounded-full bg-err text-white text-[11px] font-semibold leading-[18px] text-center ${className}`} aria-label={`${n} sin resolver`}>
      {n > 99 ? '99+' : n}
    </span>
  );
}
