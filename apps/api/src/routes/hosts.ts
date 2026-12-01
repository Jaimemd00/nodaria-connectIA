/**
 * Servidores VPS de los clientes: disco, memoria y carga, enviados cada minuto por un script mínimo
 * (sin dependencias, sin acceso de entrada). El token del servidor solo sirve para enviar sus números.
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, bearer, requireRole } from '../auth.js';
import { withWorkspace } from '../db.js';
import type { Deps } from '../deps.js';
import { now } from '../events.js';
import { sha256 } from './account.js';

const Id = z.object({ id: z.string().uuid() });
const CreateHost = z.object({ client: z.string().trim().min(1).max(80), name: z.string().trim().min(1).max(80) });
const Report = z.object({
  hostname: z.string().max(120).optional(),
  os: z.string().max(120).optional(),
  cpus: z.coerce.number().int().min(1).max(1024).optional(),
  disk_pct: z.coerce.number().min(0).max(100),
  disk_free_gb: z.coerce.number().min(0).max(1e7).optional(),
  mem_pct: z.coerce.number().min(0).max(100),
  load1: z.coerce.number().min(0).max(10_000).optional(),
  uptime_s: z.coerce.number().int().min(0).optional(),
});

/** Script que se instala en el servidor: lee df, /proc/meminfo y /proc/loadavg y los envía. */
export const AGENT_SH = `#!/bin/sh
# Connect IA · informe del servidor (disco, memoria, carga). Se ejecuta cada minuto desde cron.
# Solo envía estos números; no abre puertos ni acepta órdenes.
set -eu
: "\${CONNECT_URL:?Falta CONNECT_URL}"
: "\${CONNECT_HOST_TOKEN:?Falta CONNECT_HOST_TOKEN}"
disk_pct=$(df -P / | awk 'NR==2 {gsub("%","",$5); print $5}')
disk_free_gb=$(df -Pk / | awk 'NR==2 {printf "%.2f", $4/1048576}')
mem_total=$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)
mem_avail=$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)
mem_pct=$(awk -v t="$mem_total" -v a="$mem_avail" 'BEGIN { printf "%.2f", (t-a)*100/t }')
load1=$(cut -d' ' -f1 /proc/loadavg)
uptime_s=$(cut -d'.' -f1 /proc/uptime)
cpus=$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 1)
os=$( (. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME") || uname -sr)
host=$(hostname)
os=$(printf '%s' "$os" | tr -d '"\\\\' | cut -c1-100)
host=$(printf '%s' "$host" | tr -d '"\\\\' | cut -c1-100)
curl -fsS -m 10 -X POST "$CONNECT_URL/v1/hosts/report" \\
  -H "authorization: Bearer $CONNECT_HOST_TOKEN" -H 'content-type: application/json' \\
  -d "{\\"hostname\\":\\"$host\\",\\"os\\":\\"$os\\",\\"cpus\\":$cpus,\\"disk_pct\\":$disk_pct,\\"disk_free_gb\\":$disk_free_gb,\\"mem_pct\\":$mem_pct,\\"load1\\":$load1,\\"uptime_s\\":$uptime_s}" >/dev/null
`;

export default async function hostRoutes(app: FastifyInstance, deps: Deps) {
  const { db, verifier, shield, bus, config } = deps;
  const auth = authenticate(verifier);
  const base = config.PUBLIC_URL.replace(/\/$/, '');
  const install = (token: string) =>
    [
      `curl -fsSL ${base}/v1/hosts/agent.sh -o /usr/local/bin/connect-host && chmod 755 /usr/local/bin/connect-host`,
      `echo '* * * * * root CONNECT_URL=${base} CONNECT_HOST_TOKEN=${token} /usr/local/bin/connect-host' > /etc/cron.d/connect-host && chmod 600 /etc/cron.d/connect-host`,
    ].join('\n');

  app.get('/v1/hosts', { preHandler: auth }, async (req) => {
    const { rows } = await withWorkspace(db, req.user.workspaceId, (tx) =>
      tx.query(
        `SELECT h.id, h.client, h.name, h.token_hint, h.hostname, h.os, h.cpus, h.disk_pct::float, h.disk_free_gb::float, h.mem_pct::float, h.load1::float, h.uptime_s,
                h.last_report_at, h.created_at,
                COALESCE((SELECT json_agg(json_build_object('at', t.hour, 'disk', t.disk, 'mem', t.mem) ORDER BY t.hour)
                   FROM (SELECT date_trunc('hour', at) AS hour, round(avg(disk_pct),1)::float AS disk, round(avg(mem_pct),1)::float AS mem
                           FROM host_reports r WHERE r.host_id = h.id AND r.at > now() - interval '24 hours' GROUP BY 1) t), '[]') AS history
           FROM hosts h ORDER BY h.client, h.name`,
      ),
    );
    return { hosts: rows };
  });

  app.post('/v1/hosts', { preHandler: [auth, requireRole('admin')] }, async (req) => {
    const b = CreateHost.parse(req.body);
    const token = `hst_${randomBytes(24).toString('base64url')}`;
    const { rows } = await withWorkspace(db, req.user.workspaceId, (tx) =>
      tx.query<{ id: string }>('INSERT INTO hosts (workspace_id, client, name, token_hash, token_hint) VALUES ($1,$2,$3,$4,$5) RETURNING id', [
        req.user.workspaceId,
        b.client,
        b.name,
        sha256(token),
        token.slice(-4),
      ]),
    );
    await shield.audit(req.user.workspaceId, req.user.id, 'host.created', `host:${rows[0].id}`, { name: b.name });
    // El token solo se enseña ahora: después no se puede recuperar (se guarda su huella).
    return { id: rows[0].id, token, install: install(token) };
  });

  app.post('/v1/hosts/:id/token', { preHandler: [auth, requireRole('admin')] }, async (req) => {
    const { id } = Id.parse(req.params);
    const token = `hst_${randomBytes(24).toString('base64url')}`;
    await withWorkspace(db, req.user.workspaceId, (tx) => tx.query('UPDATE hosts SET token_hash = $2, token_hint = $3 WHERE id = $1', [id, sha256(token), token.slice(-4)]));
    await shield.audit(req.user.workspaceId, req.user.id, 'host.token_rotated', `host:${id}`);
    return { token, install: install(token) };
  });

  app.delete('/v1/hosts/:id', { preHandler: [auth, requireRole('admin')] }, async (req) => {
    const { id } = Id.parse(req.params);
    await withWorkspace(db, req.user.workspaceId, (tx) => tx.query('DELETE FROM hosts WHERE id = $1', [id]));
    await shield.audit(req.user.workspaceId, req.user.id, 'host.deleted', `host:${id}`);
    return { ok: true };
  });

  app.get('/v1/hosts/agent.sh', async (_req, reply) => {
    reply.header('content-type', 'text/x-shellscript; charset=utf-8').header('cache-control', 'public, max-age=3600');
    return AGENT_SH;
  });

  let lastPrune = 0;
  app.post('/v1/hosts/report', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const token = bearer(req);
    if (!token?.startsWith('hst_')) return reply.code(401).send({ error: 'Falta el token del servidor' });
    const { rows } = await db.query<{ id: string; workspace_id: string; client: string }>('SELECT id, workspace_id, client FROM hosts WHERE token_hash = $1', [sha256(token)]);
    const h = rows[0];
    if (!h) return reply.code(401).send({ error: 'Token no válido' });
    const r = Report.parse(req.body);
    await withWorkspace(db, h.workspace_id, async (tx) => {
      await tx.query(
        `UPDATE hosts SET hostname = COALESCE($2, hostname), os = COALESCE($3, os), cpus = COALESCE($4, cpus), disk_pct = $5, disk_free_gb = $6,
                mem_pct = $7, load1 = $8, uptime_s = $9, last_report_at = now() WHERE id = $1`,
        [h.id, r.hostname?.slice(0, 120) ?? null, r.os?.slice(0, 120) ?? null, r.cpus ?? null, r.disk_pct, r.disk_free_gb ?? null, r.mem_pct, r.load1 ?? null, r.uptime_s ?? null],
      );
      // Histórico: como mucho un punto por minuto.
      await tx.query(
        `INSERT INTO host_reports (host_id, workspace_id, disk_pct, mem_pct, load1)
         SELECT $1, $2, $3, $4, $5 WHERE NOT EXISTS (SELECT 1 FROM host_reports WHERE host_id = $1 AND at > now() - interval '50 seconds')`,
        [h.id, h.workspace_id, r.disk_pct, r.mem_pct, r.load1 ?? null],
      );
    });
    if (Date.now() - lastPrune > 3_600_000) {
      lastPrune = Date.now();
      await db.query("DELETE FROM host_reports WHERE at < now() - interval '14 days'");
    }
    bus.publish(h.workspace_id, { type: 'host.updated', hostId: h.id, client: h.client, diskPct: r.disk_pct, memPct: r.mem_pct, at: now() });
    return { ok: true };
  });
}
