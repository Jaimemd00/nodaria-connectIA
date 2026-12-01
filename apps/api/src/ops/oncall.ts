/**
 * Agente de guardia (G6): cuando se abre una incidencia, investiga con lo que Connect IA ya sabe
 * (fallos recientes, desde cuándo, si el n8n responde, el último error de la web), lo explica en
 * llano y, si hay un arreglo seguro, lo PROPONE: llega al móvil para aprobarlo con un toque.
 *
 * Nunca ejecuta nada por su cuenta. Si hay una clave de Claude guardada, redacta el resumen con IA
 * a partir de esos datos (sin datos de las ejecuciones ni del cliente).
 */
import type { LiveEvent } from '@nodaria/connect-shared';
import type { FastifyBaseLogger } from 'fastify';
import { chatWithTools, DEFAULT_MODELS, PROVIDER_SECRET } from '../ai/llm.js';
import type { Config } from '../config.js';
import { withWorkspace, type Db } from '../db.js';
import { now, type EventBus } from '../events.js';
import { endpoints } from '../pulso/engine.js';
import type { ShieldClient } from '../shield.js';
import type { ActionService } from './actions.js';
import { useSecret } from './secret-use.js';

export interface Diagnosis {
  summary: string;
  facts: string[];
  suggestion: string | null;
  approvalId: string | null;
  by: 'reglas' | 'ia';
  at: string;
}

/** Errores que suelen arreglarse solos al reintentar (red, límites de la API, caídas momentáneas). */
export const TRANSIENT = /(timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|socket hang up|rate.?limit|too many requests|\b429\b|\b50[234]\b|overloaded|temporarily|unavailable|try again)/i;
/** Errores que no se arreglan reintentando: credenciales, permisos, datos que no existen. */
export const PERSISTENT = /(unauthori[sz]ed|forbidden|\b401\b|\b403\b|invalid (api )?key|credential|permission|not found|\b404\b|does not exist|invalid|required|missing|syntax)/i;

const hace = (d: Date) => {
  const m = Math.round((Date.now() - d.getTime()) / 60_000);
  return m < 60 ? `hace ${m} min` : m < 48 * 60 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} días`;
};

export class OnCallAgent {
  private off: (() => void) | null = null;
  private busy = new Set<string>();

  constructor(
    private db: Db,
    private shield: ShieldClient,
    private bus: EventBus,
    private actions: ActionService,
    private config: Config,
    private log: FastifyBaseLogger,
  ) {}

  start() {
    this.off = this.bus.onAny((ws, e: LiveEvent) => {
      if (e.type === 'incident.updated' && e.status === 'open' && !this.busy.has(e.incidentId)) {
        this.busy.add(e.incidentId);
        void this.investigate(ws, e.incidentId)
          .catch((err) => this.log.warn({ err }, 'agente de guardia'))
          .finally(() => this.busy.delete(e.incidentId));
      }
    });
  }

  stop() {
    this.off?.();
  }

  async investigate(ws: string, incidentId: string): Promise<Diagnosis | null> {
    const { rows } = await withWorkspace(this.db, ws, (tx) =>
      tx.query<{ kind: string; subject: string; title: string; detail: string | null; client: string | null; occurrences: number; diagnosis: Diagnosis | null }>(
        'SELECT kind, subject, title, detail, client, occurrences, diagnosis FROM incidents WHERE id = $1',
        [incidentId],
      ),
    );
    const inc = rows[0];
    if (!inc || inc.diagnosis) return inc?.diagnosis ?? null;
    let d: Omit<Diagnosis, 'at' | 'by' | 'approvalId'> & { propose?: { instanceId: string; executionId: string } } = { summary: inc.title, facts: [], suggestion: null };

    if (inc.kind === 'execution_failed') {
      const [, instanceId, workflowId] = inc.subject.split(':');
      const facts = await withWorkspace(this.db, ws, async (tx) => {
        const fails = await tx.query<{ n: number; first: Date | null }>(
          "SELECT count(*)::int AS n, min(started_at) AS first FROM n8n_executions WHERE instance_id = $1 AND workflow_n8n_id = $2 AND status IN ('error','crashed') AND started_at > now() - interval '24 hours'",
          [instanceId, workflowId],
        );
        const ok = await tx.query<{ last: Date | null }>("SELECT max(started_at) AS last FROM n8n_executions WHERE instance_id = $1 AND workflow_n8n_id = $2 AND status = 'success'", [instanceId, workflowId]);
        const last = await tx.query<{ n8n_id: string; error_summary: string | null }>(
          "SELECT n8n_id, error_summary FROM n8n_executions WHERE instance_id = $1 AND workflow_n8n_id = $2 AND status IN ('error','crashed') ORDER BY started_at DESC NULLS LAST LIMIT 1",
          [instanceId, workflowId],
        );
        const inst = await tx.query<{ status: string }>('SELECT status FROM n8n_instances WHERE id = $1', [instanceId]);
        return { fails: fails.rows[0], lastOk: ok.rows[0]?.last ?? null, last: last.rows[0] ?? null, instStatus: inst.rows[0]?.status ?? 'unknown' };
      });
      const err = facts.last?.error_summary ?? inc.detail ?? '';
      d.facts.push(`${facts.fails.n} fallo${facts.fails.n === 1 ? '' : 's'} en las últimas 24 h${facts.fails.first ? `, el primero ${hace(facts.fails.first)}` : ''}.`);
      d.facts.push(facts.lastOk ? `La última vez que fue bien: ${hace(facts.lastOk)}.` : 'No consta ninguna ejecución correcta reciente.');
      if (err) d.facts.push(`Motivo: ${err.slice(0, 160)}`);
      d.facts.push(facts.instStatus === 'online' ? 'El n8n del cliente responde con normalidad.' : `El n8n del cliente está ${facts.instStatus === 'offline' ? 'caído' : 'con problemas'}.`);
      if (facts.instStatus !== 'online') {
        d.summary = 'El fallo viene del servidor de automatizaciones, no del workflow.';
        d.suggestion = 'Revisar que el n8n del cliente esté encendido y accesible; los reintentos no servirán hasta entonces.';
      } else if (TRANSIENT.test(err) && facts.fails.n <= 5 && facts.last) {
        d.summary = 'Parece un fallo momentáneo (red o límite del servicio externo).';
        d.suggestion = 'Reintentar la última ejecución fallida.';
        d.propose = { instanceId, executionId: facts.last.n8n_id };
      } else if (PERSISTENT.test(err)) {
        d.summary = 'El fallo se repetirá: es de credenciales, permisos o datos que faltan.';
        d.suggestion = 'Revisar las credenciales o la configuración del nodo indicado; reintentar no lo arreglará.';
      } else if (facts.fails.n > 5) {
        d.summary = 'Falla de forma continua desde hace un rato.';
        d.suggestion = 'Abrir el workflow y revisar el nodo indicado. Si hace daño (correos repetidos, cobros), desactivarlo mientras tanto.';
      } else {
        d.summary = 'Fallo puntual del workflow.';
        d.suggestion = 'Si vuelve a pasar, revisar el nodo indicado.';
      }
    } else if (inc.kind === 'monitor_down' || inc.kind === 'monitor_slow') {
      const id = inc.subject.split(':')[1];
      const m = await withWorkspace(this.db, ws, (tx) =>
        tx.query<{ url: string; last_error: string | null; cert_expires_at: Date | null; up24: number | null; last_ok: Date | null }>(
          `SELECT url, last_error, cert_expires_at, (SELECT 100.0 * avg(ok::int) FROM monitor_checks c WHERE c.monitor_id = m.id AND c.at > now() - interval '24 hours')::float AS up24,
                  (SELECT max(at) FROM monitor_checks c WHERE c.monitor_id = m.id AND c.ok) AS last_ok FROM monitors m WHERE id = $1`,
          [id],
        ),
      );
      const x = m.rows[0];
      if (x) {
        const e = x.last_error ?? '';
        if (x.last_ok) d.facts.push(`Respondió bien por última vez ${hace(x.last_ok)}.`);
        if (x.up24 !== null) d.facts.push(`Disponible el ${x.up24.toFixed(1).replace('.', ',')} % de las últimas 24 h.`);
        if (e) d.facts.push(`Lo que se ve: ${e}.`);
        if (/certificado|CERT|SSL/i.test(e) || (x.cert_expires_at && x.cert_expires_at.getTime() < Date.now())) {
          d.summary = 'La web cae por el certificado de seguridad.';
          d.suggestion = 'Renovar el certificado (certbot renew) y reiniciar Nginx.';
        } else if (/dominio|ENOTFOUND|resolver/i.test(e)) {
          d.summary = 'El dominio no resuelve: puede haber caducado o tener mal el DNS.';
          d.suggestion = 'Comprobar el dominio en el registrador y los registros DNS.';
        } else if (/Respondió 5\d\d|rechazada|cortó/i.test(e)) {
          d.summary = 'El servidor responde con error: la web (PHP, Node) o la base de datos se han parado.';
          d.suggestion = 'Entrar al servidor y reiniciar el servicio (pm2 restart / systemctl restart); mirar el espacio en disco.';
        } else if (/Sin respuesta|agotado|inalcanzable/i.test(e)) {
          d.summary = 'El servidor no contesta: puede estar apagado, saturado o sin red.';
          d.suggestion = 'Comprobar el servidor en el proveedor (DigitalOcean) y su carga.';
        } else if (inc.kind === 'monitor_slow') {
          d.summary = 'La web responde, pero lenta.';
          d.suggestion = 'Revisar la carga del servidor y la caché de la web.';
        }
      }
    } else if (inc.kind === 'instance_down') {
      d.summary = 'El n8n del cliente no responde: sus automatizaciones están paradas.';
      d.suggestion = inc.title.includes('rechaza') ? 'Generar una nueva clave de API en n8n y actualizarla en Conexiones.' : 'Comprobar el servidor de n8n (docker ps, memoria y disco).';
    } else if (inc.kind === 'host_resource') {
      d.summary = 'El servidor se está quedando sin recursos.';
      d.suggestion = 'Borrar copias y registros antiguos (journalctl --vacuum-time=7d, docker system prune) o ampliar el disco.';
    } else if (inc.kind === 'pulso_finding' && inc.detail) {
      d.summary = 'Problema detectado por Pulso en el último análisis.';
      d.suggestion = inc.detail.split('Arreglo: ')[1] ?? null;
    }

    let by: Diagnosis['by'] = 'reglas';
    const ai = await this.aiSummary(ws, inc.title, d).catch(() => null);
    if (ai) {
      d.summary = ai;
      by = 'ia';
    }
    let approvalId: string | null = null;
    if (d.propose) {
      const r = await this.actions
        .propose(ws, { op: 'execution.retry', instanceId: d.propose.instanceId, target: d.propose.executionId, reason: `Agente de guardia: ${d.summary}` }, 'Agente de guardia')
        .catch(() => null);
      if (r?.status === 'pending') approvalId = r.approvalId;
    }
    const diagnosis: Diagnosis = { summary: d.summary, facts: d.facts, suggestion: d.suggestion, approvalId, by, at: now() };
    await withWorkspace(this.db, ws, (tx) => tx.query('UPDATE incidents SET diagnosis = $2 WHERE id = $1 AND diagnosis IS NULL', [incidentId, diagnosis]));
    return diagnosis;
  }

  /** Resumen en dos frases redactado por Claude, si la empresa ha guardado su clave. */
  private async aiSummary(ws: string, title: string, d: { summary: string; facts: string[]; suggestion: string | null }) {
    const has = await withWorkspace(this.db, ws, (tx) => tx.query('SELECT 1 FROM secrets WHERE name = $1', [PROVIDER_SECRET.anthropic]));
    if (!has.rowCount) return null;
    const key = await useSecret(this.db, this.shield, ws, PROVIDER_SECRET.anthropic, 'oncall.summary', { title });
    const t = await chatWithTools(
      'anthropic',
      key,
      endpoints(this.config),
      this.config.AI_MODEL_ANTHROPIC || DEFAULT_MODELS.anthropic,
      'Eres el técnico de guardia de una agencia digital. Explica en español, en dos frases y sin jerga, qué ha pasado y qué conviene hacer. No inventes datos.',
      [{ role: 'user', content: `Aviso: ${title}\nDatos:\n- ${d.facts.join('\n- ')}\nPrimera conclusión: ${d.summary}\nArreglo propuesto: ${d.suggestion ?? 'ninguno'}` }],
      [],
    );
    return t.text.trim().slice(0, 400) || null;
  }
}
