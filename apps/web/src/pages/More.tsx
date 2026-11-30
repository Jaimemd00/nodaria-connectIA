import { ChevronRight, LogOut } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, logout, useAuth, type Me } from '../lib/api';
import { ROLE_LABEL } from '../lib/format';
import { useLive } from '../lib/live';
import { MOBILE_TABS, NAV_GROUPS } from '../lib/nav';
import { Avatar } from './Profile';

/** Menú «Más» del móvil: perfil, empresa, el resto de secciones y cerrar sesión. */
export default function More() {
  const session = useAuth((s) => s.session)!;
  const [me, setMe] = useState<Me | null>(null);
  useEffect(() => {
    api<Me>('GET', '/v1/me').then(setMe).catch(() => {});
  }, []);
  const name = me?.name ?? session.email;
  const pending = useLive((s) => s.pendingApprovals);

  return (
    <div className="px-4 py-6 space-y-5 max-w-[560px] mx-auto">
      <a href="#/perfil" className="panel p-4 flex items-center gap-3">
        <Avatar name={name} size="lg" />
        <div className="min-w-0 flex-1">
          <div className="font-semibold truncate">{name}</div>
          <div className="text-[14px] text-ink-2 truncate">{session.email}</div>
          <div className="text-[13px] text-ink-3">
            {ROLE_LABEL[session.role]} · {session.workspace.name}
          </div>
        </div>
        <ChevronRight className="size-5 text-ink-3" />
      </a>

      {NAV_GROUPS.map((g) => {
        const items = g.items.filter((i) => !MOBILE_TABS.includes(i.key));
        if (!items.length) return null;
        return (
          <section key={g.title}>
            <h2 className="px-1 pb-1.5 text-[13px] text-ink-3">{g.title}</h2>
            <ul className="panel divide-y divide-line">
              {items.map(({ key, label, icon: Icon }) => (
                <li key={key}>
                  <a href={`#/${key}`} className="flex items-center gap-3 px-4 h-12">
                    <Icon className="size-5 text-ink-2" strokeWidth={1.8} />
                    <span className="flex-1">{label}</span>
                    {key === 'aprobaciones' && pending > 0 && (
                      <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-err text-white text-[12px] font-semibold leading-5 text-center">{pending}</span>
                    )}
                    <ChevronRight className="size-4 text-ink-3" />
                  </a>
                </li>
              ))}
            </ul>
          </section>
        );
      })}

      <button className="btn btn-line w-full h-11 text-err" onClick={logout}>
        <LogOut className="size-4" /> Cerrar sesión
      </button>
    </div>
  );
}
