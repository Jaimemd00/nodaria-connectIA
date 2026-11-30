import { EXEC_LABEL } from '../lib/format';
import type { ReactNode } from 'react';

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4 px-5 md:px-10 pt-8 pb-6">
      <div className="max-w-[62ch]">
        <h1 className="text-[26px] font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1 text-ink-2">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </header>
  );
}

const DOT: Record<string, string> = {
  online: 'bg-ok',
  success: 'bg-ok',
  ok: 'bg-ok',
  offline: 'bg-err',
  error: 'bg-err',
  crashed: 'bg-err',
  unauthorized: 'bg-err',
  running: 'bg-run',
  new: 'bg-run',
  waiting: 'bg-wait',
  paused: 'bg-wait',
};

export function StatusDot({ status, pulse = false }: { status: string; pulse?: boolean }) {
  return (
    <span className="relative inline-flex size-2 shrink-0" aria-hidden="true">
      {pulse && status === 'running' && <span className="absolute inset-0 rounded-full bg-run animate-ping opacity-60 motion-reduce:hidden" />}
      <span className={`relative inline-block size-2 rounded-full ${DOT[status] ?? 'bg-ink-3'}`} />
    </span>
  );
}

export function ExecStatus({ status }: { status: string | null }) {
  if (!status) return <span className="text-ink-3">Sin ejecuciones</span>;
  return (
    <span className="inline-flex items-center gap-2">
      <StatusDot status={status} pulse />
      {EXEC_LABEL[status] ?? status}
    </span>
  );
}

export function Notice({ tone = 'error', children }: { tone?: 'error' | 'ok' | 'info'; children: ReactNode }) {
  const cls = tone === 'error' ? 'border-err/40 text-err' : tone === 'ok' ? 'border-ok/40 text-ok' : 'border-line text-ink-2';
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`rounded-md border bg-surface px-3 py-2 text-[14px] ${cls}`}>
      {children}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="px-6 py-14 text-center">
      <p className="font-medium">{title}</p>
      {children && <div className="mt-1 text-ink-2 max-w-[48ch] mx-auto">{children}</div>}
    </div>
  );
}
