/**
 * Escáner gratuito (público): la puerta de entrada de Pulso. Se enlaza desde nodariatech.es.
 * La línea empieza plana y, al terminar el análisis, late con la nota real de la web.
 */
import { Check } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { PILLAR_LABEL, type Pillar, type PulsoSeverity } from '@nodaria/connect-shared';
import { PulseLine, Score, Severity } from '../components/pulso';
import { Logo } from '../components/Logo';

interface Result {
  domain: string;
  score: number;
  grade_label: string;
  pillars: Partial<Record<Pillar, number>>;
  top: { pillar: Pillar; severity: PulsoSeverity; title: string; risk: string }[];
  more: number;
  lead_id: string;
  contact: boolean;
}

export default function Scanner() {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [r, setR] = useState<Result | null>(null);
  const [sent, setSent] = useState(false);

  async function scan(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setR(null);
    setSent(false);
    try {
      const res = await fetch('/v1/public/scan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url }) });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? 'No se ha podido analizar');
      setR(j);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function contact(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setError('');
    const res = await fetch('/v1/public/lead', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lead_id: r!.lead_id, email: f.get('email'), consent: f.get('consent') === 'on' }) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) setError(j.error ?? (j.issues?.[0]?.message as string) ?? 'No se ha podido enviar');
    else setSent(true);
  }

  return (
    <div className="min-h-full bg-surface">
      <header className="mx-auto max-w-[1080px] px-5 md:px-8 h-16 flex items-center justify-between">
        <a href="https://nodariatech.es" className="flex items-center gap-2.5">
          <Logo className="size-7" />
          <span className="font-semibold tracking-tight">Nodaria Tech</span>
        </a>
        <span className="text-[13px] text-ink-3">Pulso · análisis gratuito</span>
      </header>

      <main className="mx-auto max-w-[1080px] px-5 md:px-8 pb-20">
        <section className="pt-10 md:pt-16">
          <h1 className="text-[40px] md:text-[64px] leading-[1.02] font-semibold tracking-[-0.03em] max-w-[14ch]">¿Cómo está tu web?</h1>
          <p className="mt-4 max-w-[56ch] text-[17px] text-ink-2">
            En menos de un minuto: si es segura, si carga rápido en el móvil, si Google la entiende, si cumple la ley de cookies y si la pueden recomendar los asistentes de IA. Gratis y sin registrarte.
          </p>
          <form onSubmit={scan} className="mt-8 flex flex-col sm:flex-row gap-2 max-w-[640px]">
            <label htmlFor="sc-url" className="sr-only">Dirección de tu web</label>
            <input
              id="sc-url"
              className="input h-12 text-[16px]"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="mitienda.es"
              inputMode="url"
              autoComplete="url"
              required
            />
            <button className="btn btn-primary h-12 px-6 text-[15px] shrink-0 whitespace-nowrap" disabled={busy}>{busy ? 'Analizando…' : 'Analizar mi web'}</button>
          </form>
          {error && !r && <p role="alert" className="mt-3 text-err">{error}</p>}
        </section>

        <section className="mt-10" aria-live="polite">
          <div className={`rounded-2xl border border-line p-5 md:p-8 ${r ? 'bg-surface' : 'bg-sunken'}`}>
            {r ? (
              <div className="grid gap-6 md:grid-cols-[200px_minmax(0,1fr)] md:items-center">
                <div>
                  <p className="text-[14px] text-ink-2 break-all">{r.domain}</p>
                  <div className="mt-2"><Score score={r.score} size="xl" /></div>
                </div>
                <PulseLine key={r.lead_id} pillars={r.pillars} score={r.score} width={640} height={120} draw labels className="w-full h-[140px]" />
              </div>
            ) : (
              <div>
                <PulseLine pillars={null} score={null} width={640} height={120} labels className={`w-full h-[140px] ${busy ? 'opacity-60' : ''}`} />
                <p className="mt-2 text-center text-[14px] text-ink-3">{busy ? 'Mirando tu web como lo haría un cliente o un buscador…' : 'Aquí aparecerá el pulso de tu web.'}</p>
              </div>
            )}
          </div>
        </section>

        {r && (
          <section className="mt-10 grid gap-8 lg:grid-cols-[minmax(0,1fr)_360px]">
            <div>
              <h2 className="text-[22px] font-semibold">Lo más importante que hemos visto</h2>
              <ul className="mt-4 grid gap-3">
                {r.top.map((t) => (
                  <li key={t.title} className="rounded-xl border border-line p-4 md:p-5">
                    <div className="flex items-center gap-2">
                      <Severity s={t.severity} />
                      <span className="text-[13px] text-ink-3">{PILLAR_LABEL[t.pillar]}</span>
                    </div>
                    <p className="mt-2 font-medium text-[16px]">{t.title}</p>
                    <p className="mt-1 text-ink-2">{t.risk}</p>
                  </li>
                ))}
              </ul>
              {r.more > 0 && <p className="mt-4 text-ink-2">Y {r.more} cosa{r.more === 1 ? '' : 's'} más que mejorar en el informe completo.</p>}
            </div>
            <aside className="rounded-2xl bg-ink text-surface p-6 self-start">
              {sent ? (
                <div>
                  <Check className="size-7" />
                  <p className="mt-3 text-[18px] font-semibold">¡Hecho!</p>
                  <p className="mt-1 opacity-80">Te escribimos en menos de 24 horas laborables con el informe completo y cómo arreglarlo.</p>
                </div>
              ) : (
                <form onSubmit={contact}>
                  <p className="text-[18px] font-semibold">Recibe el informe completo</p>
                  <p className="mt-1 opacity-80 text-[14px]">Con todos los avisos, cuánto cuesta arreglar cada uno y qué harías primero. Sin compromiso.</p>
                  <label htmlFor="sc-email" className="mt-4 block text-[13px] opacity-80">Tu email</label>
                  <input id="sc-email" name="email" type="email" required className="mt-1 w-full h-11 rounded-md px-3 text-ink bg-surface" placeholder="tu@negocio.es" />
                  <label className="mt-3 flex items-start gap-2 text-[13px] opacity-90">
                    <input type="checkbox" name="consent" required className="mt-0.5 size-4" />
                    <span>Acepto que Nodaria Tech me escriba sobre este análisis. Puedes pedir que borremos tus datos cuando quieras.</span>
                  </label>
                  {error && <p role="alert" className="mt-2 text-[13px] text-[#ffb4ae]">{error}</p>}
                  <button className="mt-4 w-full h-11 rounded-md bg-surface text-ink font-medium hover:opacity-90">Quiero el informe</button>
                </form>
              )}
            </aside>
          </section>
        )}

        <footer className="mt-16 border-t border-line pt-6 text-[13px] text-ink-3 max-w-[80ch]">
          Análisis pasivo: miramos la portada como lo haría un visitante o un buscador, sin probar contraseñas ni atacar nada. Es orientativo; la auditoría completa revisa la web entera con permiso del dueño.
          <br />Nodaria Tech · <a className="underline" href="https://nodariatech.es">nodariatech.es</a> · <a className="underline" href="mailto:nodariatech@gmail.com">nodariatech@gmail.com</a>
        </footer>
      </main>
    </div>
  );
}
