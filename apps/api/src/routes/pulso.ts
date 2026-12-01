/**
 * Pulso (G1–G7): webs de los clientes, análisis, hallazgos, visibilidad en IA, «¿Lo arregla Nodaria?»,
 * sello «Web verificada» (público) y escáner gratuito (público, con límites).
 */
import { randomBytes } from 'node:crypto';
import {
  AiQuestionBody,
  CreateSiteBody,
  fixPrice,
  grade,
  GRADE_LABEL,
  normalizeSiteUrl,
  PILLAR_LABEL,
  PublicScanBody,
  scoreFindings,
  SEVERITIES_PULSO,
  topActions,
  UpdateSiteBody,
  type Finding,
  type Pillar,
} from '@nodaria/connect-shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PROVIDER_LABEL, type ProviderId } from '../ai/llm.js';
import { authenticate, requireRole } from '../auth.js';
import { withWorkspace, type Db } from '../db.js';
import type { Deps } from '../deps.js';
import { assertPublicUrl } from '../ops/monitors.js';
import { analyzeSnapshot } from '../pulso/analyze.js';
import { collect } from '../pulso/collect.js';
import { availableProviders } from '../pulso/engine.js';
import { sha256 } from './account.js';

const Id = z.object({ id: z.string().uuid() });

/** Hallazgos del último análisis terminado de una web. */
export async function latestFindings(tx: { query: Db['query'] }, siteId: string) {
  const { rows } = await tx.query<Finding & { id: number }>(
    `SELECT id, pillar, key, severity, title, risk, fix, evidence, impact, effort FROM pulso_findings
      WHERE scan_id = (SELECT id FROM pulso_scans WHERE site_id = $1 AND status = 'done' ORDER BY started_at DESC LIMIT 1)
      ORDER BY array_position(ARRAY['critica','alta','media','leve','ok'], severity), impact DESC NULLS LAST, id`,
    [siteId],
  );
  return rows;
}

/** Estado del sello: «verificada» solo si no hay nada grave de seguridad y el análisis es reciente. */
export async function sealStatus(db: Db, token: string) {
  const { rows } = await db.query<{ id: string; workspace_id: string; name: string; url: string; client: string; authorized: boolean; last_scan_at: Date | null; seal_enabled: boolean }>(
    'SELECT id, workspace_id, name, url, client, authorized, last_scan_at, seal_enabled FROM sites WHERE seal_token = $1',
    [token],
  );
  const s = rows[0];
  if (!s || !s.seal_enabled) return null;
  return withWorkspace(db, s.workspace_id, async (tx) => {
    const f = await latestFindings(tx, s.id);
    const mon = await tx.query<{ status: string; last_checked_at: Date | null; uptime: number | null }>(
      `SELECT status, last_checked_at, (SELECT 100.0 * avg(ok::int) FROM monitor_checks c WHERE c.monitor_id = m.id AND c.at > now() - interval '30 days')::float AS uptime
         FROM monitors m WHERE client = $1 AND NOT paused AND (url = $2 OR url = $2 || '/') ORDER BY last_checked_at DESC NULLS LAST LIMIT 1`,
      [s.client, s.url],
    );
    const m = mon.rows[0] ?? null;
    const has = (pred: (x: Finding) => boolean) => f.some(pred);
    const grave = (x: Finding) => x.severity === 'critica' || x.severity === 'alta';
    const checks = [
      { label: 'Conexión cifrada (https) con certificado válido', ok: s.url.startsWith('https://') && !has((x) => x.key.startsWith('sec.tls') && grave(x)) && !has((x) => x.key.startsWith('sec.https')) },
      { label: 'Sin avisos graves de seguridad', ok: !has((x) => x.pillar === 'seguridad' && grave(x)) },
      ...(s.authorized ? [{ label: 'Sin ficheros sensibles a la vista', ok: !has((x) => x.key.startsWith('sec.exposed.')) }] : []),
      // Solo se enseña lo que de verdad se ha comprobado (una web sin dominio propio no tiene correo que revisar).
      ...(has((x) => x.key.startsWith('sec.mail')) ? [{ label: 'Correo protegido contra suplantación', ok: !has((x) => x.key === 'sec.mail.auth' && x.severity !== 'ok') }] : []),
      { label: 'Aviso legal y política de privacidad publicados', ok: !has((x) => x.key.startsWith('legal.texts.') && grave(x)) },
      ...(m ? [{ label: 'Web disponible ahora', ok: m.status !== 'down' }] : []),
    ];
    const fresh = Boolean(s.last_scan_at && Date.now() - s.last_scan_at.getTime() < 10 * 86_400_000);
    const status = !f.length || !fresh ? 'pending' : checks.every((c) => c.ok) ? 'verified' : 'attention';
    return {
      name: s.name,
      domain: new URL(s.url).host,
      status: status as 'verified' | 'attention' | 'pending',
      last_scan_at: s.last_scan_at,
      monitor: m ? { status: m.status, last_checked_at: m.last_checked_at, uptime_30d: m.uptime === null ? null : Math.round(m.uptime * 100) / 100 } : null,
      checks,
    };
  });
}

function badgeSvg(status: 'verified' | 'attention' | 'pending', domain: string) {
  const label = status === 'verified' ? 'Web verificada' : status === 'attention' ? 'En revisión' : 'Comprobando';
  const color = status === 'verified' ? '#1f9d57' : status === 'attention' ? '#b4570f' : '#7a849b';
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const d = esc(domain.length > 28 ? `${domain.slice(0, 27)}…` : domain);
  // Distintivo de 220×56, legible a cualquier tamaño, sin fuentes externas.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="220" height="56" viewBox="0 0 220 56" role="img" aria-label="${label}: ${d} (Nodaria Pulso)">
<rect x="0.5" y="0.5" width="219" height="55" rx="10" fill="#fff" stroke="#d6dce5"/>
<circle cx="28" cy="28" r="16" fill="${color}"/>
${status === 'verified' ? '<path d="M20.5 28.5l5 5 10-11" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>' : '<path d="M17 28h5l3-7 5 14 3-7h4" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>'}
<text x="54" y="25" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="14" font-weight="700" fill="#16213a">${label}</text>
<text x="54" y="42" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="11" fill="#4b5671">${d} · Pulso</text>
</svg>`;
}

export default async function pulsoRoutes(app: FastifyInstance, deps: Deps) {
  const { db, verifier, shield, pulso, push, config } = deps;
  const auth = authenticate(verifier);
  const ws = <T>(wsId: string, fn: Parameters<typeof withWorkspace<T>>[2]) => withWorkspace(db, wsId, fn);
  const base = config.PUBLIC_URL.replace(/\/$/, '');

  // ================= webs =================
  app.get('/v1/pulso/sites', { preHandler: auth }, async (req) => {
    const { rows } = await ws(req.user.workspaceId, (tx) =>
      tx.query(
        `SELECT s.id, s.client, s.name, s.url, s.authorized, s.is_shop, s.score, s.pillars, s.last_scan_at, s.next_scan_at, s.seal_enabled,
                sc.counts, sc.status AS scan_status,
                (SELECT json_agg(json_build_object('score', x.score, 'at', x.finished_at) ORDER BY x.started_at)
                   FROM (SELECT score, finished_at, started_at FROM pulso_scans WHERE site_id = s.id AND status = 'done' ORDER BY started_at DESC LIMIT 8) x) AS history
           FROM sites s
           LEFT JOIN LATERAL (SELECT counts, status FROM pulso_scans WHERE site_id = s.id ORDER BY started_at DESC LIMIT 1) sc ON true
          ORDER BY s.score NULLS FIRST, s.client, s.name`,
      ),
    );
    return { sites: rows.map((r) => ({ ...r, running: pulso.isRunning(r.id) })) };
  });

  app.post('/v1/pulso/sites', { preHandler: [auth, requireRole('editor')] }, async (req, reply) => {
    const b = CreateSiteBody.parse(req.body);
    try {
      await assertPublicUrl(b.url, config.ALLOW_PRIVATE_MONITORS);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message === 'Dirección interna bloqueada' ? 'Esa dirección apunta a una red interna y no se puede analizar' : (err as Error).message });
    }
    const row = await ws(req.user.workspaceId, async (tx) => {
      const dup = await tx.query('SELECT 1 FROM sites WHERE url = $1', [b.url]);
      if (dup.rowCount) throw Object.assign(new Error('Esa web ya está en Pulso'), { statusCode: 409 });
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO sites (workspace_id, client, name, url, authorized, authorized_at, authorized_by, is_shop, brand_names, competitors, city)
         VALUES ($1,$2,$3,$4,$5,CASE WHEN $5 THEN now() END,CASE WHEN $5 THEN $6 END,$7,$8,$9,$10) RETURNING id`,
        [req.user.workspaceId, b.client, b.name, b.url, b.authorized, req.user.email, b.is_shop, b.brand_names.length ? b.brand_names : [b.name], b.competitors, b.city],
      );
      // La operación necesita vigilancia continua: si la web no tiene monitor, se crea.
      const mon = await tx.query("SELECT 1 FROM monitors WHERE url = $1 OR url = $1 || '/'", [b.url]);
      if (!mon.rowCount) {
        await tx.query('INSERT INTO monitors (workspace_id, client, name, url, interval_s) VALUES ($1,$2,$3,$4,60)', [req.user.workspaceId, b.client, b.name, b.url]);
      }
      return rows[0];
    });
    await shield.audit(req.user.workspaceId, req.user.id, 'pulso.site_created', `site:${row.id}`, { url: b.url, authorized: b.authorized });
    const site = await pulso.site(req.user.workspaceId, row.id);
    if (site) void pulso.scan(site).catch(() => {});
    return { id: row.id };
  });

  app.patch('/v1/pulso/sites/:id', { preHandler: [auth, requireRole('editor')] }, async (req) => {
    const { id } = Id.parse(req.params);
    const b = UpdateSiteBody.parse(req.body);
    const sets: string[] = [];
    const vals: unknown[] = [id];
    const put = (col: string, v: unknown) => {
      vals.push(v);
      sets.push(`${col} = $${vals.length}`);
    };
    for (const k of ['client', 'name', 'is_shop', 'brand_names', 'competitors', 'city', 'verifactu_ready', 'scan_interval_days'] as const) if (b[k] !== undefined) put(k, b[k]);
    if (b.url !== undefined) {
      await assertPublicUrl(b.url, config.ALLOW_PRIVATE_MONITORS);
      put('url', b.url);
    }
    if (b.authorized !== undefined) {
      put('authorized', b.authorized);
      put('authorized_at', b.authorized ? new Date() : null);
      put('authorized_by', b.authorized ? req.user.email : null);
    }
    if (b.seal_enabled !== undefined) {
      put('seal_enabled', b.seal_enabled);
      if (b.seal_enabled) {
        vals.push(`sl_${randomBytes(18).toString('base64url')}`);
        sets.push(`seal_token = COALESCE(seal_token, $${vals.length})`);
      }
    }
    if (sets.length) await ws(req.user.workspaceId, (tx) => tx.query(`UPDATE sites SET ${sets.join(', ')} WHERE id = $1`, vals));
    if (b.authorized !== undefined) await shield.audit(req.user.workspaceId, req.user.id, b.authorized ? 'pulso.authorized' : 'pulso.unauthorized', `site:${id}`);
    return { ok: true };
  });

  app.delete('/v1/pulso/sites/:id', { preHandler: [auth, requireRole('editor')] }, async (req) => {
    const { id } = Id.parse(req.params);
    await ws(req.user.workspaceId, (tx) => tx.query('DELETE FROM sites WHERE id = $1', [id]));
    await shield.audit(req.user.workspaceId, req.user.id, 'pulso.site_deleted', `site:${id}`);
    return { ok: true };
  });

  app.post('/v1/pulso/sites/:id/scan', { preHandler: [auth, requireRole('operator')], config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { id } = Id.parse(req.params);
    const site = await pulso.site(req.user.workspaceId, id);
    if (!site) return reply.code(404).send({ error: 'No existe esa web' });
    if (pulso.isRunning(id)) return { started: false, running: true };
    void pulso.scan(site).catch(() => {});
    return { started: true };
  });

  app.get('/v1/pulso/sites/:id', { preHandler: auth }, async (req, reply) => {
    const { id } = Id.parse(req.params);
    const out = await ws(req.user.workspaceId, async (tx) => {
      const s = await tx.query(
        `SELECT id, client, name, url, authorized, authorized_at, authorized_by, is_shop, brand_names, competitors, city, verifactu_ready, seal_enabled, seal_token,
                scan_interval_days, fix_prices, score, pillars, last_scan_at, next_scan_at, domain_expires_at, created_at FROM sites WHERE id = $1`,
        [id],
      );
      if (!s.rows[0]) return null;
      const scan = await tx.query(
        "SELECT id, status, started_at, finished_at, score, pillars, counts, unchecked, metrics, pages, error FROM pulso_scans WHERE site_id = $1 ORDER BY started_at DESC LIMIT 1",
        [id],
      );
      const history = await tx.query("SELECT score, pillars, finished_at AS at FROM pulso_scans WHERE site_id = $1 AND status = 'done' ORDER BY started_at", [id]);
      const findings = await latestFindings(tx, id);
      const prevKeys = await tx.query<{ key: string }>(
        `SELECT key FROM pulso_findings WHERE scan_id = (SELECT id FROM pulso_scans WHERE site_id = $1 AND status = 'done' ORDER BY started_at DESC OFFSET 1 LIMIT 1)`,
        [id],
      );
      const requests = await tx.query("SELECT id, finding_key, title, price, via, status, created_at FROM pulso_fix_requests WHERE site_id = $1 ORDER BY created_at DESC LIMIT 30", [id]);
      const questions = await tx.query(
        `SELECT q.id, q.question, q.enabled,
                (SELECT json_agg(json_build_object('provider', r.provider, 'mentioned', r.mentioned, 'position', r.position, 'competitors', r.competitors, 'excerpt', r.excerpt, 'error', r.error, 'at', r.at) ORDER BY r.provider)
                   FROM (SELECT DISTINCT ON (provider) * FROM pulso_ai_runs WHERE question_id = q.id ORDER BY provider, at DESC) r) AS last
           FROM pulso_ai_questions q WHERE q.site_id = $1 ORDER BY q.created_at`,
        [id],
      );
      const aiHistory = await tx.query(
        `SELECT date_trunc('month', at)::date AS month, count(*) FILTER (WHERE error IS NULL)::int AS runs, count(*) FILTER (WHERE mentioned)::int AS hits
           FROM pulso_ai_runs WHERE site_id = $1 GROUP BY 1 ORDER BY 1`,
        [id],
      );
      return { site: s.rows[0], scan: scan.rows[0] ?? null, history: history.rows, findings, prevKeys: prevKeys.rows.map((r) => r.key), requests: requests.rows, questions: questions.rows, aiHistory: aiHistory.rows };
    });
    if (!out) return reply.code(404).send({ error: 'No existe esa web' });
    const prev = new Set(out.prevKeys);
    const findings = out.findings.map((f) => ({ ...f, price: fixPrice(f.key, out.site.fix_prices), new: out.history.length > 1 && f.severity !== 'ok' && !prev.has(f.key) }));
    const providers = await availableProviders(db, req.user.workspaceId);
    return {
      ...out,
      prevKeys: undefined,
      findings,
      actions: topActions(findings, 5).map((f) => f.key),
      running: pulso.isRunning(id),
      providers: providers.map((p) => ({ id: p, label: PROVIDER_LABEL[p] })),
      seal_url: out.site.seal_enabled && out.site.seal_token ? `${base}/#/sello/${out.site.seal_token}` : null,
      badge_url: out.site.seal_enabled && out.site.seal_token ? `${base}/v1/seal/${out.site.seal_token}/badge.svg` : null,
    };
  });

  // ================= visibilidad en IA =================
  app.post('/v1/pulso/sites/:id/questions', { preHandler: [auth, requireRole('editor')] }, async (req) => {
    const { id } = Id.parse(req.params);
    const { question } = AiQuestionBody.parse(req.body);
    const r = await ws(req.user.workspaceId, async (tx) => {
      const n = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM pulso_ai_questions WHERE site_id = $1', [id]);
      if (n.rows[0].n >= 20) throw Object.assign(new Error('Máximo 20 preguntas por web'), { statusCode: 409 });
      return tx.query<{ id: string }>('INSERT INTO pulso_ai_questions (workspace_id, site_id, question) VALUES ($1,$2,$3) RETURNING id', [req.user.workspaceId, id, question]);
    });
    return { id: r.rows[0].id };
  });

  app.delete('/v1/pulso/questions/:id', { preHandler: [auth, requireRole('editor')] }, async (req) => {
    const { id } = Id.parse(req.params);
    await ws(req.user.workspaceId, (tx) => tx.query('DELETE FROM pulso_ai_questions WHERE id = $1', [id]));
    return { ok: true };
  });

  app.post('/v1/pulso/sites/:id/ai/measure', { preHandler: [auth, requireRole('operator')], config: { rateLimit: { max: 3, timeWindow: '10 minutes' } } }, async (req) => {
    const { id } = Id.parse(req.params);
    const r = await pulso.measureAi(req.user.workspaceId, id);
    const site = await pulso.site(req.user.workspaceId, id);
    // La nota se recalcula con la nueva medición.
    if (site) void pulso.scan(site).catch(() => {});
    return { ...r, providers: r.providers.map((p: ProviderId) => PROVIDER_LABEL[p]) };
  });

  // ================= tienda lista para IA: borrador de llms.txt =================
  app.post('/v1/pulso/sites/:id/llms-txt', { preHandler: [auth, requireRole('operator')], config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } }, async (req, reply) => {
    const { id } = Id.parse(req.params);
    const site = await pulso.site(req.user.workspaceId, id);
    if (!site) return reply.code(404).send({ error: 'No existe esa web' });
    const { snapshot } = await collect(site.url, { mode: 'standard', allowPrivate: config.ALLOW_PRIVATE_MONITORS, isShop: site.is_shop, authorized: false, verifactuReady: null, maxPages: 15, pagespeed: { enabled: false }, rdap: false, deadlineMs: 40_000 });
    if (!snapshot.home) return reply.code(502).send({ error: `No se pudo abrir la web: ${snapshot.homeError}` });
    const home = snapshot.pages[0];
    const lines = [`# ${site.name}`, '', `> ${home.description ?? home.title ?? `${site.name}${site.city ? ` en ${site.city}` : ''}`}`, ''];
    if (site.city) lines.push(`Negocio en ${site.city}.`, '');
    lines.push('## Páginas principales', '');
    for (const p of snapshot.pages.slice(0, 15)) lines.push(`- [${(p.title ?? p.url).replace(/[[\]]/g, '')}](${p.url})${p.description ? `: ${p.description.slice(0, 140)}` : ''}`);
    lines.push('', '## Contacto', '', `- Web: ${site.url}`);
    return { text: `${lines.join('\n')}\n`, pages: snapshot.pages.length };
  });

  // ================= «¿Lo arregla Nodaria?» =================
  const FixBody = z.object({ key: z.string().min(3).max(80) });
  app.post('/v1/pulso/sites/:id/fix-requests', { preHandler: [auth, requireRole('operator')] }, async (req, reply) => {
    const { id } = Id.parse(req.params);
    const { key } = FixBody.parse(req.body);
    const r = await createFixRequest(db, req.user.workspaceId, id, key, 'panel');
    return r ? r : reply.code(404).send({ error: 'Ese aviso ya no está en el último análisis' });
  });
  app.get('/v1/pulso/fix-requests', { preHandler: auth }, async (req) => {
    const { rows } = await ws(req.user.workspaceId, (tx) =>
      tx.query(
        `SELECT r.id, r.site_id, s.name AS site, s.client, r.finding_key, r.title, r.price, r.via, r.status, r.created_at
           FROM pulso_fix_requests r JOIN sites s ON s.id = r.site_id ORDER BY (r.status IN ('new','accepted')) DESC, r.created_at DESC LIMIT 100`,
      ),
    );
    return { requests: rows };
  });
  app.patch('/v1/pulso/fix-requests/:id', { preHandler: [auth, requireRole('editor')] }, async (req) => {
    const { id } = Id.parse(req.params);
    const { status } = z.object({ status: z.enum(['new', 'accepted', 'done', 'rejected']) }).parse(req.body);
    await ws(req.user.workspaceId, (tx) => tx.query('UPDATE pulso_fix_requests SET status = $2, updated_at = now() WHERE id = $1', [id, status]));
    return { ok: true };
  });

  // ================= contactos del escáner =================
  app.get('/v1/pulso/leads', { preHandler: [auth, requireRole('admin')] }, async (req) => {
    const { rows } = await ws(req.user.workspaceId, (tx) => tx.query('SELECT id, url, email, consent, score, top, status, created_at FROM scanner_leads ORDER BY created_at DESC LIMIT 200'));
    return { leads: rows };
  });
  app.patch('/v1/pulso/leads/:id', { preHandler: [auth, requireRole('admin')] }, async (req) => {
    const { id } = Id.parse(req.params);
    const { status } = z.object({ status: z.enum(['new', 'contacted', 'client', 'discarded']) }).parse(req.body);
    await ws(req.user.workspaceId, (tx) => tx.query('UPDATE scanner_leads SET status = $2 WHERE id = $1', [id, status]));
    return { ok: true };
  });

  // ================= sello público =================
  app.get('/v1/seal/:token', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { token } = z.object({ token: z.string().min(10).max(60) }).parse(req.params);
    const s = await sealStatus(db, token);
    if (!s) return reply.code(404).send({ error: 'Este sello no existe o está desactivado' });
    reply.header('cache-control', 'public, max-age=120').header('access-control-allow-origin', '*');
    // En público nunca se dice QUÉ falla: sería señalar a un atacante dónde mirar.
    return s.status === 'verified' ? s : { ...s, checks: [] };
  });
  app.get('/v1/seal/:token/badge.svg', { config: { rateLimit: { max: 300, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { token } = z.object({ token: z.string().min(10).max(60) }).parse(req.params);
    const s = await sealStatus(db, token);
    if (!s) return reply.code(404).send('');
    reply.header('content-type', 'image/svg+xml; charset=utf-8').header('cache-control', 'public, max-age=300').header('cross-origin-resource-policy', 'cross-origin');
    return badgeSvg(s.status, s.domain);
  });

  // ================= escáner gratuito (público) =================
  app.post('/v1/public/scan', { config: { rateLimit: { max: 4, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = PublicScanBody.parse(req.body);
    const url = normalizeSiteUrl(b.url);
    if (!url) return reply.code(400).send({ error: 'Escribe la dirección de tu web, por ejemplo: mitienda.es' });
    const wsId = config.SCANNER_WORKSPACE_ID ?? (await db.query<{ id: string }>('SELECT id FROM workspaces ORDER BY created_at LIMIT 1')).rows[0]?.id;
    if (!wsId) return reply.code(503).send({ error: 'El escáner no está disponible todavía' });
    const ipHash = sha256(`scanner|${req.ip}`);
    const limits = await ws(wsId, (tx) =>
      tx.query<{ ip: number; total: number }>(
        "SELECT count(*) FILTER (WHERE ip_hash = $1)::int AS ip, count(*)::int AS total FROM scanner_leads WHERE created_at > now() - interval '24 hours'",
        [ipHash],
      ),
    );
    if (limits.rows[0].ip >= config.SCANNER_IP_LIMIT) return reply.code(429).send({ error: 'Has hecho ya varios análisis hoy. Vuelve mañana o pide la auditoría completa.' });
    if (limits.rows[0].total >= config.SCANNER_DAILY_LIMIT) return reply.code(429).send({ error: 'El escáner está muy solicitado hoy. Prueba mañana.' });
    try {
      await assertPublicUrl(url, config.ALLOW_PRIVATE_MONITORS);
    } catch {
      return reply.code(400).send({ error: 'Esa dirección no se puede analizar' });
    }
    // Solo comprobaciones pasivas y de la portada: es la web de otra persona hasta que se demuestre lo contrario.
    const { snapshot } = await collect(url, { mode: 'quick', allowPrivate: config.ALLOW_PRIVATE_MONITORS, isShop: false, authorized: false, verifactuReady: null, pagespeed: { enabled: false }, rdap: false, deadlineMs: 25_000 });
    if (!snapshot.home) return reply.code(422).send({ error: `No hemos podido abrir ${new URL(url).host}: ${snapshot.homeError}` });
    const findings = analyzeSnapshot(snapshot).filter((f) => f.key !== 'legal.verifactu');
    const measured: Pillar[] = ['seguridad', 'rendimiento', 'seo', 'cumplimiento', 'ia'];
    const scored = scoreFindings(findings, measured);
    const problems = findings.filter((f) => f.severity !== 'ok');
    const top = topActions(problems, 3).map((f) => ({ pillar: f.pillar, pillar_label: PILLAR_LABEL[f.pillar], severity: f.severity, title: f.title, risk: f.risk }));
    const counts = Object.fromEntries(SEVERITIES_PULSO.map((s) => [s, findings.filter((f) => f.severity === s).length]));
    const email = b.consent ? b.email ?? null : null;
    const lead = await ws(wsId, (tx) =>
      tx.query<{ id: string }>('INSERT INTO scanner_leads (workspace_id, url, email, consent, score, pillars, top, ip_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id', [
        wsId,
        url,
        email,
        Boolean(email),
        scored.score,
        scored.pillars,
        JSON.stringify(top),
        ipHash,
      ]),
    );
    if (email) void notifyLead(wsId, new URL(url).host, scored.score, email);
    const g = grade(scored.score);
    reply.header('cache-control', 'no-store');
    return {
      url,
      domain: new URL(url).host,
      score: scored.score,
      grade: g,
      grade_label: g ? GRADE_LABEL[g] : null,
      pillars: scored.pillars,
      counts,
      top,
      more: Math.max(0, problems.length - top.length),
      checked_at: new Date().toISOString(),
      contact: Boolean(email),
      lead_id: lead.rows[0].id,
    };
  });

  async function notifyLead(wsId: string, host: string, score: number | null, email: string) {
    const admins = await db.query<{ user_id: string }>("SELECT user_id FROM memberships WHERE workspace_id = $1 AND role IN ('owner','admin')", [wsId]);
    await push.send(wsId, { title: 'Nuevo contacto del escáner', body: `${host} · Pulso ${score ?? '—'} · ${email}`, url: `${base}/#/pulso/contactos`, tag: 'lead' }, admins.rows.map((r) => r.user_id)).catch(() => {});
  }

  /** Tras ver su nota, el visitante deja su email para recibir el informe completo (sin repetir el análisis). */
  app.post('/v1/public/lead', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = z.object({ lead_id: z.string().uuid(), email: z.email().max(160), consent: z.literal(true, 'Marca la casilla para que podamos escribirte') }).parse(req.body);
    const wsId = config.SCANNER_WORKSPACE_ID ?? (await db.query<{ id: string }>('SELECT id FROM workspaces ORDER BY created_at LIMIT 1')).rows[0]?.id;
    if (!wsId) return reply.code(503).send({ error: 'No disponible' });
    const { rows } = await ws(wsId, (tx) =>
      tx.query<{ url: string; score: number | null }>(
        "UPDATE scanner_leads SET email = $2, consent = true WHERE id = $1 AND email IS NULL AND ip_hash = $3 AND created_at > now() - interval '2 hours' RETURNING url, score",
        [b.lead_id, b.email, sha256(`scanner|${req.ip}`)],
      ),
    );
    if (!rows[0]) return reply.code(404).send({ error: 'Vuelve a analizar tu web para dejar tus datos' });
    void notifyLead(wsId, new URL(rows[0].url).host, rows[0].score, b.email);
    return { ok: true };
  });
}

/** Crea (o devuelve) la petición de arreglo de un hallazgo y avisa a los administradores. */
export async function createFixRequest(db: Db, ws: string, siteId: string, key: string, via: 'panel' | 'portal', push?: Deps['push'], baseUrl?: string) {
  return withWorkspace(db, ws, async (tx) => {
    const s = await tx.query<{ name: string; client: string; fix_prices: Record<string, number> | null }>('SELECT name, client, fix_prices FROM sites WHERE id = $1', [siteId]);
    if (!s.rows[0]) return null;
    const f = (await latestFindings(tx, siteId)).find((x) => x.key === key && x.severity !== 'ok');
    if (!f) return null;
    const price = fixPrice(key, s.rows[0].fix_prices);
    const r = await tx.query<{ id: string; status: string; created: boolean }>(
      `INSERT INTO pulso_fix_requests (workspace_id, site_id, finding_key, title, price, via) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (site_id, finding_key) WHERE status IN ('new','accepted') DO UPDATE SET updated_at = now()
       RETURNING id, status, (xmax = 0) AS created`,
      [ws, siteId, key, f.title, price, via],
    );
    if (r.rows[0].created && push) {
      const admins = await tx.query<{ user_id: string }>("SELECT user_id FROM memberships WHERE workspace_id = $1 AND role IN ('owner','admin')", [ws]);
      void push
        .send(ws, { title: `${s.rows[0].client} pide un arreglo`, body: `${f.title}${price ? ` · ${price} €` : ''}`, url: `${baseUrl ?? ''}/#/pulso/${siteId}`, tag: `fix-${r.rows[0].id}` }, admins.rows.map((a) => a.user_id))
        .catch(() => {});
    }
    return { id: r.rows[0].id, status: r.rows[0].status, price, created: r.rows[0].created };
  });
}
