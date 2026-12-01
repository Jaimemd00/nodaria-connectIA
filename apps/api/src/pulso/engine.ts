/**
 * Motor de Pulso: analiza las webs de los clientes cada X días, calcula la nota, guarda los
 * hallazgos y avisa cuando aparece algo grave. También mide la visibilidad en los asistentes de IA.
 */
import {
  aiShareScore,
  bySeverity,
  mentionPosition,
  mentions,
  pulsoScore,
  scoreFindings,
  SEVERITIES_PULSO,
  type Finding,
  type Pillar,
  type PillarScores,
} from '@nodaria/connect-shared';
import type { FastifyBaseLogger } from 'fastify';
import { askWithSearch, costOf, DEFAULT_MODELS, PROVIDER_LABEL, PROVIDER_SECRET, type LlmEndpoints, type ProviderId } from '../ai/llm.js';
import type { Config } from '../config.js';
import { withWorkspace, type Db, type Tx } from '../db.js';
import { now, type EventBus } from '../events.js';
import type { AlertEngine } from '../ops/alerts.js';
import { useSecret } from '../ops/secret-use.js';
import type { ShieldClient } from '../shield.js';
import { analyzeSnapshot } from './analyze.js';
import { collect, type ScanMode, type Unchecked } from './collect.js';

export interface SiteRow {
  id: string;
  workspace_id: string;
  client: string;
  name: string;
  url: string;
  authorized: boolean;
  is_shop: boolean;
  brand_names: string[];
  competitors: string[];
  city: string | null;
  verifactu_ready: boolean | null;
  scan_interval_days: number;
}

const SITE_COLS = 'id, workspace_id, client, name, url, authorized, is_shop, brand_names, competitors, city, verifactu_ready, scan_interval_days';

export function endpoints(c: Config): LlmEndpoints {
  return { anthropic: c.ANTHROPIC_BASE_URL, openai: c.OPENAI_BASE_URL, gemini: c.GEMINI_BASE_URL, perplexity: c.PERPLEXITY_BASE_URL };
}

/** Proveedores de IA con clave guardada en este workspace. */
export async function availableProviders(db: Db, ws: string): Promise<ProviderId[]> {
  const names = Object.values(PROVIDER_SECRET);
  const { rows } = await withWorkspace(db, ws, (tx) => tx.query<{ name: string }>('SELECT name FROM secrets WHERE name = ANY($1)', [names]));
  const have = new Set(rows.map((r) => r.name));
  return (Object.keys(PROVIDER_SECRET) as ProviderId[]).filter((p) => have.has(PROVIDER_SECRET[p]));
}

/** El pilar de operación sale de lo que Connect IA ya vigila: webs, automatizaciones y servidores. */
export async function operationFindings(tx: Tx, client: string): Promise<{ findings: Finding[]; measured: boolean }> {
  const out: Finding[] = [];
  const add = (f: Omit<Finding, 'pillar'>) => out.push({ pillar: 'operacion', ...f });
  const mons = await tx.query<{ name: string; status: string; uptime: number | null }>(
    `SELECT name, status, (SELECT 100.0 * avg(ok::int) FROM monitor_checks c WHERE c.monitor_id = m.id AND c.at > now() - interval '30 days')::float AS uptime
       FROM monitors m WHERE client = $1 AND NOT paused`,
    [client],
  );
  for (const m of mons.rows) {
    if (m.status === 'down') {
      add({ key: 'op.uptime.down', severity: 'critica', title: `${m.name} está caída ahora mismo`, risk: 'Nadie puede entrar ni comprar mientras siga así.', fix: 'Nodaria ya tiene el aviso; revisa el estado en el panel.', impact: 5, effort: 2 });
    } else if (m.uptime !== null && m.uptime < 98) {
      const h = Math.round(((100 - m.uptime) / 100) * 30 * 24);
      add({ key: 'op.uptime', severity: 'alta', title: `${m.name} ha estado caída unas ${h} horas este mes`, risk: `Disponible el ${m.uptime.toFixed(1).replace('.', ',')} % del tiempo: cada caída son visitas y ventas perdidas.`, fix: 'Revisar el servidor y el hosting, y la causa de las caídas.', evidence: `${m.uptime.toFixed(2)} % en 30 días`, impact: 4, effort: 3 });
    } else if (m.uptime !== null && m.uptime < 99.5) {
      add({ key: 'op.uptime', severity: 'media', title: `${m.name} ha tenido cortes este mes`, risk: `Disponible el ${m.uptime.toFixed(1).replace('.', ',')} % del tiempo (lo normal es más del 99,5 %).`, fix: 'Revisar la causa de los cortes.', evidence: `${m.uptime.toFixed(2)} % en 30 días`, impact: 3, effort: 2 });
    } else if (m.uptime !== null) {
      add({ key: 'op.uptime', severity: 'ok', title: `${m.name} funciona sin cortes`, risk: `Disponible el ${m.uptime.toFixed(2).replace('.', ',')} % del tiempo en 30 días.`, fix: '—' });
    }
  }
  const ex = await tx.query<{ runs: number; errors: number }>(
    `SELECT coalesce(sum(s.runs),0)::int AS runs, coalesce(sum(s.errors),0)::int AS errors
       FROM n8n_daily_stats s JOIN n8n_instances i ON i.id = s.instance_id
      WHERE i.client = $1 AND s.day > current_date - 7`,
    [client],
  );
  const { runs, errors } = ex.rows[0] ?? { runs: 0, errors: 0 };
  const inst = await tx.query<{ n: number; down: number }>("SELECT count(*)::int AS n, count(*) FILTER (WHERE status IN ('offline','unauthorized'))::int AS down FROM n8n_instances WHERE client = $1", [client]);
  if (inst.rows[0]?.down) add({ key: 'op.automations.down', severity: 'alta', title: 'Las automatizaciones están paradas', risk: 'El n8n del negocio no responde: pedidos, avisos o leads pueden estar sin procesar.', fix: 'Nodaria revisa el servidor de automatizaciones.', impact: 5, effort: 2 });
  if (runs > 0) {
    const rate = errors / runs;
    if (rate > 0.1) add({ key: 'op.automations', severity: 'alta', title: `Fallan ${Math.round(rate * 100)} de cada 100 automatizaciones`, risk: `${errors} fallos en 7 días: hay tareas que no se están haciendo.`, fix: 'Revisar los workflows que más fallan (en Avisos).', evidence: `${errors}/${runs} en 7 días`, impact: 4, effort: 2 });
    else if (rate > 0.02) add({ key: 'op.automations', severity: 'media', title: `Algunas automatizaciones fallan (${errors} esta semana)`, risk: 'Fallos puntuales: conviene ver si se repiten.', fix: 'Revisar los fallos recientes.', evidence: `${errors}/${runs} en 7 días`, impact: 2, effort: 2 });
    else add({ key: 'op.automations', severity: 'ok', title: 'Las automatizaciones funcionan', risk: `${runs} ejecuciones en 7 días${errors ? `, ${errors} con fallo` : ', sin fallos'}.`, fix: '—' });
  }
  const hosts = await tx.query<{ name: string; disk_pct: number | null; mem_pct: number | null; silent: boolean }>(
    `SELECT name, disk_pct::float, mem_pct::float, (last_report_at IS NULL OR last_report_at < now() - interval '15 minutes') AS silent FROM hosts WHERE client = $1`,
    [client],
  );
  for (const h of hosts.rows) {
    if (h.silent) add({ key: 'op.host.silent', severity: 'alta', title: `El servidor ${h.name} no informa`, risk: 'Puede estar apagado o sin conexión.', fix: 'Comprobar el servidor.', impact: 4, effort: 2 });
    else if ((h.disk_pct ?? 0) >= 90) add({ key: 'op.host.disk', severity: 'alta', title: `El disco de ${h.name} está casi lleno (${Math.round(h.disk_pct!)} %)`, risk: 'Si se llena, la web y la base de datos dejan de funcionar.', fix: 'Liberar espacio (copias antiguas, registros) o ampliar el disco.', impact: 5, effort: 1 });
    else if ((h.disk_pct ?? 0) >= 80) add({ key: 'op.host.disk', severity: 'media', title: `El disco de ${h.name} está al ${Math.round(h.disk_pct!)} %`, risk: 'Conviene liberar espacio antes de que se llene.', fix: 'Limpiar copias y registros antiguos.', impact: 3, effort: 1 });
    if (!h.silent && (h.mem_pct ?? 0) >= 92) add({ key: 'op.host.memory', severity: 'media', title: `${h.name} va justo de memoria (${Math.round(h.mem_pct!)} %)`, risk: 'Puede volverse lento o cerrar servicios.', fix: 'Revisar qué consume memoria o ampliar el servidor.', impact: 3, effort: 2 });
  }
  return { findings: out, measured: mons.rows.length > 0 || runs > 0 || (inst.rows[0]?.n ?? 0) > 0 || hosts.rows.length > 0 };
}

/** Lo que dicen los asistentes de IA, a partir de las mediciones de los últimos 35 días. */
export async function visibilityFindings(tx: Tx, site: SiteRow): Promise<Finding[]> {
  const { rows } = await tx.query<{ runs: number; hits: number; providers: string[] }>(
    `SELECT count(*)::int AS runs, count(*) FILTER (WHERE mentioned)::int AS hits, array_agg(DISTINCT provider) AS providers
       FROM pulso_ai_runs WHERE site_id = $1 AND error IS NULL AND at > now() - interval '35 days'`,
    [site.id],
  );
  const r = rows[0];
  if (!r?.runs) return [];
  const share = r.hits / r.runs;
  const of10 = Math.round(share * 10);
  const comp = await tx.query<{ name: string; hits: number }>(
    `SELECT key AS name, count(*) FILTER (WHERE value = 'true')::int AS hits
       FROM pulso_ai_runs, jsonb_each_text(competitors) WHERE site_id = $1 AND error IS NULL AND at > now() - interval '35 days'
      GROUP BY key ORDER BY 2 DESC LIMIT 1`,
    [site.id],
  );
  const top = comp.rows[0];
  const vs = top && top.hits > r.hits ? `; a ${top.name}, ${Math.round((top.hits / r.runs) * 10)} de cada 10` : '';
  const providers = (r.providers ?? []).map((p) => PROVIDER_LABEL[p as ProviderId] ?? p).join(', ');
  const f: Finding = {
    pillar: 'ia',
    key: 'ia.visibility',
    severity: share >= 0.6 ? 'ok' : share >= 0.3 ? 'leve' : share >= 0.1 ? 'media' : 'alta',
    // Con pocas respuestas se dan las cifras tal cual: «10 de cada 10» con una sola sería exagerar.
    title:
      r.runs < 10
        ? `Los asistentes de IA te nombran en ${r.hits} de ${r.runs} respuesta${r.runs === 1 ? '' : 's'}`
        : share >= 0.6
          ? `Los asistentes de IA te recomiendan ${of10} de cada 10 veces`
          : `Cuando preguntan a la IA por lo que vendes, te nombra ${of10} de cada 10 veces${vs}`,
    risk: share >= 0.6 ? `Medido en ${r.runs} respuestas de ${providers}.` : `Cada vez más gente pregunta a ${providers} dónde comprar. Si no te nombran, recomiendan a otro.`,
    fix: 'Completar la ficha de Google, los datos de negocio y de producto, conseguir reseñas y textos que respondan a esas preguntas.',
    evidence: `${r.hits} de ${r.runs} respuestas (${providers})`,
    impact: 4,
    effort: 3,
  };
  return [f];
}

export class PulsoEngine {
  private timer: NodeJS.Timeout | null = null;
  private running = new Set<string>();

  constructor(
    private db: Db,
    private shield: ShieldClient,
    private bus: EventBus,
    private alerts: AlertEngine,
    private config: Config,
    private log: FastifyBaseLogger,
  ) {}

  start(tickMs = 120_000) {
    const tick = async () => {
      const { rows } = await this.db.query<SiteRow>(`SELECT ${SITE_COLS} FROM sites WHERE next_scan_at <= now() ORDER BY next_scan_at LIMIT 3`);
      for (const s of rows) await this.scan(s).catch((err) => this.log.warn({ err, site: s.id }, 'pulso'));
      // Visibilidad en IA: una vez al mes por web.
      const due = await this.db.query<{ id: string; workspace_id: string }>(
        `SELECT s.id, s.workspace_id FROM sites s
          WHERE EXISTS (SELECT 1 FROM pulso_ai_questions q WHERE q.site_id = s.id AND q.enabled)
            AND NOT EXISTS (SELECT 1 FROM pulso_ai_runs r WHERE r.site_id = s.id AND r.at > now() - interval '28 days')
          LIMIT 2`,
      );
      for (const s of due.rows) await this.measureAi(s.workspace_id, s.id).catch((err) => this.log.warn({ err, site: s.id }, 'pulso ia'));
    };
    this.timer = setInterval(() => void tick().catch((err) => this.log.warn({ err }, 'pulso')), tickMs);
    setTimeout(() => void tick().catch(() => {}), 10_000);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  isRunning(siteId: string) {
    return this.running.has(siteId);
  }

  async site(ws: string, id: string): Promise<SiteRow | null> {
    const { rows } = await withWorkspace(this.db, ws, (tx) => tx.query<SiteRow>(`SELECT ${SITE_COLS} FROM sites WHERE id = $1`, [id]));
    return rows[0] ?? null;
  }

  /** Análisis completo de una web. Devuelve el id del análisis. */
  async scan(site: SiteRow): Promise<string | null> {
    if (this.running.has(site.id)) return null;
    this.running.add(site.id);
    const ws = site.workspace_id;
    const { rows } = await withWorkspace(this.db, ws, (tx) =>
      tx.query<{ id: string }>("INSERT INTO pulso_scans (workspace_id, site_id) VALUES ($1,$2) RETURNING id", [ws, site.id]),
    );
    const scanId = rows[0].id;
    this.bus.publish(ws, { type: 'pulso.updated', siteId: site.id, client: site.client, status: 'running', score: null, at: now() });
    try {
      const mode: ScanMode = site.authorized ? 'full' : 'standard';
      const { snapshot, unchecked, metrics } = await collect(site.url, {
        mode,
        allowPrivate: this.config.ALLOW_PRIVATE_MONITORS,
        isShop: site.is_shop,
        authorized: site.authorized,
        verifactuReady: site.verifactu_ready,
        pagespeed: { enabled: this.config.PULSO_PAGESPEED, key: this.config.PAGESPEED_API_KEY },
        safeBrowsingKey: this.config.SAFE_BROWSING_API_KEY,
        rdap: this.config.PULSO_RDAP,
      });
      const findings = analyzeSnapshot(snapshot);
      const measured: Pillar[] = snapshot.home ? ['seguridad', 'rendimiento', 'seo', 'cumplimiento', 'ia'] : [];
      const extra = await withWorkspace(this.db, ws, async (tx) => {
        const op = await operationFindings(tx, site.client);
        const vis = await visibilityFindings(tx, site);
        return { op, vis };
      });
      findings.push(...extra.op.findings, ...extra.vis);
      if (extra.op.measured) measured.push('operacion');
      if (!snapshot.home) {
        findings.push({ pillar: 'operacion', key: 'op.unreachable', severity: 'critica', title: 'No se puede abrir la web', risk: snapshot.homeError ?? 'No responde.', fix: 'Revisar el servidor, el dominio y el certificado.', impact: 5, effort: 2 });
        if (!measured.includes('operacion')) measured.push('operacion');
      }
      const scored = scoreFindings(findings, measured);
      // La cuota de recomendación en IA pesa dentro de su pilar.
      const share = extra.vis.find((f) => f.key === 'ia.visibility');
      if (share && scored.pillars.ia !== undefined) {
        const m = share.evidence?.match(/^(\d+) de (\d+)/);
        if (m) scored.pillars.ia = Math.round((scored.pillars.ia + aiShareScore(Number(m[1]) / Number(m[2]))) / 2);
        scored.score = pulsoScore(scored.pillars);
      }
      const counts = Object.fromEntries(SEVERITIES_PULSO.map((s) => [s, findings.filter((f) => f.severity === s).length]));
      const previous = await this.saveScan(ws, site, scanId, findings, scored, counts, unchecked, metrics);
      this.bus.publish(ws, { type: 'pulso.updated', siteId: site.id, client: site.client, status: 'done', score: scored.score, at: now() });
      await this.raiseAlerts(site, findings, previous);
      return scanId;
    } catch (err) {
      await withWorkspace(this.db, ws, async (tx) => {
        await tx.query("UPDATE pulso_scans SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1", [scanId, (err as Error).message.slice(0, 300)]);
        await tx.query("UPDATE sites SET next_scan_at = now() + interval '6 hours' WHERE id = $1", [site.id]);
      });
      this.bus.publish(ws, { type: 'pulso.updated', siteId: site.id, client: site.client, status: 'failed', score: null, at: now() });
      throw err;
    } finally {
      this.running.delete(site.id);
    }
  }

  private async saveScan(
    ws: string,
    site: SiteRow,
    scanId: string,
    findings: Finding[],
    scored: { pillars: PillarScores; score: number | null },
    counts: Record<string, number>,
    unchecked: Unchecked[],
    metrics: Record<string, unknown>,
  ): Promise<Set<string>> {
    return withWorkspace(this.db, ws, async (tx) => {
      const prev = await tx.query<{ key: string }>(
        `SELECT f.key FROM pulso_findings f WHERE f.scan_id = (SELECT id FROM pulso_scans WHERE site_id = $1 AND status = 'done' ORDER BY started_at DESC LIMIT 1) AND f.severity <> 'ok'`,
        [site.id],
      );
      const sorted = [...findings].sort(bySeverity);
      for (const f of sorted) {
        await tx.query(
          `INSERT INTO pulso_findings (workspace_id, scan_id, site_id, pillar, key, severity, title, risk, fix, evidence, impact, effort)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [ws, scanId, site.id, f.pillar, f.key, f.severity, f.title.slice(0, 200), f.risk.slice(0, 400), f.fix.slice(0, 300), f.evidence?.slice(0, 300) ?? null, f.impact ?? null, f.effort ?? null],
        );
      }
      await tx.query("UPDATE pulso_scans SET status = 'done', finished_at = now(), score = $2, pillars = $3, counts = $4, unchecked = $5, metrics = $6, pages = $7 WHERE id = $1", [
        scanId,
        scored.score,
        scored.pillars,
        counts,
        JSON.stringify(unchecked),
        metrics,
        Number(metrics.pages ?? 0),
      ]);
      const domain = findings.find((f) => f.key.startsWith('sec.domain'))?.evidence;
      await tx.query(
        `UPDATE sites SET score = $2, pillars = $3, last_scan_at = now(), next_scan_at = now() + scan_interval_days * interval '1 day',
                domain_expires_at = COALESCE($4::timestamptz, domain_expires_at) WHERE id = $1`,
        [site.id, scored.score, scored.pillars, domain ? parseSpanishDate(domain) : null],
      );
      // Solo se guardan los 12 últimos análisis de cada web.
      await tx.query(`DELETE FROM pulso_scans WHERE site_id = $1 AND id NOT IN (SELECT id FROM pulso_scans WHERE site_id = $1 ORDER BY started_at DESC LIMIT 12)`, [site.id]);
      return new Set(prev.rows.map((r) => r.key));
    });
  }

  /** Avisos de los hallazgos graves que no estaban en el análisis anterior; se resuelven los que desaparecen. */
  private async raiseAlerts(site: SiteRow, findings: Finding[], previous: Set<string>) {
    const ws = site.workspace_id;
    const grave = findings.filter((f) => f.severity === 'critica' || f.severity === 'alta');
    for (const f of grave) {
      await this.alerts.fire(
        ws,
        'pulso_finding',
        { client: site.client, site_id: site.id },
        { subject: `pulso:${site.id}:${f.key}`, title: `${site.name}: ${f.title}`, detail: `${f.risk} Arreglo: ${f.fix}`, client: site.client, link: `#/pulso/${site.id}` },
        (r) => f.severity === 'critica' || r.scope.min_severity === 'alta',
      );
    }
    const now = new Set(grave.map((f) => f.key));
    for (const k of previous) if (!now.has(k)) await this.alerts.resolve(ws, `pulso:${site.id}:${k}`, 'Ya no aparece en el último análisis de Pulso');
  }

  /** Pregunta a cada asistente de IA configurado las preguntas de la web. */
  async measureAi(ws: string, siteId: string): Promise<{ runs: number; providers: ProviderId[] }> {
    const site = await this.site(ws, siteId);
    if (!site) throw Object.assign(new Error('No existe esa web'), { statusCode: 404 });
    const providers = await availableProviders(this.db, ws);
    if (!providers.length) throw Object.assign(new Error('Guarda en Secretos la clave de al menos un asistente (ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY o PERPLEXITY_API_KEY).'), { statusCode: 409 });
    const { rows: questions } = await withWorkspace(this.db, ws, (tx) =>
      tx.query<{ id: string; question: string }>('SELECT id, question FROM pulso_ai_questions WHERE site_id = $1 AND enabled ORDER BY created_at LIMIT 20', [siteId]),
    );
    if (!questions.length) throw Object.assign(new Error('Añade antes alguna pregunta («¿dónde comprar ropa infantil en Écija?»)'), { statusCode: 409 });
    const prices = (await withWorkspace(this.db, ws, (tx) => tx.query<{ ai_prices: null }>('SELECT ai_prices FROM workspaces WHERE id = $1', [ws]))).rows[0]?.ai_prices ?? null;
    const names = site.brand_names.length ? site.brand_names : [site.name];
    const host = new URL(site.url).hostname;
    const ep = endpoints(this.config);
    let runs = 0;
    for (const p of providers) {
      let key: string;
      try {
        key = await useSecret(this.db, this.shield, ws, PROVIDER_SECRET[p], 'pulso.ai_visibility', { site: siteId, provider: p });
      } catch (err) {
        this.log.warn({ err, provider: p }, 'pulso ia: clave');
        continue;
      }
      for (const q of questions) {
        try {
          const t = await askWithSearch(p, key, q.question, ep, this.config[`AI_MODEL_${p.toUpperCase()}` as 'AI_MODEL_OPENAI'] || DEFAULT_MODELS[p]);
          const comp = Object.fromEntries(site.competitors.map((c) => [c, mentions(t.text, [c])]));
          await withWorkspace(this.db, ws, (tx) =>
            tx.query(
              'INSERT INTO pulso_ai_runs (workspace_id, site_id, question_id, provider, model, mentioned, position, competitors, excerpt, cost) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
              [ws, siteId, q.id, p, t.model, mentions(t.text, names, host), mentionPosition(t.text, names, host), comp, t.text.replace(/\s+/g, ' ').slice(0, 400), costOf(t, prices)],
            ),
          );
        } catch (err) {
          await withWorkspace(this.db, ws, (tx) =>
            tx.query('INSERT INTO pulso_ai_runs (workspace_id, site_id, question_id, provider, mentioned, error) VALUES ($1,$2,$3,$4,false,$5)', [ws, siteId, q.id, p, (err as Error).message.slice(0, 200)]),
          );
        }
        runs++;
      }
    }
    return { runs, providers };
  }
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
/** «3 de marzo de 2027» → ISO (para guardar la caducidad del dominio que ya se mostró al cliente). */
export function parseSpanishDate(s: string): string | null {
  const m = s.match(/(\d{1,2}) de ([a-záéíóú]+) de (\d{4})/i);
  if (!m) return null;
  const month = MESES.indexOf(m[2].toLowerCase());
  return month < 0 ? null : new Date(Date.UTC(Number(m[3]), month, Number(m[1]))).toISOString();
}
