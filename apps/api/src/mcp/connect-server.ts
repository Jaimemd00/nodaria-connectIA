/**
 * Connect IA como servidor MCP: Claude (Desktop, Code…) u otro agente puede consultar el estado
 * de todos los clientes y PEDIR acciones. Las acciones nunca se aprueban solas: pasan por las
 * políticas de Shield y, si hace falta, por la aprobación de un administrador (con aviso al móvil).
 * Nunca se devuelve el contenido de las ejecuciones (datos de clientes): solo estados, nodos y motivos.
 */
import { McpServer } from '@modelcontextprotocol/server';
import { MONTH, toExecutionView, type ViewGraph } from '@nodaria/connect-shared';
import * as z from 'zod/v4';
import { withWorkspace } from '../db.js';
import type { Deps } from '../deps.js';
import { monthlyReport } from '../metrics/report.js';
import type { ActionOp } from '../ops/actions.js';

export interface McpPrincipal {
  tokenId: string;
  tokenName: string;
  workspaceId: string;
  userId: string;
  email: string;
  canAct: boolean;
}

const json = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] });
const fail = (msg: string) => ({ content: [{ type: 'text' as const, text: msg }], isError: true });
const currentMonth = () => new Date().toISOString().slice(0, 7);

export function buildConnectServer(deps: Deps, p: McpPrincipal) {
  const { db, shield, actions, n8nAccess } = deps;
  const q = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    withWorkspace(db, p.workspaceId, (tx) => tx.query<T>(sql, params)).then((r) => r.rows);
  const audit = (tool: string, data: Record<string, unknown> = {}) =>
    shield.audit(p.workspaceId, p.userId, 'mcp.tool_called', `mcp:${tool}`, { token: p.tokenName, ...data }).catch(() => {});

  const server = new McpServer(
    { name: 'nodaria-connect-ia', version: '1.0.0' },
    {
      instructions:
        'Panel de operaciones de Nodaria Tech: n8n, webs, señales de negocio, incidencias e informes de cada cliente. ' +
        'Empieza por resumen_operaciones. Las herramientas pedir_* no ejecutan nada por sí solas: crean una petición que aprueba un humano. ' +
        'Responde siempre en español.',
    },
  );
  const read = { readOnlyHint: true, openWorldHint: false } as const;

  server.registerTool(
    'resumen_operaciones',
    { description: 'Estado general: n8n conectados, webs caídas, incidencias abiertas, aprobaciones pendientes y actividad de 24 h.', inputSchema: z.object({}), annotations: read },
    async () => {
      audit('resumen_operaciones');
      const [t] = await q(
        `SELECT (SELECT count(*)::int FROM n8n_instances) AS n8n, (SELECT count(*)::int FROM n8n_instances WHERE status = 'online') AS n8n_online,
                (SELECT count(*)::int FROM monitors WHERE NOT paused) AS webs, (SELECT count(*)::int FROM monitors WHERE NOT paused AND status = 'down') AS webs_caidas,
                (SELECT count(*)::int FROM n8n_executions WHERE started_at > now() - interval '24 hours') AS ejecuciones_24h,
                (SELECT count(*)::int FROM n8n_executions WHERE started_at > now() - interval '24 hours' AND status IN ('error','crashed')) AS fallos_24h,
                (SELECT count(*)::int FROM approvals WHERE status = 'pending' AND expires_at > now()) AS aprobaciones_pendientes`,
      );
      const incidencias = await q(
        "SELECT title AS titulo, client AS cliente, severity AS gravedad, status AS estado, opened_at AS desde FROM incidents WHERE status <> 'resolved' ORDER BY opened_at DESC LIMIT 15",
      );
      return json({ ...t, incidencias_abiertas: incidencias });
    },
  );

  server.registerTool(
    'listar_clientes',
    { description: 'Clientes con sus conexiones n8n, webs vigiladas, fuentes de señales, incidencias abiertas y cuota.', inputSchema: z.object({}), annotations: read },
    async () => {
      audit('listar_clientes');
      return json(
        await q(
          `SELECT c.name AS cliente, c.contact_name AS contacto, c.monthly_fee::float AS cuota_mensual,
                  (SELECT count(*)::int FROM n8n_instances i WHERE i.client = c.name) AS n8n,
                  (SELECT count(*)::int FROM monitors m WHERE m.client = c.name) AS webs,
                  (SELECT count(*)::int FROM signal_sources s WHERE s.client = c.name) AS fuentes,
                  (SELECT count(*)::int FROM incidents x WHERE x.client = c.name AND x.status <> 'resolved') AS incidencias_abiertas
             FROM clients c ORDER BY c.name`,
        ),
      );
    },
  );

  server.registerTool(
    'incidencias',
    {
      description: 'Incidencias (fallos, caídas, certificados, señales que faltan). Por defecto solo las abiertas.',
      inputSchema: z.object({ todas: z.boolean().default(false), cliente: z.string().optional() }),
      annotations: read,
    },
    async ({ todas, cliente }) => {
      audit('incidencias');
      return json(
        await q(
          `SELECT id, title AS titulo, detail AS detalle, client AS cliente, severity AS gravedad, status AS estado, occurrences AS veces, opened_at AS abierta, resolved_at AS resuelta
             FROM incidents WHERE ($1 OR status <> 'resolved') AND ($2::text IS NULL OR client = $2) ORDER BY opened_at DESC LIMIT 50`,
          [todas, cliente ?? null],
        ),
      );
    },
  );

  server.registerTool(
    'fallos_recientes',
    {
      description: 'Ejecuciones de n8n que han fallado, con el nodo y el motivo. Incluye los identificadores para ver el detalle o pedir un reintento.',
      inputSchema: z.object({ horas: z.number().min(1).max(720).default(24), cliente: z.string().optional() }),
      annotations: read,
    },
    async ({ horas, cliente }) => {
      audit('fallos_recientes');
      return json(
        await q(
          `SELECT i.client AS cliente, e.instance_id AS instancia_id, e.n8n_id AS ejecucion_id, e.workflow_n8n_id AS workflow_id, w.name AS workflow,
                  e.status AS estado, e.error_summary AS motivo, e.started_at AS inicio
             FROM n8n_executions e JOIN n8n_instances i ON i.id = e.instance_id
             LEFT JOIN n8n_workflows w ON w.instance_id = e.instance_id AND w.n8n_id = e.workflow_n8n_id
            WHERE e.status IN ('error','crashed') AND e.started_at > now() - make_interval(hours => $1::int) AND ($2::text IS NULL OR i.client = $2)
            ORDER BY e.started_at DESC LIMIT 40`,
          [Math.round(horas), cliente ?? null],
        ),
      );
    },
  );

  server.registerTool(
    'buscar_workflows',
    {
      description: 'Workflows de n8n de los clientes, con su estado y actividad de 24 h. Filtra por texto en el nombre o por cliente.',
      inputSchema: z.object({ texto: z.string().optional(), cliente: z.string().optional() }),
      annotations: read,
    },
    async ({ texto, cliente }) => {
      audit('buscar_workflows');
      return json(
        await q(
          `SELECT i.client AS cliente, w.instance_id AS instancia_id, w.n8n_id AS workflow_id, w.name AS nombre, w.active AS activo,
                  jsonb_array_length(w.agents) AS agentes_ia, w.triggers AS disparadores,
                  (SELECT count(*)::int FROM n8n_executions e WHERE e.instance_id = w.instance_id AND e.workflow_n8n_id = w.n8n_id AND e.started_at > now() - interval '24 hours') AS ejecuciones_24h,
                  (SELECT count(*)::int FROM n8n_executions e WHERE e.instance_id = w.instance_id AND e.workflow_n8n_id = w.n8n_id AND e.started_at > now() - interval '24 hours' AND e.status IN ('error','crashed')) AS fallos_24h
             FROM n8n_workflows w JOIN n8n_instances i ON i.id = w.instance_id
            WHERE NOT w.archived AND ($1::text IS NULL OR w.name ILIKE '%' || $1 || '%') AND ($2::text IS NULL OR i.client = $2)
            ORDER BY i.client, w.name LIMIT 60`,
          [texto ?? null, cliente ?? null],
        ),
      );
    },
  );

  server.registerTool(
    'detalle_ejecucion',
    {
      description: 'Recorrido de una ejecución nodo a nodo: estado, duración, nodo que falló y motivo. No incluye los datos que procesó.',
      inputSchema: z.object({ instancia_id: z.string().uuid(), ejecucion_id: z.string().min(1).max(40) }),
      annotations: read,
    },
    async ({ instancia_id, ejecucion_id }) => {
      audit('detalle_ejecucion', { execution: ejecucion_id });
      const [inst] = await q<{ id: string; workspace_id: string; name: string; client: string; base_url: string; api_key_secret: string }>(
        'SELECT id, workspace_id, name, client, base_url, api_key_secret FROM n8n_instances WHERE id = $1',
        [instancia_id],
      );
      if (!inst) return fail('No existe esa conexión de n8n');
      try {
        const exec = await n8nAccess.with(inst, 'execution.read', { execution: ejecucion_id }, { actor: p.userId }, (c) => c.getExecution(ejecucion_id));
        const [wf] = await q<{ graph: ViewGraph; name: string }>('SELECT graph, name FROM n8n_workflows WHERE instance_id = $1 AND n8n_id = $2', [inst.id, String(exec.workflowId)]);
        const v = toExecutionView(exec, wf?.graph ?? { nodes: [], edges: [] });
        return json({ cliente: inst.client, workflow: wf?.name, ...v, edgesTaken: undefined });
      } catch (err) {
        return fail(`No se pudo leer: ${(err as Error).message.split('\n')[0].slice(0, 200)}`);
      }
    },
  );

  server.registerTool(
    'estado_webs',
    { description: 'Webs y APIs vigiladas: si responden, tiempo de respuesta, disponibilidad 24 h y días de certificado SSL.', inputSchema: z.object({ cliente: z.string().optional() }), annotations: read },
    async ({ cliente }) => {
      audit('estado_webs');
      return json(
        await q(
          `SELECT m.client AS cliente, m.name AS web, m.url, m.status AS estado, m.latency_ms AS ms, m.last_error AS error,
                  floor(extract(epoch FROM (m.cert_expires_at - now())) / 86400)::int AS dias_certificado,
                  (SELECT round(100.0 * avg(ok::int), 2)::float FROM monitor_checks c WHERE c.monitor_id = m.id AND c.at > now() - interval '24 hours') AS disponibilidad_24h
             FROM monitors m WHERE ($1::text IS NULL OR m.client = $1) ORDER BY m.client, m.name`,
          [cliente ?? null],
        ),
      );
    },
  );

  server.registerTool(
    'actividad_negocio',
    {
      description: 'Señales de negocio recibidas (pedidos, leads, copias…): cuántas y su suma, por cliente y evento.',
      inputSchema: z.object({ horas: z.number().min(1).max(24 * 62).default(24), cliente: z.string().optional() }),
      annotations: read,
    },
    async ({ horas, cliente }) => {
      audit('actividad_negocio');
      return json(
        await q(
          `SELECT s.client AS cliente, s.name AS fuente, e.event AS evento, count(*)::int AS cantidad, round(sum(e.value), 2)::float AS suma, max(e.at) AS ultima
             FROM signal_events e JOIN signal_sources s ON s.id = e.source_id
            WHERE e.at > now() - make_interval(hours => $1::int) AND ($2::text IS NULL OR s.client = $2)
            GROUP BY s.client, s.name, e.event ORDER BY s.client, count(*) DESC`,
          [Math.round(horas), cliente ?? null],
        ),
      );
    },
  );

  server.registerTool(
    'informe_mensual',
    {
      description: 'Informe de un cliente para un mes (AAAA-MM; por defecto el actual): ejecuciones, horas ahorradas, valor, coste de IA, webs, incidencias y señales.',
      inputSchema: z.object({ cliente: z.string().min(1), mes: z.string().regex(MONTH).optional() }),
      annotations: read,
    },
    async ({ cliente, mes }) => {
      audit('informe_mensual', { client: cliente });
      const r = await monthlyReport(db, p.workspaceId, cliente, mes ?? currentMonth());
      return r ? json(r) : fail(`No hay ningún cliente llamado «${cliente}». Usa listar_clientes.`);
    },
  );

  // ---------- peticiones de acción (siempre revisables por un humano) ----------
  const ask = (name: string, op: ActionOp, what: string, idField: 'workflow_id' | 'ejecucion_id') =>
    server.registerTool(
      name,
      {
        description: `Pide ${what}. No se ejecuta sin más: pasa por las políticas de seguridad y normalmente queda pendiente de que un administrador lo apruebe (le llega al móvil). Explica el motivo.`,
        inputSchema: z.object({ instancia_id: z.string().uuid(), [idField]: z.string().min(1).max(40), motivo: z.string().min(5).max(300) }),
        annotations: { readOnlyHint: false, destructiveHint: op === 'workflow.deactivate' || op === 'execution.stop', idempotentHint: false, openWorldHint: true },
      },
      async (args: Record<string, string>) => {
        if (!p.canAct) return fail('Este token solo puede consultar. Crea otro con permiso para pedir acciones en Tu perfil → Acceso para agentes.');
        audit(name, { target: args[idField] });
        try {
          const out = await actions.request(
            p.workspaceId,
            { op, instanceId: args.instancia_id, target: args[idField], reason: args.motivo },
            { userId: p.userId, label: `Agente «${p.tokenName}» de ${p.email}`, via: 'mcp', selfApprove: null },
          );
          return json(
            out.status === 'pending'
              ? { estado: 'pendiente_de_aprobacion', aprobacion_id: out.approvalId, caduca: out.expiresAt, nota: 'Usa estado_aprobacion para saber si se ha aprobado.' }
              : { estado: 'hecho', resultado: out.result },
          );
        } catch (err) {
          return fail((err as Error).message.split('\n')[0].slice(0, 200));
        }
      },
    );
  ask('pedir_reintento', 'execution.retry', 'reintentar una ejecución fallida de n8n', 'ejecucion_id');
  ask('pedir_parar_ejecucion', 'execution.stop', 'parar una ejecución en curso', 'ejecucion_id');
  ask('pedir_activar_workflow', 'workflow.activate', 'activar un workflow de n8n', 'workflow_id');
  ask('pedir_desactivar_workflow', 'workflow.deactivate', 'desactivar un workflow de n8n', 'workflow_id');

  server.registerTool(
    'estado_aprobacion',
    { description: 'Estado de una petición: pendiente, aprobada, denegada, caducada o fallida, con el resultado.', inputSchema: z.object({ aprobacion_id: z.string().uuid() }), annotations: read },
    async ({ aprobacion_id }) => {
      const [a] = await q(
        `SELECT summary AS peticion, status AS estado, decided_by AS decidida_por, decided_at AS decidida, result AS resultado, expires_at AS caduca
           FROM approvals WHERE id = $1`,
        [aprobacion_id],
      );
      return a ? json(a) : fail('No existe esa petición');
    },
  );

  return server;
}
