import { createHmac } from 'node:crypto';
import { incidentText } from '@nodaria/connect-shared';
import type { FastifyBaseLogger } from 'fastify';
import { withWorkspace, type Db } from '../db.js';
import type { ShieldClient } from '../shield.js';
import type { PushService } from './push.js';
import { useSecret } from './secret-use.js';

export interface IncidentMsg {
  id: string;
  title: string;
  detail: string | null;
  client: string | null;
  severity: string;
  status: string;
  link: string | null;
  opened_at: string;
}

export interface Channel {
  id: string;
  kind: 'push' | 'telegram' | 'webhook';
  name: string;
  config: { chat_id?: string; url?: string };
  secret_name: string | null;
  enabled: boolean;
}

/** Envía avisos por cada canal. Nunca incluye datos de las ejecuciones: solo qué ha pasado y dónde mirarlo. */
export class Notifier {
  constructor(
    private db: Db,
    private shield: ShieldClient,
    private push: PushService,
    private publicUrl: string,
    private log: FastifyBaseLogger,
  ) {}

  url(link: string | null) {
    return link ? `${this.publicUrl.replace(/\/$/, '')}/${link.replace(/^\//, '')}` : this.publicUrl;
  }

  async send(workspaceId: string, ch: Channel, inc: IncidentMsg): Promise<void> {
    let error: string | null = null;
    try {
      if (ch.kind === 'push') {
        await this.push.send(workspaceId, {
          title: inc.status === 'resolved' ? `Resuelto · ${inc.title}` : inc.title,
          body: [inc.client, inc.detail].filter(Boolean).join(' · ') || 'Abre Connect IA para ver el detalle',
          url: this.url(inc.link),
          tag: `incident-${inc.id}`,
        });
      } else if (ch.kind === 'telegram') {
        const token = await useSecret(this.db, this.shield, workspaceId, ch.secret_name!, 'alerts.telegram', { channel: ch.id });
        const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chat_id: ch.config.chat_id, text: `${incidentText(inc)}\n${this.url(inc.link)}`, disable_web_page_preview: true }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) throw new Error(`Telegram respondió ${res.status}`);
      } else if (ch.kind === 'webhook') {
        const body = JSON.stringify({ type: 'incident', incident: { ...inc, url: this.url(inc.link) } });
        const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'NodariaConnect/1.0' };
        if (ch.secret_name) {
          const key = await useSecret(this.db, this.shield, workspaceId, ch.secret_name, 'alerts.webhook', { channel: ch.id });
          headers['x-connect-signature'] = `sha256=${createHmac('sha256', key).update(body).digest('hex')}`;
        }
        const res = await fetch(ch.config.url!, { method: 'POST', headers, body, signal: AbortSignal.timeout(10_000) });
        if (!res.ok) throw new Error(`El webhook respondió ${res.status}`);
      }
    } catch (err) {
      error = (err as Error).message.slice(0, 200);
      this.log.warn({ channel: ch.id, error }, 'aviso no enviado');
    }
    await withWorkspace(this.db, workspaceId, (tx) =>
      tx.query('UPDATE alert_channels SET last_error = $2, last_sent_at = CASE WHEN $2::text IS NULL THEN now() ELSE last_sent_at END WHERE id = $1', [ch.id, error]),
    );
    if (error) throw new Error(error);
  }
}
