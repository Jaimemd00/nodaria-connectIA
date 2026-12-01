/**
 * Motor de avisos: convierte lo que pasa (ejecuciones, n8n caídos, webs caídas, certificados,
 * señales que dejan de llegar) en incidencias, y avisa por los canales de cada regla.
 *
 * - Una incidencia por regla y sujeto: si sigue fallando, se cuentan las repeticiones sin volver a avisar.
 * - Se resuelve sola cuando el sujeto se recupera (el workflow vuelve a ir bien, la web responde…).
 */
import { scopeMatches, type LiveEvent, type RuleKind, type RuleScope } from '@nodaria/connect-shared';
import type { FastifyBaseLogger } from 'fastify';
import { withWorkspace, type Db } from '../db.js';
import { now, type EventBus } from '../events.js';
import type { Channel, IncidentMsg, Notifier } from './notifier.js';

export interface Rule {
  id: string;
  name: string;
  kind: RuleKind;
  scope: RuleScope;
  severity: string;
  channels: string[];
}

export interface Trigger {
  subject: string;
  title: string;
  detail?: string | null;
  client?: string | null;
  link?: string | null;
}

const FAILED = new Set(['error', 'crashed']);

export class AlertEngine {
  private rules = new Map<string, { at: number; rules: Rule[] }>();
  private timer: NodeJS.Timeout | null = null;
  private off: (() => void) | null = null;

  constructor(
    private db: Db,
    private bus: EventBus,
    private notifier: Notifier,
    private log: FastifyBaseLogger,
  ) {}

  start(periodMs = 60_000) {
    this.off = this.bus.onAny((ws, e) => void this.onEvent(ws, e).catch((err) => this.log.warn({ err }, 'avisos')));
    this.timer = setInterval(() => void this.periodic().catch((err) => this.log.warn({ err }, 'avisos periódicos')), periodMs);
  }

  stop() {
    this.off?.();
    if (this.timer) clearInterval(this.timer);
  }

  /** Olvida las reglas cacheadas de un workspace (tras crear, editar o borrar una). */
  invalidate(workspaceId: string) {
    this.rules.delete(workspaceId);
  }

  private async rulesOf(ws: string, kind: RuleKind): Promise<Rule[]> {
    let hit = this.rules.get(ws);
    if (!hit || Date.now() - hit.at > 30_000) {
      const { rows } = await withWorkspace(this.db, ws, (tx) =>
        tx.query<Rule>('SELECT id, name, kind, scope, severity, channels FROM alert_rules WHERE enabled'),
      );
      hit = { at: Date.now(), rules: rows };
      this.rules.set(ws, hit);
    }
    return hit.rules.filter((r) => r.kind === kind);
  }

  // ---------- eventos en vivo ----------
  async onEvent(ws: string, e: LiveEvent) {
    if (e.type === 'execution.updated') {
      const subject = `exec:${e.instanceId}:${e.workflowId}`;
      if (FAILED.has(e.status)) {
        for (const r of await this.rulesOf(ws, 'execution_failed')) {
          if (!scopeMatches(r.scope, { client: e.client, instance_id: e.instanceId, workflow_id: e.workflowId })) continue;
          await this.open(ws, r, {
            subject,
            title: `Falla «${e.workflowName}»`,
            detail: e.error ?? 'La ejecución ha terminado con error',
            client: e.client,
            link: `#/workflows/${e.instanceId}/${e.workflowId}?exec=${e.executionId}`,
          });
        }
      } else if (e.status === 'success') await this.resolve(ws, subject, 'Ha vuelto a ejecutarse bien');
    } else if (e.type === 'instance.health') {
      const subject = `inst:${e.instanceId}`;
      if (e.status === 'offline' || e.status === 'unauthorized') {
        const inst = await withWorkspace(this.db, ws, (tx) =>
          tx.query<{ name: string; client: string }>('SELECT name, client FROM n8n_instances WHERE id = $1', [e.instanceId]),
        );
        const i = inst.rows[0];
        if (!i) return;
        for (const r of await this.rulesOf(ws, 'instance_down')) {
          if (!scopeMatches(r.scope, { client: i.client, instance_id: e.instanceId })) continue;
          await this.open(ws, r, {
            subject,
            title: e.status === 'unauthorized' ? `El n8n de ${i.client} rechaza la clave de API` : `El n8n de ${i.client} no responde`,
            detail: e.error ?? null,
            client: i.client,
            link: '#/instancias',
          });
        }
      } else if (e.status === 'online') await this.resolve(ws, subject, 'Vuelve a responder');
    } else if (e.type === 'monitor.updated') {
      const subject = `mon:${e.monitorId}`;
      if (e.status === 'down') {
        const m = await withWorkspace(this.db, ws, (tx) => tx.query<{ name: string; url: string }>('SELECT name, url FROM monitors WHERE id = $1', [e.monitorId]));
        if (!m.rows[0]) return;
        for (const r of await this.rulesOf(ws, 'monitor_down')) {
          if (!scopeMatches(r.scope, { client: e.client, monitor_id: e.monitorId })) continue;
          await this.open(ws, r, { subject, title: `${m.rows[0].name} está caída`, detail: e.error, client: e.client, link: '#/monitores' });
        }
      } else if (e.status === 'up') await this.resolve(ws, subject, 'Vuelve a responder');
      // Lentitud: se avisa cuando supera el umbral de la regla (3 s por defecto).
      if (e.latencyMs !== null && e.status !== 'down') {
        const slowSubject = `slow:${e.monitorId}`;
        for (const r of await this.rulesOf(ws, 'monitor_slow')) {
          if (!scopeMatches(r.scope, { client: e.client, monitor_id: e.monitorId })) continue;
          const limit = r.scope.ms ?? 3000;
          if (e.latencyMs > limit) {
            const m = await withWorkspace(this.db, ws, (tx) => tx.query<{ name: string }>('SELECT name FROM monitors WHERE id = $1', [e.monitorId]));
            await this.open(ws, r, {
              subject: slowSubject,
              title: `${m.rows[0]?.name ?? 'Una web'} va lenta (${(e.latencyMs / 1000).toFixed(1).replace('.', ',')} s)`,
              detail: `Tarda más de ${(limit / 1000).toFixed(1).replace('.', ',')} s en responder. Puede ser el servidor o un pico de visitas.`,
              client: e.client,
              link: '#/monitores',
            });
          } else if (e.latencyMs < limit * 0.8) await this.resolve(ws, slowSubject, 'Vuelve a responder rápido', r.id);
        }
      }
    }
  }

  /** Servidores (disco, memoria, silencio) y dominios a punto de caducar. */
  private async periodicPulso() {
    const { rows: wss } = await this.db.query<{ workspace_id: string }>(
      "SELECT DISTINCT workspace_id FROM alert_rules WHERE enabled AND kind IN ('host_resource','host_silent','domain_expiring')",
    );
    for (const { workspace_id: ws } of wss) {
      const hosts = await withWorkspace(this.db, ws, (tx) =>
        tx.query<{ id: string; name: string; client: string; disk_pct: number | null; mem_pct: number | null; last_report_at: Date | null }>(
          'SELECT id, name, client, disk_pct::float, mem_pct::float, last_report_at FROM hosts',
        ),
      );
      for (const h of hosts.rows) {
        for (const r of await this.rulesOf(ws, 'host_resource')) {
          if (!scopeMatches(r.scope, { client: h.client, host_id: h.id })) continue;
          const limit = r.scope.percent ?? 90;
          const subject = `host:${h.id}:res`;
          const worst = Math.max(h.disk_pct ?? 0, h.mem_pct ?? 0);
          if (h.last_report_at && worst >= limit) {
            const what = (h.disk_pct ?? 0) >= limit ? `el disco está al ${Math.round(h.disk_pct!)} %` : `la memoria está al ${Math.round(h.mem_pct!)} %`;
            await this.open(ws, r, { subject, title: `${h.name}: ${what}`, detail: 'Si se llena, la web y la base de datos dejan de funcionar. Libera espacio o amplía el servidor.', client: h.client, link: '#/vps' });
          } else if (worst < limit - 3) await this.resolve(ws, subject, 'Vuelve a tener margen', r.id);
        }
        for (const r of await this.rulesOf(ws, 'host_silent')) {
          if (!scopeMatches(r.scope, { client: h.client, host_id: h.id })) continue;
          const mins = (r.scope.hours ?? 0.25) * 60;
          const subject = `host:${h.id}:silent`;
          const idle = h.last_report_at ? (Date.now() - h.last_report_at.getTime()) / 60_000 : Infinity;
          if (idle >= mins && h.last_report_at) {
            await this.open(ws, r, { subject, title: `El servidor ${h.name} ha dejado de informar`, detail: `Último informe hace ${Math.round(idle)} min. Puede estar apagado o sin red.`, client: h.client, link: '#/vps' });
          } else if (idle < mins) await this.resolve(ws, subject, 'Vuelve a informar', r.id);
        }
      }
      for (const r of await this.rulesOf(ws, 'domain_expiring')) {
        const days = r.scope.days ?? 30;
        const sites = await withWorkspace(this.db, ws, (tx) =>
          tx.query<{ id: string; name: string; client: string; url: string; domain_expires_at: Date }>('SELECT id, name, client, url, domain_expires_at FROM sites WHERE domain_expires_at IS NOT NULL'),
        );
        for (const s of sites.rows) {
          if (!scopeMatches(r.scope, { client: s.client, site_id: s.id })) continue;
          const left = Math.floor((s.domain_expires_at.getTime() - Date.now()) / 86_400_000);
          const subject = `domain:${s.id}`;
          if (left <= days) {
            await this.open(ws, r, {
              subject,
              title: left < 0 ? `El dominio de ${s.name} ha caducado` : `El dominio de ${s.name} caduca en ${left} día${left === 1 ? '' : 's'}`,
              detail: 'Si no se renueva, la web y el correo desaparecen. Activa la renovación automática en el registrador.',
              client: s.client,
              link: `#/pulso/${s.id}`,
            });
          } else await this.resolve(ws, subject, 'Dominio renovado', r.id);
        }
      }
    }
  }

  /**
   * Abre una incidencia para las reglas de un tipo cuyo ámbito encaje (Pulso, servidores, dominios…).
   * `accept` filtra reglas con condiciones propias (p. ej. la gravedad mínima de Pulso).
   */
  async fire(
    ws: string,
    kind: RuleKind,
    ev: { client?: string | null; site_id?: string; host_id?: string; monitor_id?: string },
    t: Trigger,
    accept: (r: Rule) => boolean = () => true,
  ) {
    for (const r of await this.rulesOf(ws, kind)) {
      if (!scopeMatches(r.scope, ev) || !accept(r)) continue;
      await this.open(ws, r, t);
    }
  }

  // ---------- comprobaciones periódicas ----------
  async periodic() {
    await this.periodicPulso().catch((err) => this.log.warn({ err }, 'avisos de servidores y dominios'));
    const { rows: workspaces } = await this.db.query<{ workspace_id: string }>(
      "SELECT DISTINCT workspace_id FROM alert_rules WHERE enabled AND kind IN ('cert_expiring','signal_missing')",
    );
    for (const { workspace_id: ws } of workspaces) {
      for (const r of await this.rulesOf(ws, 'cert_expiring')) {
        const days = r.scope.days ?? 14;
        const { rows } = await withWorkspace(this.db, ws, (tx) =>
          tx.query<{ id: string; name: string; client: string; cert_expires_at: Date | null }>(
            'SELECT id, name, client, cert_expires_at FROM monitors WHERE cert_expires_at IS NOT NULL AND NOT paused',
          ),
        );
        for (const m of rows) {
          if (!scopeMatches(r.scope, { client: m.client, monitor_id: m.id })) continue;
          const left = Math.floor((m.cert_expires_at!.getTime() - Date.now()) / 86_400_000);
          const subject = `cert:${m.id}`;
          if (left <= days) {
            await this.open(ws, r, {
              subject,
              title: left < 0 ? `El certificado de ${m.name} ha caducado` : `El certificado de ${m.name} caduca en ${left} día${left === 1 ? '' : 's'}`,
              detail: 'Renueva el certificado (certbot renew) o revisa la renovación automática.',
              client: m.client,
              link: '#/monitores',
            });
          } else await this.resolve(ws, subject, 'Certificado renovado', r.id);
        }
      }
      for (const r of await this.rulesOf(ws, 'signal_missing')) {
        const { source_id, event, hours = 6 } = r.scope;
        const { rows } = await withWorkspace(this.db, ws, (tx) =>
          tx.query<{ name: string; client: string; last: Date }>(
            `SELECT s.name, s.client,
                    COALESCE((SELECT max(at) FROM signal_events e WHERE e.source_id = s.id AND ($2::text IS NULL OR e.event = $2)), s.created_at) AS last
               FROM signal_sources s WHERE s.id = $1`,
            [source_id, event ?? null],
          ),
        );
        const s = rows[0];
        if (!s) continue;
        const subject = `sig:${source_id}:${event ?? '*'}`;
        const idleH = (Date.now() - s.last.getTime()) / 3_600_000;
        if (idleH >= hours) {
          await this.open(ws, r, {
            subject,
            title: `${s.client}: ${hours} h sin ${event ? `«${event}»` : 'señales'} de ${s.name}`,
            detail: `Última señal hace ${Math.floor(idleH)} h. Puede que algo se haya parado.`,
            client: s.client,
            link: '#/senales',
          });
        } else await this.resolve(ws, subject, 'Vuelven a llegar señales', r.id);
      }
    }
  }

  // ---------- incidencias ----------
  private async open(ws: string, rule: Rule, t: Trigger) {
    const key = `${rule.id}|${t.subject}`;
    // ¿Se resolvió hace menos de 15 minutos? Entonces es intermitente: se reabre en silencio.
    const reopened = await withWorkspace(this.db, ws, (tx) =>
      tx.query<{ id: string; severity: string; title: string; client: string | null }>(
        `UPDATE incidents SET status = 'open', resolved_at = NULL, occurrences = occurrences + 1, last_seen_at = now(),
                episode_at = now(), detail = $2
          WHERE id = (SELECT id FROM incidents WHERE key = $1 AND status = 'resolved' AND resolved_at > now() - interval '15 minutes'
                       ORDER BY resolved_at DESC LIMIT 1)
            AND NOT EXISTS (SELECT 1 FROM incidents WHERE key = $1 AND status <> 'resolved')
          RETURNING id, severity, title, client`,
        [key, t.detail?.slice(0, 300) ?? null],
      ),
    );
    if (reopened.rows[0]) {
      const r = reopened.rows[0];
      this.bus.publish(ws, { type: 'incident.updated', incidentId: r.id, status: 'open', severity: r.severity, title: r.title, client: r.client, at: now() });
      return;
    }
    const { rows } = await withWorkspace(this.db, ws, (tx) =>
      tx.query<IncidentMsg & { inserted: boolean }>(
        `INSERT INTO incidents (workspace_id, rule_id, key, subject, kind, title, detail, client, link, severity)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (workspace_id, key) WHERE status <> 'resolved'
         DO UPDATE SET occurrences = incidents.occurrences + 1, last_seen_at = now(), detail = excluded.detail, link = excluded.link
         RETURNING id, title, detail, client, severity, status, link, opened_at, (xmax = 0) AS inserted`,
        [ws, rule.id, key, t.subject, rule.kind, t.title, t.detail?.slice(0, 300) ?? null, t.client ?? null, t.link ?? null, rule.severity],
      ),
    );
    const inc = rows[0];
    if (!inc.inserted) return;
    this.bus.publish(ws, { type: 'incident.updated', incidentId: inc.id, status: 'open', severity: inc.severity, title: inc.title, client: inc.client, at: now() });
    await this.notify(ws, rule.channels, inc);
  }

  /** Resuelve las incidencias abiertas de un sujeto (de todas las reglas, o de una). */
  async resolve(ws: string, subject: string, why: string, ruleId?: string) {
    const { rows } = await withWorkspace(this.db, ws, (tx) =>
      tx.query<IncidentMsg & { channels: string[]; brief: boolean }>(
        `UPDATE incidents i SET status = 'resolved', resolved_at = now(), detail = $3
           FROM alert_rules r
          WHERE i.subject = $1 AND i.status <> 'resolved' AND r.id = i.rule_id AND ($2::uuid IS NULL OR i.rule_id = $2)
          RETURNING i.id, i.title, i.detail, i.client, i.severity, i.status, i.link, i.opened_at, r.channels,
                    (i.episode_at > now() - interval '3 minutes') AS brief`,
        [subject, ruleId ?? null, why],
      ),
    );
    for (const inc of rows) {
      this.bus.publish(ws, { type: 'incident.updated', incidentId: inc.id, status: 'resolved', severity: inc.severity, title: inc.title, client: inc.client, at: now() });
      // Un fallo de menos de 3 minutos que se arregla solo no merece un segundo aviso.
      if (!inc.brief) await this.notify(ws, inc.channels, inc);
    }
  }

  private async notify(ws: string, channelIds: string[], inc: IncidentMsg) {
    if (!channelIds.length) return;
    const { rows } = await withWorkspace(this.db, ws, (tx) =>
      tx.query<Channel>('SELECT id, kind, name, config, secret_name, enabled FROM alert_channels WHERE id = ANY($1) AND enabled', [channelIds]),
    );
    await Promise.all(rows.map((ch) => this.notifier.send(ws, ch, inc).catch(() => {})));
  }
}
