/**
 * Informe mensual de un cliente: lo que han hecho sus automatizaciones, lo que ha costado la IA,
 * cómo han ido sus webs, qué incidencias hubo y la actividad de negocio (señales).
 * Lo usa la página Informes y, en F6, el portal del cliente.
 */
import { change, monthLabel, previousMonth, savings } from '@nodaria/connect-shared';
import { withWorkspace, type Db, type Tx } from '../db.js';

export interface MonthlyReport {
  client: { name: string; contact_name: string | null; monthly_fee: number | null };
  company: { name: string; legal_name: string | null; website: string | null; contact_email: string | null; currency: string; hourly_rate: number };
  period: { month: string; label: string; start: string; stop: string };
  totals: {
    runs: number;
    ok: number;
    errors: number;
    success_rate: number | null;
    hours_saved: number;
    value: number;
    ai_cost: number;
    tokens: number;
    roi: number | null;
    uptime: number | null;
    incidents: number;
    signals: number;
  };
  previous: { runs: number; hours_saved: number; value: number; signals: number };
  trend: { runs: number | null; hours_saved: number | null; signals: number | null };
  workflows: {
    instance_id: string;
    workflow_id: string;
    name: string;
    active: boolean;
    runs: number;
    ok: number;
    errors: number;
    avg_ms: number | null;
    minutes_per_run: number;
    unit: string | null;
    hours_saved: number;
    value: number;
    ai_cost: number;
    tokens: number;
  }[];
  daily: { day: string; ok: number; errors: number }[];
  webs: { id: string; name: string; url: string; uptime: number | null; avg_ms: number | null; checks: number; cert_expires_at: string | null }[];
  incidents: { title: string; severity: string; opened_at: string; resolved_at: string | null; minutes: number | null }[];
  mttr_minutes: number | null;
  signals: { source: string; event: string; count: number; sum: number | null }[];
  /** Pulso de cada web del cliente: nota al cerrar el mes, la del mes anterior y lo más urgente. */
  pulso: {
    sites: { name: string; url: string; score: number | null; previous: number | null; pillars: Record<string, number> | null; counts: Record<string, number> | null; top: { title: string; severity: string; pillar: string }[] }[];
  };
  /** Lo que ha hecho el Agente Connect este mes (si el cliente lo tiene). */
  agent: { conversations: number; solved_alone: number; handoffs: number; products_shown: number; approvals: number; ai_cost: number; minutes_saved: number } | null;
}

const n = (v: unknown) => Number(v ?? 0);

async function workflowTotals(tx: Tx, client: string, start: string, stop: string, rate: number) {
  const { rows } = await tx.query<{
    instance_id: string;
    workflow_id: string;
    name: string | null;
    active: boolean | null;
    runs: string;
    ok: string;
    errors: string;
    ms_sum: string;
    tokens: string;
    ai_cost: string;
    minutes_per_run: string | null;
    unit: string | null;
  }>(
    `SELECT d.instance_id, d.workflow_id, w.name, w.active, sum(d.runs) AS runs, sum(d.ok) AS ok, sum(d.errors) AS errors,
            sum(d.ms_sum) AS ms_sum, sum(d.tokens_in + d.tokens_out) AS tokens, sum(d.ai_cost) AS ai_cost, v.minutes_per_run, v.unit
       FROM n8n_daily_stats d
       JOIN n8n_instances i ON i.id = d.instance_id AND i.client = $1
       LEFT JOIN n8n_workflows w ON w.instance_id = d.instance_id AND w.n8n_id = d.workflow_id
       LEFT JOIN workflow_value v ON v.instance_id = d.instance_id AND v.workflow_id = d.workflow_id
      WHERE d.day >= $2::date AND d.day < $3::date
      GROUP BY d.instance_id, d.workflow_id, w.name, w.active, v.minutes_per_run, v.unit
      ORDER BY sum(d.runs) DESC`,
    [client, start, stop],
  );
  return rows.map((r) => {
    const s = savings(n(r.ok), n(r.minutes_per_run), rate);
    return {
      instance_id: r.instance_id,
      workflow_id: r.workflow_id,
      name: r.name ?? `Workflow ${r.workflow_id}`,
      active: Boolean(r.active),
      runs: n(r.runs),
      ok: n(r.ok),
      errors: n(r.errors),
      avg_ms: n(r.runs) ? Math.round(n(r.ms_sum) / n(r.runs)) : null,
      minutes_per_run: n(r.minutes_per_run),
      unit: r.unit,
      hours_saved: s.hours,
      value: s.value,
      ai_cost: Math.round(n(r.ai_cost) * 100) / 100,
      tokens: n(r.tokens),
    };
  });
}

async function signalTotals(tx: Tx, client: string, startTs: string, stopTs: string) {
  const { rows } = await tx.query<{ source: string; event: string; count: string; sum: string | null }>(
    `SELECT s.name AS source, e.event, count(*) AS count, sum(e.value) AS sum
       FROM signal_events e JOIN signal_sources s ON s.id = e.source_id AND s.client = $1
      WHERE e.at >= $2 AND e.at < $3 AND e.event <> 'ping'
      GROUP BY s.name, e.event ORDER BY count(*) DESC`,
    [client, startTs, stopTs],
  );
  return rows.map((r) => ({ source: r.source, event: r.event, count: n(r.count), sum: r.sum === null ? null : Math.round(n(r.sum) * 100) / 100 }));
}

export async function monthlyReport(db: Db, workspaceId: string, clientName: string, month: string): Promise<MonthlyReport | null> {
  return withWorkspace(db, workspaceId, async (tx) => {
    const ws = (
      await tx.query<MonthlyReport['company'] & { timezone: string }>(
        'SELECT name, legal_name, website, contact_email, currency, hourly_rate::float AS hourly_rate, timezone FROM workspaces WHERE id = $1',
        [workspaceId],
      )
    ).rows[0];
    const client = (
      await tx.query<MonthlyReport['client']>('SELECT name, contact_name, monthly_fee::float AS monthly_fee FROM clients WHERE name = $1', [clientName])
    ).rows[0];
    if (!client) return null;

    const range = async (m: string) =>
      (
        await tx.query<{ start_day: string; stop_day: string; start_ts: string; stop_ts: string }>(
          `SELECT to_char(d, 'YYYY-MM-DD') AS start_day, to_char(d + interval '1 month', 'YYYY-MM-DD') AS stop_day,
                  (d AT TIME ZONE $2)::text AS start_ts, ((d + interval '1 month') AT TIME ZONE $2)::text AS stop_ts
             FROM (SELECT ($1 || '-01')::timestamp AS d) x`,
          [m, ws.timezone],
        )
      ).rows[0];
    const cur = await range(month);
    const prevMonth = previousMonth(month);
    const prev = await range(prevMonth);

    const workflows = await workflowTotals(tx, clientName, cur.start_day, cur.stop_day, ws.hourly_rate);
    const prevWorkflows = await workflowTotals(tx, clientName, prev.start_day, prev.stop_day, ws.hourly_rate);

    const daily = (
      await tx.query<{ day: string; ok: string; errors: string }>(
        `SELECT to_char(d.day, 'YYYY-MM-DD') AS day, sum(d.ok) AS ok, sum(d.errors) AS errors
           FROM n8n_daily_stats d JOIN n8n_instances i ON i.id = d.instance_id AND i.client = $1
          WHERE d.day >= $2::date AND d.day < $3::date GROUP BY d.day ORDER BY d.day`,
        [clientName, cur.start_day, cur.stop_day],
      )
    ).rows.map((r) => ({ day: r.day, ok: n(r.ok), errors: n(r.errors) }));

    const webs = (
      await tx.query<{ id: string; name: string; url: string; uptime: string | null; avg_ms: string | null; checks: string; cert_expires_at: string | null }>(
        `SELECT m.id, m.name, m.url, m.cert_expires_at,
                round(100.0 * avg(c.ok::int), 2) AS uptime, round(avg(c.ms) FILTER (WHERE c.ok)) AS avg_ms, count(c.*) AS checks
           FROM monitors m LEFT JOIN monitor_checks c ON c.monitor_id = m.id AND c.at >= $2 AND c.at < $3
          WHERE m.client = $1 GROUP BY m.id ORDER BY m.name`,
        [clientName, cur.start_ts, cur.stop_ts],
      )
    ).rows.map((r) => ({ ...r, uptime: r.uptime === null ? null : n(r.uptime), avg_ms: r.avg_ms === null ? null : n(r.avg_ms), checks: n(r.checks) }));

    const incidents = (
      await tx.query<{ title: string; severity: string; opened_at: string; resolved_at: string | null; minutes: string | null }>(
        `SELECT title, severity, opened_at, resolved_at, round(extract(epoch FROM (resolved_at - opened_at)) / 60) AS minutes
           FROM incidents WHERE client = $1 AND opened_at >= $2 AND opened_at < $3 ORDER BY opened_at DESC LIMIT 50`,
        [clientName, cur.start_ts, cur.stop_ts],
      )
    ).rows.map((r) => ({ ...r, minutes: r.minutes === null ? null : n(r.minutes) }));
    const resolvedMins = incidents.filter((i) => i.minutes !== null).map((i) => i.minutes!);

    const signals = await signalTotals(tx, clientName, cur.start_ts, cur.stop_ts);
    const prevSignals = await signalTotals(tx, clientName, prev.start_ts, prev.stop_ts);

    const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((a, x) => a + f(x), 0);
    const runs = sum(workflows, (w) => w.runs);
    const ok = sum(workflows, (w) => w.ok);
    const hours = Math.round(sum(workflows, (w) => w.hours_saved) * 10) / 10;
    const value = Math.round(sum(workflows, (w) => w.value) * 100) / 100;
    const aiCost = Math.round(sum(workflows, (w) => w.ai_cost) * 100) / 100;
    const checks = sum(webs, (w) => w.checks);
    const uptime = checks ? Math.round((sum(webs, (w) => (w.uptime ?? 0) * w.checks) / checks) * 100) / 100 : null;
    const signalCount = sum(signals, (s) => s.count);
    const prevTotals = {
      runs: sum(prevWorkflows, (w) => w.runs),
      hours_saved: Math.round(sum(prevWorkflows, (w) => w.hours_saved) * 10) / 10,
      value: Math.round(sum(prevWorkflows, (w) => w.value) * 100) / 100,
      signals: sum(prevSignals, (s) => s.count),
    };

    // ---------- Pulso ----------
    const pulsoSites = await tx.query<{ id: string; name: string; url: string; score: number | null; pillars: Record<string, number> | null; counts: Record<string, number> | null; scan_id: string | null; previous: number | null }>(
      `SELECT s.id, s.name, s.url, cur.score, cur.pillars, cur.counts, cur.id AS scan_id,
              (SELECT score FROM pulso_scans p WHERE p.site_id = s.id AND p.status = 'done' AND p.finished_at < $2::date ORDER BY p.started_at DESC LIMIT 1) AS previous
         FROM sites s
         LEFT JOIN LATERAL (SELECT id, score, pillars, counts FROM pulso_scans p WHERE p.site_id = s.id AND p.status = 'done' AND p.finished_at < $3::date ORDER BY p.started_at DESC LIMIT 1) cur ON true
        WHERE s.client = $1 ORDER BY s.name`,
      [client.name, cur.start_day, cur.stop_day],
    );
    const pulso: MonthlyReport['pulso'] = { sites: [] };
    for (const ps of pulsoSites.rows) {
      const top = ps.scan_id
        ? (
            await tx.query<{ title: string; severity: string; pillar: string }>(
              `SELECT title, severity, pillar FROM pulso_findings WHERE scan_id = $1 AND severity <> 'ok'
                ORDER BY array_position(ARRAY['critica','alta','media','leve'], severity), impact DESC NULLS LAST LIMIT 5`,
              [ps.scan_id],
            )
          ).rows
        : [];
      pulso.sites.push({ name: ps.name, url: ps.url, score: ps.score, previous: ps.previous, pillars: ps.pillars, counts: ps.counts, top });
    }

    // ---------- Agente Connect ----------
    const ag = await tx.query<{ n: number; conversations: number; solved_alone: number; handoffs: number; products_shown: number; ai_cost: number; approvals: number }>(
      `SELECT (SELECT count(*)::int FROM shop_agents WHERE client = $1) AS n,
              count(c.id)::int AS conversations, count(c.id) FILTER (WHERE c.status <> 'handoff')::int AS solved_alone,
              count(c.id) FILTER (WHERE c.status = 'handoff')::int AS handoffs, coalesce(sum(c.products_shown),0)::int AS products_shown,
              coalesce(sum(c.ai_cost),0)::float AS ai_cost,
              (SELECT count(*)::int FROM approvals ap WHERE ap.action = 'agent.request' AND ap.client = $1 AND ap.created_at >= $2::date AND ap.created_at < $3::date) AS approvals
         FROM shop_agent_conversations c JOIN shop_agents a ON a.id = c.agent_id
        WHERE a.client = $1 AND c.started_at >= $2::date AND c.started_at < $3::date`,
      [client.name, cur.start_day, cur.stop_day],
    );
    const agr = ag.rows[0];
    // Cada conversación resuelta sin persona ahorra unos 4 minutos de atención.
    const agent = agr && agr.n ? { conversations: agr.conversations, solved_alone: agr.solved_alone, handoffs: agr.handoffs, products_shown: agr.products_shown, approvals: agr.approvals, ai_cost: Math.round(agr.ai_cost * 100) / 100, minutes_saved: agr.solved_alone * 4 } : null;

    return {
      client,
      company: { name: ws.name, legal_name: ws.legal_name, website: ws.website, contact_email: ws.contact_email, currency: ws.currency, hourly_rate: ws.hourly_rate },
      period: { month, label: monthLabel(month), start: cur.start_day, stop: cur.stop_day },
      totals: {
        runs,
        ok,
        errors: sum(workflows, (w) => w.errors),
        success_rate: runs ? Math.round((ok / runs) * 1000) / 10 : null,
        hours_saved: hours,
        value,
        ai_cost: aiCost,
        tokens: sum(workflows, (w) => w.tokens),
        roi: client.monthly_fee ? Math.round((value / client.monthly_fee) * 10) / 10 : null,
        uptime,
        incidents: incidents.length,
        signals: signalCount,
      },
      previous: prevTotals,
      trend: { runs: change(runs, prevTotals.runs), hours_saved: change(hours, prevTotals.hours_saved), signals: change(signalCount, prevTotals.signals) },
      workflows,
      daily,
      webs,
      incidents,
      mttr_minutes: resolvedMins.length ? Math.round(resolvedMins.reduce((a, b) => a + b, 0) / resolvedMins.length) : null,
      signals,
      pulso,
      agent,
    };
  });
}
