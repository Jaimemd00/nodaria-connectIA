import * as webpush from 'web-push';
import type { FastifyBaseLogger } from 'fastify';
import { withWorkspace, type Db } from '../db.js';

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  /** Botones de la notificación (aprobar/denegar, F5). */
  actions?: { action: string; title: string }[];
  data?: Record<string, unknown>;
}

/** Notificaciones push (Web Push con VAPID). Las claves se generan una vez y se guardan en la base. */
export class PushService {
  private keys: { publicKey: string; privateKey: string } | null = null;

  constructor(private db: Db, private subject: string, private log: FastifyBaseLogger) {}

  async init() {
    const { rows } = await this.db.query<{ value: string }>("SELECT value FROM app_settings WHERE key = 'vapid'");
    if (rows[0]) this.keys = JSON.parse(rows[0].value);
    else {
      const k = webpush.generateVAPIDKeys();
      await this.db.query("INSERT INTO app_settings (key, value) VALUES ('vapid', $1) ON CONFLICT (key) DO NOTHING", [JSON.stringify(k)]);
      const again = await this.db.query<{ value: string }>("SELECT value FROM app_settings WHERE key = 'vapid'");
      this.keys = JSON.parse(again.rows[0].value);
    }
  }

  publicKey() {
    return this.keys?.publicKey ?? null;
  }

  /** Envía a los dispositivos de un workspace (opcionalmente solo a ciertos usuarios). Devuelve cuántos lo recibieron. */
  async send(workspaceId: string, payload: PushPayload, userIds?: string[]): Promise<number> {
    if (!this.keys) return 0;
    const subs = await withWorkspace(this.db, workspaceId, (tx) =>
      tx.query<{ id: string; endpoint: string; p256dh: string; auth: string }>(
        `SELECT id, endpoint, p256dh, auth FROM push_subscriptions ${userIds ? 'WHERE user_id = ANY($1)' : ''}`,
        userIds ? [userIds] : [],
      ),
    );
    let sent = 0;
    await Promise.all(
      subs.rows.map(async (s) => {
        try {
          await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), {
            vapidDetails: { subject: this.subject, publicKey: this.keys!.publicKey, privateKey: this.keys!.privateKey },
            TTL: 3600,
            urgency: 'high',
          });
          sent++;
        } catch (err) {
          const code = (err as { statusCode?: number }).statusCode;
          if (code === 404 || code === 410) {
            // El navegador retiró la suscripción: se borra.
            await withWorkspace(this.db, workspaceId, (tx) => tx.query('DELETE FROM push_subscriptions WHERE id = $1', [s.id]));
          } else this.log.warn({ code }, 'push');
        }
      }),
    );
    return sent;
  }
}
