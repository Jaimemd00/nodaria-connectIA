import { Bot, Check, Clock, UserRound, X, MessageCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { roleAtLeast } from '@nodaria/connect-shared';
import { Empty, Notice, PageHeader } from '../components/ui';
import { api, useAuth } from '../lib/api';
import { ago } from '../lib/format';
import { onLive } from '../lib/live';

interface Approval {
  id: string;
  action: string;
  client: string;
  summary: string;
  reason: string | null;
  requester_label: string;
  via: 'panel' | 'mcp' | 'agent';
  conversation_id?: string | null;
  status: 'pending' | 'approved' | 'denied' | 'expired' | 'failed';
  decided_by: string | null;
  decided_at: string | null;
  result: string | null;
  created_at: string;
  expires_at: string;
}

const STATUS = {
  pending: { label: 'Pendiente', cls: 'bg-wait/20 text-ink' },
  approved: { label: 'Aprobada', cls: 'bg-ok/15 text-ok' },
  denied: { label: 'Denegada', cls: 'bg-sunken text-ink-2' },
  expired: { label: 'Caducada', cls: 'bg-sunken text-ink-3' },
  failed: { label: 'Aprobada, pero falló', cls: 'bg-err/15 text-err' },
};

export default function Approvals() {
  const isAdmin = roleAtLeast(useAuth((s) => s.session!.role), 'admin');
  const [all, setAll] = useState(false);
  const [list, setList] = useState<Approval[] | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const load = () => api<{ approvals: Approval[] }>('GET', `/v1/approvals?status=${all ? 'all' : 'pending'}`).then((r) => setList(r.approvals));
  useEffect(() => {
    load().catch((e) => setMsg({ tone: 'error', text: e.message }));
    return onLive((e) => e.type === 'approval.updated' && load());
  }, [all]);

  const decide = async (a: Approval, d: 'approve' | 'deny') => {
    try {
      const r = await api<{ status: string; result: string | null }>('POST', `/v1/approvals/${a.id}/${d}`);
      setMsg({ tone: r.status === 'failed' ? 'error' : 'ok', text: d === 'deny' ? 'Denegada' : r.status === 'failed' ? `Aprobada, pero n8n respondió: ${r.result}` : `Aprobada y hecha. ${r.result ?? ''}` });
    } catch (err) {
      setMsg({ tone: 'error', text: (err as Error).message });
    }
    load();
  };

  return (
    <div className="pb-10">
      <PageHeader
        title="Aprobaciones"
        description="Acciones que alguien (un operador o un agente de IA) ha pedido hacer en los n8n de tus clientes y necesitan el visto bueno de un administrador. También puedes decidir desde la notificación del móvil."
      />
      <div className="px-5 md:px-10 space-y-3 max-w-[900px]">
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
        <label className="flex items-center gap-2 text-[14px] text-ink-2">
          <input type="checkbox" className="size-4" checked={all} onChange={(e) => setAll(e.target.checked)} /> Ver también las ya decididas
        </label>
        {list === null ? (
          <div className="panel"><Empty title="Cargando…" /></div>
        ) : list.length === 0 ? (
          <div className="panel">
            <Empty title="Nada pendiente">Cuando un agente conectado por MCP o un operador pida reintentar, parar o activar algo, aparecerá aquí.</Empty>
          </div>
        ) : (
          <ul className="space-y-2">
            {list.map((a) => (
              <li key={a.id} className="panel p-4">
                <div className="flex flex-wrap items-start gap-3">
                  <span className={`grid place-items-center size-9 rounded-full ${a.via !== 'panel' ? 'bg-cobalt-soft text-cobalt' : 'bg-sunken text-ink-2'}`} aria-hidden="true">
                    {a.via === 'agent' ? <MessageCircle className="size-5" /> : a.via === 'mcp' ? <Bot className="size-5" /> : <UserRound className="size-5" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">{a.summary}</div>
                    <div className="text-[14px] text-ink-2">
                      Lo pide {a.requester_label}
                      {a.via === 'agent' && a.client && <> · cliente de {a.client} en el chat de la tienda</>}
                    </div>
                    {a.reason && <p className="mt-1 text-[14px] border-l-2 border-line pl-2 text-ink-2">«{a.reason}»</p>}
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[13px] text-ink-3">
                      <span className={`rounded px-2 py-0.5 font-medium ${STATUS[a.status].cls}`}>{STATUS[a.status].label}</span>
                      <span>{ago(a.created_at)}</span>
                      {a.status === 'pending' && (
                        <span className="inline-flex items-center gap-1">
                          <Clock className="size-3.5" /> caduca {ago(a.expires_at)}
                        </span>
                      )}
                      {a.decided_by && <span>· {a.decided_by}</span>}
                      {a.result && <span>· {a.result}</span>}
                    </div>
                  </div>
                  {a.status === 'pending' && isAdmin && (
                    <div className="flex gap-2 w-full sm:w-auto">
                      <button className="btn btn-line flex-1 sm:flex-none" onClick={() => decide(a, 'deny')}>
                        <X className="size-4" /> Denegar
                      </button>
                      <button className="btn btn-primary flex-1 sm:flex-none" onClick={() => decide(a, 'approve')}>
                        <Check className="size-4" /> Aprobar
                      </button>
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
