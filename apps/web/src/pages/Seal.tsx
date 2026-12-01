/** Página pública del sello «Web verificada»: el estado real de la web, comprobado por Pulso. */
import { Check, Clock, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Logo } from '../components/Logo';
import { ago } from '../lib/format';

interface SealData {
  name: string;
  domain: string;
  status: 'verified' | 'attention' | 'pending';
  last_scan_at: string | null;
  monitor: { status: string; last_checked_at: string | null; uptime_30d: number | null } | null;
  checks: { label: string; ok: boolean }[];
}

const HEAD = {
  verified: { title: 'Web verificada', text: 'Hemos comprobado esta web y no tiene avisos graves de seguridad.', color: 'var(--c-ok)' },
  attention: { title: 'En revisión', text: 'Esta web tiene algún punto pendiente que su equipo técnico está revisando.', color: 'var(--c-run)' },
  pending: { title: 'Comprobando', text: 'Aún no hay un análisis reciente de esta web.', color: 'var(--c-ink-3)' },
};

export default function Seal({ token }: { token: string }) {
  const [d, setD] = useState<SealData | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    document.title = 'Web verificada · Nodaria Pulso';
    fetch(`/v1/seal/${token}`)
      .then(async (r) => (r.ok ? setD(await r.json()) : setError((await r.json()).error)))
      .catch(() => setError('No se ha podido cargar'));
  }, [token]);
  const h = d ? HEAD[d.status] : null;
  return (
    <div className="min-h-full bg-canvas grid place-items-center px-5 py-10">
      <main className="w-full max-w-[520px]">
        <div className="panel overflow-hidden">
          {error && <p className="p-8 text-center text-ink-2">{error}</p>}
          {!d && !error && <p className="p-8 text-center text-ink-3">Cargando…</p>}
          {d && h && (
            <>
              <div className="p-7 text-center">
                <span className="mx-auto size-16 rounded-full grid place-items-center text-white" style={{ background: h.color }}>
                  {d.status === 'verified' ? <Check className="size-8" strokeWidth={2.5} /> : d.status === 'attention' ? <Clock className="size-8" /> : <Clock className="size-8" />}
                </span>
                <h1 className="mt-4 text-[28px] font-semibold tracking-tight">{h.title}</h1>
                <p className="mt-1 text-[17px] font-medium break-all">{d.domain}</p>
                <p className="mt-2 text-ink-2">{h.text}</p>
              </div>
              <ul className="border-t border-line divide-y divide-line">
                {d.checks.map((c) => (
                  <li key={c.label} className="flex items-center gap-3 px-6 py-3 text-[15px]">
                    {c.ok ? <Check className="size-5 text-ok shrink-0" /> : <X className="size-5 text-run shrink-0" />}
                    <span>{c.label}</span>
                  </li>
                ))}
              </ul>
              <div className="border-t border-line px-6 py-4 text-[13px] text-ink-2 grid gap-1">
                {d.last_scan_at && <span>Último análisis completo {ago(d.last_scan_at)}.</span>}
                {d.monitor?.last_checked_at && (
                  <span>
                    Disponibilidad comprobada {ago(d.monitor.last_checked_at)}
                    {d.monitor.uptime_30d !== null && ` · ${d.monitor.uptime_30d.toLocaleString('es-ES')} % del tiempo en 30 días`}.
                  </span>
                )}
              </div>
            </>
          )}
        </div>
        <p className="mt-5 text-center text-[12.5px] text-ink-3 leading-relaxed">
          Comprobación técnica automática realizada por Nodaria Tech con Pulso. No es una certificación legal ni garantiza una seguridad absoluta.
        </p>
        <a href="https://nodariatech.es" className="mt-3 flex items-center justify-center gap-2 text-[13px] text-ink-2 hover:text-ink">
          <Logo className="size-5" /> Nodaria Tech
        </a>
      </main>
    </div>
  );
}
