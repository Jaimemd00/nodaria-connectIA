/** Comprueba webs y APIs de los clientes: si responden, cuánto tardan y cuándo caduca su certificado. */
import { lookup } from 'node:dns/promises';
import { connect as tlsConnect } from 'node:tls';
import { isPrivateAddress, judgeCheck, type MonitorStatus } from '@nodaria/connect-shared';
import type { FastifyBaseLogger } from 'fastify';
import { withWorkspace, type Db } from '../db.js';
import { now, type EventBus } from '../events.js';

interface MonitorRow {
  id: string;
  workspace_id: string;
  client: string;
  url: string;
  keyword: string | null;
  expect_status: number;
  status: MonitorStatus;
  cert_checked_at: Date | null;
}

const NET_ERRORS: Record<string, string> = {
  ECONNREFUSED: 'Conexión rechazada: el servidor no acepta conexiones',
  ENOTFOUND: 'El dominio no existe o no resuelve',
  EAI_AGAIN: 'No se pudo resolver el dominio',
  ECONNRESET: 'El servidor cortó la conexión',
  ETIMEDOUT: 'Tiempo de conexión agotado',
  EHOSTUNREACH: 'Servidor inalcanzable',
  CERT_HAS_EXPIRED: 'El certificado SSL ha caducado',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'Certificado SSL autofirmado',
  ERR_TLS_CERT_ALTNAME_INVALID: 'El certificado SSL no es de este dominio',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'Certificado SSL incompleto',
};

const UA = 'NodariaConnect-Monitor/1.0 (+https://nodariatech.es)';
const MAX_BODY = 512 * 1024;

/** Lanza un error si la URL apunta a la red interna (salvo que se permita expresamente). */
export async function assertPublicUrl(url: string, allowPrivate: boolean) {
  if (allowPrivate) return;
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  if (!host.includes('.') && !host.includes(':')) throw new Error('Dirección interna bloqueada');
  let addrs;
  try {
    addrs = await lookup(host, { all: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? '';
    // EAI_AGAIN es un fallo momentáneo del DNS: se reintenta una vez antes de rendirse.
    if (code === 'EAI_AGAIN') {
      await new Promise((r) => setTimeout(r, 1500));
      addrs = await lookup(host, { all: true }).catch(() => null);
    }
    if (!addrs) {
      // El DNS de Docker devuelve a veces EAI_AGAIN (y no ENOTFOUND) para un dominio que no existe:
      // por eso el mensaje propone primero revisar cómo está escrito.
      throw Object.assign(
        new Error(
          `No encuentro el dominio ${host}. Revisa que esté bien escrito (¿.es o .com?) y que no haya caducado. ` +
            (code === 'ENOTFOUND' ? '' : 'Si se abre bien en tu navegador, el fallo está en el DNS del servidor de Connect IA.'),
        ),
        { code },
      );
    }
  }
  if (addrs.some((a) => isPrivateAddress(a.address))) throw new Error('Dirección interna bloqueada');
}

function certInfo(host: string, port: number): Promise<{ expires: Date; issuer: string | null }> {
  return new Promise((resolve, reject) => {
    const sock = tlsConnect({ host, port, servername: host, timeout: 8000, rejectUnauthorized: false }, () => {
      const c = sock.getPeerCertificate();
      sock.end();
      if (!c?.valid_to) return reject(new Error('Sin certificado'));
      resolve({ expires: new Date(c.valid_to), issuer: (c.issuer?.O as string | undefined) ?? (c.issuer?.CN as string | undefined) ?? null });
    });
    sock.on('timeout', () => sock.destroy(new Error('timeout')));
    sock.on('error', reject);
  });
}

export class MonitorRunner {
  private timer: NodeJS.Timeout | null = null;
  private busy = new Set<string>();
  private lastPrune = 0;

  constructor(
    private db: Db,
    private bus: EventBus,
    private log: FastifyBaseLogger,
    private allowPrivate: boolean,
  ) {}

  start(tickMs = 15_000) {
    const tick = async () => {
      const { rows } = await this.db.query<MonitorRow>(
        `SELECT id, workspace_id, client, url, keyword, expect_status, status, cert_checked_at FROM monitors
          WHERE NOT paused AND (last_checked_at IS NULL OR last_checked_at + interval_s * interval '1 second' <= now())
          ORDER BY last_checked_at NULLS FIRST LIMIT 40`,
      );
      await Promise.all(rows.map((m) => this.check(m).catch((err) => this.log.warn({ err, monitor: m.id }, 'monitor'))));
      if (Date.now() - this.lastPrune > 3_600_000) {
        this.lastPrune = Date.now();
        await this.db.query("DELETE FROM monitor_checks WHERE at < now() - interval '35 days'");
      }
    };
    this.timer = setInterval(() => void tick().catch((err) => this.log.warn({ err }, 'monitores')), tickMs);
    void tick().catch(() => {});
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  async checkById(workspaceId: string, id: string) {
    const { rows } = await withWorkspace(this.db, workspaceId, (tx) =>
      tx.query<MonitorRow>('SELECT id, workspace_id, client, url, keyword, expect_status, status, cert_checked_at FROM monitors WHERE id = $1', [id]),
    );
    if (rows[0]) await this.check({ ...rows[0], cert_checked_at: null });
  }

  async check(m: MonitorRow) {
    if (this.busy.has(m.id)) return;
    this.busy.add(m.id);
    try {
      let r = await this.probe(m);
      // Antes de dar una web por caída, se confirma con un segundo intento (evita avisos por un fallo puntual).
      if (r.verdict.status === 'down' && m.status !== 'down') {
        await new Promise((ok) => setTimeout(ok, 5000));
        r = await this.probe(m);
      }
      const { statusCode, ms, verdict, netError } = r;

      // Certificado: como mucho cada 6 h.
      let cert: { expires: Date; issuer: string | null } | null = null;
      const u = new URL(m.url);
      if (u.protocol === 'https:' && (!m.cert_checked_at || Date.now() - m.cert_checked_at.getTime() > 6 * 3_600_000) && !netError) {
        cert = await certInfo(u.hostname, Number(u.port) || 443).catch(() => null);
      }

      const changed = verdict.status !== m.status;
      await withWorkspace(this.db, m.workspace_id, async (tx) => {
        await tx.query(
          `UPDATE monitors SET status = $2, latency_ms = $3, last_error = $4, last_checked_at = now(),
                  last_change_at = CASE WHEN $5 THEN now() ELSE last_change_at END,
                  cert_expires_at = COALESCE($6, cert_expires_at), cert_issuer = COALESCE($7, cert_issuer),
                  cert_checked_at = CASE WHEN $6::timestamptz IS NOT NULL THEN now() ELSE cert_checked_at END
            WHERE id = $1`,
          [m.id, verdict.status, statusCode === null ? null : ms, verdict.error, changed, cert?.expires ?? null, cert?.issuer ?? null],
        );
        await tx.query('INSERT INTO monitor_checks (workspace_id, monitor_id, ok, ms, status_code) VALUES ($1,$2,$3,$4,$5)', [
          m.workspace_id,
          m.id,
          verdict.status !== 'down',
          statusCode === null ? null : ms,
          statusCode,
        ]);
      });
      this.bus.publish(m.workspace_id, {
        type: 'monitor.updated',
        monitorId: m.id,
        client: m.client,
        status: verdict.status,
        latencyMs: statusCode === null ? null : ms,
        changed,
        error: verdict.error,
        at: now(),
      });
    } finally {
      this.busy.delete(m.id);
    }
  }

  private async probe(m: MonitorRow) {
    const t0 = performance.now();
    let statusCode: number | null = null;
    let body: string | null = null;
    let netError: string | null = null;
    try {
      await assertPublicUrl(m.url, this.allowPrivate);
      const res = await fetch(m.url, { headers: { 'user-agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(10_000) });
      statusCode = res.status;
      if (m.keyword && res.body) {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        while (size < MAX_BODY) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          size += value.length;
        }
        await reader.cancel().catch(() => {});
        body = Buffer.concat(chunks).toString('utf8');
      } else await res.body?.cancel().catch(() => {});
    } catch (err) {
      const e = err as Error & { cause?: { code?: string } };
      netError = e.message === 'Dirección interna bloqueada' ? e.message : e.name === 'TimeoutError' ? 'Sin respuesta en 10 s' : (NET_ERRORS[e.cause?.code ?? ''] ?? e.cause?.code ?? e.message);
    }
    const ms = Math.round(performance.now() - t0);
    const verdict = netError ? { status: 'down' as const, error: netError } : judgeCheck({ statusCode, ms, expectStatus: m.expect_status, keyword: m.keyword, body });
    return { statusCode, ms, verdict, netError };
  }
}
