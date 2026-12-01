/** Monitores, señales, avisos y notificaciones push (F3). */
import { randomBytes } from 'node:crypto';
import {
  CreateChannelBody,
  CreateMonitorBody,
  CreateRuleBody,
  CreateSourceBody,
  SignalBody,
} from '@nodaria/connect-shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, requireRole } from '../auth.js';
import { withWorkspace } from '../db.js';
import type { Deps } from '../deps.js';
import { now } from '../events.js';
import { assertPublicUrl } from '../ops/monitors.js';
import { sha256 } from './account.js';

const Id = z.object({ id: z.string().uuid() });
const MonitorPatch = z.object({
  paused: z.boolean().optional(),
  name: z.string().trim().min(1).max(80).optional(),
  keyword: z.string().trim().max(120).nullable().optional(),
  interval_s: z.coerce.number().int().min(30).max(3600).optional(),
});
const RulePatch = z.object({ enabled: z.boolean().optional(), channels: z.array(z.string().uuid()).max(10).optional() });
const PushSub = z.object({
  endpoint: z.url().max(1000),
  keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
  device: z.string().max(120).optional(),
});

/**
 * Saca de lo recibido solo lo que se guarda. Las plataformas que no dejan elegir el cuerpo
 * (WooCommerce, Shopify, Stripe…) mandan el evento por la URL: ?event=pedido&value_from=total
 * toma el número del campo «total» del JSON que envían; el resto del cuerpo se descarta.
 */
export function signalInput(raw: unknown, query: Record<string, string>) {
  const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const pick = (path: string) => path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), body);
  const value = typeof body.value === 'number' || typeof body.value === 'string' ? body.value : query.value_from ? pick(query.value_from) : query.value;
  const label = typeof body.label === 'string' ? body.label : query.label_from ? pick(query.label_from) : query.label;
  return {
    event: typeof body.event === 'string' ? body.event : query.event,
    value: value === undefined || value === null || value === '' ? undefined : value,
    label: label === undefined || label === null ? undefined : String(label).slice(0, 80),
  };
}

export default async function opsRoutes(app: FastifyInstance, deps: Deps) {
  const { db, verifier, shield, alerts, monitors, push, notifier, bus, config } = deps;
  const auth = authenticate(verifier);
  const ws = <T>(wsId: string, fn: Parameters<typeof withWorkspace<T>>[2]) => withWorkspace(db, wsId, fn);

  // ================= monitores =================
  app.get('/v1/monitors', { preHandler: auth }, async (req) => {
    const { rows } = await ws(req.user.workspaceId, (tx) =>
      tx.query(
        `SELECT m.id, m.client, m.name, m.url, m.keyword, m.expect_status, m.interval_s, m.paused, m.status, m.latency_ms,
                m.last_error, m.last_checked_at, m.last_change_at, m.cert_expires_at, m.cert_issuer,
                (SELECT round(100.0 * avg(ok::int), 2)::float FROM monitor_checks c WHERE c.monitor_id = m.id AND c.at > now() - interval '24 hours') AS uptime_24h,
                (SELECT round(100.0 * avg(ok::int), 2)::float FROM monitor_checks c WHERE c.monitor_id = m.id AND c.at > now() - interval '30 days') AS uptime_30d,
                COALESCE((SELECT json_agg(json_build_object('ok', ok, 'ms', ms, 'at', at) ORDER BY at)
                            FROM (SELECT ok, ms, at FROM monitor_checks c WHERE c.monitor_id = m.id ORDER BY at DESC LIMIT 48) t), '[]') AS recent
           FROM monitors m ORDER BY m.client, m.name`,
      ),
    );
    return { monitors: rows };
  });

  app.post('/v1/monitors', { preHandler: [auth, requireRole('editor')] }, async (req, reply) => {
    const body = CreateMonitorBody.parse(req.body);
    try {
      await assertPublicUrl(body.url, config.ALLOW_PRIVATE_MONITORS);
    } catch (err) {
      return reply.code(400).send({ error: `No se puede vigilar esa dirección: ${(err as Error).message}` });
    }
    const { rows } = await ws(req.user.workspaceId, (tx) =>
      tx.query(
        'INSERT INTO monitors (workspace_id, client, name, url, keyword, expect_status, interval_s) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
        [req.user.workspaceId, body.client, body.name, body.url, body.keyword, body.expect_status, body.interval_s],
      ),
    );
    await shield.audit(req.user.workspaceId, req.user.id, 'monitor.created', `monitor:${rows[0].id}`, { url: body.url });
    void monitors.checkById(req.user.workspaceId, rows[0].id).catch(() => {});
    return { id: rows[0].id };
  });

  app.patch('/v1/monitors/:id', { preHandler: [auth, requireRole('editor')] }, async (req) => {
    const { id } = Id.parse(req.params);
    const body = MonitorPatch.parse(req.body);
    const sets: string[] = [];
    const vals: unknown[] = [id];
    for (const [k, v] of Object.entries(body)) {
      if (v === undefined) continue;
      vals.push(v);
      sets.push(`${k} = $${vals.length}`);
    }
    if (sets.length) await ws(req.user.workspaceId, (tx) => tx.query(`UPDATE monitors SET ${sets.join(', ')} WHERE id = $1`, vals));
    return { ok: true };
  });

  app.delete('/v1/monitors/:id', { preHandler: [auth, requireRole('editor')] }, async (req) => {
    const { id } = Id.parse(req.params);
    await ws(req.user.workspaceId, (tx) => tx.query('DELETE FROM monitors WHERE id = $1', [id]));
    await shield.audit(req.user.workspaceId, req.user.id, 'monitor.deleted', `monitor:${id}`);
    return { ok: true };
  });

  app.post('/v1/monitors/:id/check', { preHandler: [auth, requireRole('operator')], config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const { id } = Id.parse(req.params);
    await monitors.checkById(req.user.workspaceId, id);
    return { ok: true };
  });

  // ================= señales =================
  app.get('/v1/signals/sources', { preHandler: auth }, async (req) => {
    const { rows } = await ws(req.user.workspaceId, (tx) =>
      tx.query(
        `SELECT s.id, s.client, s.name, s.token_hint, s.last_event_at, s.created_at,
                COALESCE((SELECT json_agg(json_build_object('event', event, 'count', n, 'sum', total))
                            FROM (SELECT event, count(*)::int AS n, sum(value)::float AS total FROM signal_events e
                                   WHERE e.source_id = s.id AND e.at > now() - interval '24 hours' GROUP BY event ORDER BY n DESC) t), '[]') AS last_24h
           FROM signal_sources s ORDER BY s.client, s.name`,
      ),
    );
    return { sources: rows };
  });

  app.get('/v1/signals/events', { preHandler: auth }, async (req) => {
    const q = z.object({ source: z.string().uuid().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    const { rows } = await ws(req.user.workspaceId, (tx) =>
      tx.query(
        `SELECT e.id::text, e.source_id, s.client, s.name AS source, e.event, e.value::float AS value, e.label, e.at
           FROM signal_events e JOIN signal_sources s ON s.id = e.source_id
          WHERE ($1::uuid IS NULL OR e.source_id = $1) ORDER BY e.at DESC LIMIT $2`,
        [q.source ?? null, q.limit],
      ),
    );
    return { events: rows };
  });

  const newSourceToken = () => `sig_${randomBytes(24).toString('base64url')}`;
  const hookUrl = (token: string) => `${config.PUBLIC_URL.replace(/\/$/, '')}/v1/hooks/${token}`;

  app.post('/v1/signals/sources', { preHandler: [auth, requireRole('editor')] }, async (req) => {
    const body = CreateSourceBody.parse(req.body);
    const token = newSourceToken();
    const { rows } = await ws(req.user.workspaceId, (tx) =>
      tx.query('INSERT INTO signal_sources (workspace_id, client, name, token_hash, token_hint) VALUES ($1,$2,$3,$4,$5) RETURNING id', [
        req.user.workspaceId,
        body.client,
        body.name,
        sha256(token),
        token.slice(-4),
      ]),
    );
    await shield.audit(req.user.workspaceId, req.user.id, 'signal_source.created', `signal_source:${rows[0].id}`);
    // La URL con el token se enseña una sola vez.
    return { id: rows[0].id, url: hookUrl(token) };
  });

  app.post('/v1/signals/sources/:id/rotate', { preHandler: [auth, requireRole('editor')] }, async (req) => {
    const { id } = Id.parse(req.params);
    const token = newSourceToken();
    await ws(req.user.workspaceId, (tx) => tx.query('UPDATE signal_sources SET token_hash = $2, token_hint = $3 WHERE id = $1', [id, sha256(token), token.slice(-4)]));
    await shield.audit(req.user.workspaceId, req.user.id, 'signal_source.rotated', `signal_source:${id}`);
    return { url: hookUrl(token) };
  });

  app.delete('/v1/signals/sources/:id', { preHandler: [auth, requireRole('editor')] }, async (req) => {
    const { id } = Id.parse(req.params);
    await ws(req.user.workspaceId, (tx) => tx.query('DELETE FROM signal_sources WHERE id = $1', [id]));
    return { ok: true };
  });

  /**
   * Punto de entrada público para cualquier plataforma (n8n, Make, Zapier, WooCommerce, PrestaShop, un cron…).
   * POST con JSON {event, value?, label?} o GET con ?event=…&value=… (para pings simples).
   * Solo se guarda el nombre del evento, un número y una etiqueta corta: nunca el cuerpo completo.
   */
  const receive = async (token: string, raw: unknown, query: Record<string, string>) => {
    const body = SignalBody.parse(signalInput(raw, query));
    const { rows } = await db.query<{ id: string; workspace_id: string; client: string }>(
      'SELECT id, workspace_id, client FROM signal_sources WHERE token_hash = $1',
      [sha256(token)],
    );
    const src = rows[0];
    if (!src) return null;
    await ws(src.workspace_id, async (tx) => {
      await tx.query('INSERT INTO signal_events (workspace_id, source_id, event, value, label) VALUES ($1,$2,$3,$4,$5)', [
        src.workspace_id,
        src.id,
        body.event,
        body.value ?? null,
        body.label ?? null,
      ]);
      await tx.query('UPDATE signal_sources SET last_event_at = now() WHERE id = $1', [src.id]);
    });
    bus.publish(src.workspace_id, { type: 'signal.received', sourceId: src.id, client: src.client, event: body.event, value: body.value ?? null, at: now() });
    return true;
  };
  const hookLimit = { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  // Algunas plataformas envían formularios en vez de JSON.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body as string)));
  });
  app.post('/v1/hooks/:token', hookLimit, async (req, reply) => {
    const { token } = z.object({ token: z.string().max(80) }).parse(req.params);
    const ok = await receive(token, req.body ?? {}, req.query as Record<string, string>);
    return ok ? reply.code(202).send({ ok: true }) : reply.code(404).send({ error: 'Fuente desconocida' });
  });
  app.get('/v1/hooks/:token', hookLimit, async (req, reply) => {
    const { token } = z.object({ token: z.string().max(80) }).parse(req.params);
    const ok = await receive(token, {}, { event: 'ping', ...(req.query as Record<string, string>) });
    return ok ? reply.code(202).send({ ok: true }) : reply.code(404).send({ error: 'Fuente desconocida' });
  });

  // ================= incidencias =================
  app.get('/v1/incidents', { preHandler: auth }, async (req) => {
    const q = z.object({ status: z.enum(['open', 'all']).default('open'), limit: z.coerce.number().int().min(1).max(200).default(100) }).parse(req.query);
    const { rows } = await ws(req.user.workspaceId, (tx) =>
      tx.query(
        `SELECT id, kind, title, detail, client, link, severity, status, occurrences, opened_at, last_seen_at, acknowledged_by, acknowledged_at, resolved_at, diagnosis
           FROM incidents WHERE ($1 = 'all' OR status <> 'resolved')
          ORDER BY (status = 'resolved'), CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, opened_at DESC LIMIT $2`,
        [q.status, q.limit],
      ),
    );
    const open = await ws(req.user.workspaceId, (tx) => tx.query<{ n: number }>("SELECT count(*)::int AS n FROM incidents WHERE status <> 'resolved'"));
    return { incidents: rows, open: open.rows[0].n };
  });

  app.post('/v1/incidents/:id/ack', { preHandler: [auth, requireRole('operator')] }, async (req) => {
    const { id } = Id.parse(req.params);
    const { rows } = await ws(req.user.workspaceId, (tx) =>
      tx.query(
        "UPDATE incidents SET status = 'acknowledged', acknowledged_by = $2, acknowledged_at = now() WHERE id = $1 AND status = 'open' RETURNING id, severity, title, client",
        [id, req.user.email],
      ),
    );
    if (rows[0]) bus.publish(req.user.workspaceId, { type: 'incident.updated', incidentId: id, status: 'acknowledged', severity: rows[0].severity, title: rows[0].title, client: rows[0].client, at: now() });
    return { ok: true };
  });

  app.post('/v1/incidents/:id/resolve', { preHandler: [auth, requireRole('operator')] }, async (req) => {
    const { id } = Id.parse(req.params);
    const { rows } = await ws(req.user.workspaceId, (tx) =>
      tx.query(
        "UPDATE incidents SET status = 'resolved', resolved_at = now(), detail = coalesce(detail, '') || $2 WHERE id = $1 AND status <> 'resolved' RETURNING id, severity, title, client",
        [id, ` · Cerrada a mano por ${req.user.email}`],
      ),
    );
    if (rows[0]) bus.publish(req.user.workspaceId, { type: 'incident.updated', incidentId: id, status: 'resolved', severity: rows[0].severity, title: rows[0].title, client: rows[0].client, at: now() });
    return { ok: true };
  });

  // ================= reglas =================
  app.get('/v1/alerts/rules', { preHandler: auth }, async (req) => {
    const { rows } = await ws(req.user.workspaceId, (tx) => tx.query('SELECT id, name, kind, scope, severity, channels, enabled, created_at FROM alert_rules ORDER BY created_at'));
    return { rules: rows };
  });

  app.post('/v1/alerts/rules', { preHandler: [auth, requireRole('editor')] }, async (req) => {
    const r = CreateRuleBody.parse(req.body);
    const { rows } = await ws(req.user.workspaceId, (tx) =>
      tx.query('INSERT INTO alert_rules (workspace_id, name, kind, scope, severity, channels, enabled) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [
        req.user.workspaceId,
        r.name,
        r.kind,
        r.scope,
        r.severity,
        r.channels,
        r.enabled,
      ]),
    );
    alerts.invalidate(req.user.workspaceId);
    await shield.audit(req.user.workspaceId, req.user.id, 'alert_rule.created', `alert_rule:${rows[0].id}`, { kind: r.kind });
    return { id: rows[0].id };
  });

  /** Crea las reglas que casi todo el mundo quiere, avisando por todos los canales existentes. */
  app.post('/v1/alerts/rules/recommended', { preHandler: [auth, requireRole('editor')] }, async (req) => {
    const created = await ws(req.user.workspaceId, async (tx) => {
      const ch = await tx.query<{ id: string }>('SELECT id FROM alert_channels WHERE enabled');
      const channels = ch.rows.map((c) => c.id);
      const have = new Set((await tx.query<{ kind: string }>('SELECT kind FROM alert_rules')).rows.map((r) => r.kind));
      const recs = [
        { name: 'Cualquier workflow falla', kind: 'execution_failed', severity: 'warning', scope: {} },
        { name: 'Un n8n de cliente no responde', kind: 'instance_down', severity: 'critical', scope: {} },
        { name: 'Una web o API cae', kind: 'monitor_down', severity: 'critical', scope: {} },
        { name: 'Certificado SSL a menos de 14 días', kind: 'cert_expiring', severity: 'warning', scope: { days: 14 } },
        { name: 'Una web tarda más de 3 s', kind: 'monitor_slow', severity: 'info', scope: { ms: 3000 } },
        { name: 'Dominio a menos de 30 días de caducar', kind: 'domain_expiring', severity: 'warning', scope: { days: 30 } },
        { name: 'Servidor con el disco o la memoria al 90 %', kind: 'host_resource', severity: 'warning', scope: { percent: 90 } },
        { name: 'Un servidor deja de informar 15 min', kind: 'host_silent', severity: 'critical', scope: { hours: 0.25 } },
        { name: 'Pulso detecta un problema crítico', kind: 'pulso_finding', severity: 'critical', scope: { min_severity: 'critica' } },
      ].filter((r) => !have.has(r.kind));
      for (const r of recs) {
        await tx.query('INSERT INTO alert_rules (workspace_id, name, kind, scope, severity, channels) VALUES ($1,$2,$3,$4,$5,$6)', [
          req.user.workspaceId,
          r.name,
          r.kind,
          r.scope,
          r.severity,
          channels,
        ]);
      }
      return recs.length;
    });
    alerts.invalidate(req.user.workspaceId);
    return { created };
  });

  app.patch('/v1/alerts/rules/:id', { preHandler: [auth, requireRole('editor')] }, async (req) => {
    const { id } = Id.parse(req.params);
    const b = RulePatch.parse(req.body);
    await ws(req.user.workspaceId, (tx) =>
      tx.query('UPDATE alert_rules SET enabled = COALESCE($2, enabled), channels = COALESCE($3, channels) WHERE id = $1', [id, b.enabled ?? null, b.channels ?? null]),
    );
    alerts.invalidate(req.user.workspaceId);
    return { ok: true };
  });

  app.delete('/v1/alerts/rules/:id', { preHandler: [auth, requireRole('editor')] }, async (req) => {
    const { id } = Id.parse(req.params);
    await ws(req.user.workspaceId, (tx) => tx.query('DELETE FROM alert_rules WHERE id = $1', [id]));
    alerts.invalidate(req.user.workspaceId);
    return { ok: true };
  });

  // ================= canales =================
  app.get('/v1/alerts/channels', { preHandler: auth }, async (req) => {
    const { rows } = await ws(req.user.workspaceId, (tx) =>
      tx.query('SELECT id, kind, name, config, secret_name, enabled, last_error, last_sent_at, created_at FROM alert_channels ORDER BY created_at'),
    );
    return { channels: rows };
  });

  app.post('/v1/alerts/channels', { preHandler: [auth, requireRole('admin')] }, async (req) => {
    const c = CreateChannelBody.parse(req.body);
    const cfg = c.kind === 'telegram' ? { chat_id: c.chat_id } : c.kind === 'webhook' ? { url: c.url } : {};
    const secret = c.kind === 'push' ? null : (c.secret_name ?? null);
    const { rows } = await ws(req.user.workspaceId, (tx) =>
      tx.query('INSERT INTO alert_channels (workspace_id, kind, name, config, secret_name) VALUES ($1,$2,$3,$4,$5) RETURNING id', [
        req.user.workspaceId,
        c.kind,
        c.name,
        cfg,
        secret,
      ]),
    );
    await shield.audit(req.user.workspaceId, req.user.id, 'alert_channel.created', `alert_channel:${rows[0].id}`, { kind: c.kind });
    return { id: rows[0].id };
  });

  app.delete('/v1/alerts/channels/:id', { preHandler: [auth, requireRole('admin')] }, async (req) => {
    const { id } = Id.parse(req.params);
    await ws(req.user.workspaceId, async (tx) => {
      await tx.query('DELETE FROM alert_channels WHERE id = $1', [id]);
      await tx.query('UPDATE alert_rules SET channels = array_remove(channels, $1::uuid)', [id]);
    });
    alerts.invalidate(req.user.workspaceId);
    return { ok: true };
  });

  app.post('/v1/alerts/channels/:id/test', { preHandler: [auth, requireRole('operator')], config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { id } = Id.parse(req.params);
    const { rows } = await ws(req.user.workspaceId, (tx) => tx.query('SELECT id, kind, name, config, secret_name, enabled FROM alert_channels WHERE id = $1', [id]));
    if (!rows[0]) return reply.code(404).send({ error: 'Canal no encontrado' });
    try {
      await notifier.send(req.user.workspaceId, rows[0], {
        id: 'prueba',
        title: 'Aviso de prueba de Connect IA',
        detail: `Enviado por ${req.user.email}. Si lo ves, el canal funciona.`,
        client: null,
        severity: 'info',
        status: 'open',
        link: '#/avisos',
        opened_at: new Date().toISOString(),
      });
      return { ok: true };
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message });
    }
  });

  // ================= push =================
  app.get('/v1/push/key', { preHandler: auth }, async () => ({ publicKey: push.publicKey() }));

  app.post('/v1/push/subscribe', { preHandler: auth }, async (req) => {
    const s = PushSub.parse(req.body);
    await db.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [s.endpoint]);
    await ws(req.user.workspaceId, (tx) =>
      tx.query('INSERT INTO push_subscriptions (workspace_id, user_id, endpoint, p256dh, auth, device) VALUES ($1,$2,$3,$4,$5,$6)', [
        req.user.workspaceId,
        req.user.id,
        s.endpoint,
        s.keys.p256dh,
        s.keys.auth,
        s.device ?? null,
      ]),
    );
    return { ok: true };
  });

  app.delete('/v1/push/subscribe', { preHandler: auth }, async (req) => {
    const { endpoint } = z.object({ endpoint: z.string().max(1000) }).parse(req.body);
    await ws(req.user.workspaceId, (tx) => tx.query('DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2', [endpoint, req.user.id]));
    return { ok: true };
  });

  app.get('/v1/push/devices', { preHandler: auth }, async (req) => {
    const { rows } = await ws(req.user.workspaceId, (tx) =>
      tx.query('SELECT id, device, created_at FROM push_subscriptions WHERE user_id = $1 ORDER BY created_at DESC', [req.user.id]),
    );
    return { devices: rows };
  });

  app.post('/v1/push/test', { preHandler: auth, config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (req) => {
    const sent = await push.send(req.user.workspaceId, { title: 'Connect IA', body: 'Las notificaciones funcionan en este dispositivo.', url: `${config.PUBLIC_URL}/#/avisos`, tag: 'test' }, [req.user.id]);
    return { sent };
  });
}
