#!/usr/bin/env node
/**
 * Prueba de punta a punta de Nodaria Connect IA contra servicios reales:
 * API (4000), Shield (4100), un n8n de pruebas con los workflows de scripts/n8n-demo-seed.py
 * y el servidor MCP de demostración (4200).
 *
 *   N8N_URL=http://127.0.0.1:5678 N8N_API_KEY=... node scripts/e2e.mjs
 */
const API = process.env.API_URL ?? 'http://127.0.0.1:4000';
const N8N = process.env.N8N_URL ?? 'http://127.0.0.1:5678';
const N8N_KEY = process.env.N8N_API_KEY;
const DEMO_MCP = process.env.DEMO_MCP_URL ?? 'http://127.0.0.1:4200/mcp';
const EMAIL = process.env.E2E_EMAIL ?? 'e2e@nodaria.local';
const PASSWORD = process.env.E2E_PASSWORD ?? 'contraseña-de-prueba-123';
if (!N8N_KEY) throw new Error('Define N8N_API_KEY');

const startedAt = new Date().toISOString();
let token = '';
let failures = 0;
const ok = (cond, msg, extra) => {
  console.log(`${cond ? '✔' : '✘'} ${msg}${extra !== undefined ? `  → ${typeof extra === 'string' ? extra : JSON.stringify(extra)}` : ''}`);
  if (!cond) failures++;
};
const seen = []; // todas las respuestas, para comprobar que la clave de n8n nunca sale
async function api(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  seen.push(text);
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, data };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 1. acceso ----------
const status = (await api('GET', '/v1/auth/status')).data;
const auth = status.bootstrapped
  ? await api('POST', '/v1/auth/login', { email: EMAIL, password: PASSWORD })
  : await api('POST', '/v1/auth/bootstrap', { workspace: 'Nodaria Tech', name: 'Equipo', email: EMAIL, password: PASSWORD, setupToken: process.env.E2E_SETUP_TOKEN });
ok(auth.status === 200, 'Acceso al panel', auth.data.role);
token = auth.data.token;

// ---------- 2. conectar la instancia de n8n ----------
let inst = (await api('GET', '/v1/instances')).data.instances.find((i) => i.base_url === N8N);
if (inst) await api('DELETE', `/v1/instances/${inst.id}`);
const created = await api('POST', '/v1/instances', { name: 'n8n de pruebas', client: 'Cliente e2e', baseUrl: `${N8N}/api/v1/`, apiKey: N8N_KEY });
ok(created.status === 200 && created.data.status === 'online', 'Instancia de n8n conectada y sincronizada', created.data.status);
inst = created.data;
const bad = await api('POST', '/v1/instances', { name: 'clave mala', client: 'Otro', baseUrl: 'http://127.0.0.1:5678/', apiKey: 'x'.repeat(40) });
ok(bad.status === 409, 'No se puede conectar dos veces la misma instancia', bad.data.error);

const secrets = (await api('GET', '/v1/secrets')).data.secrets;
ok(secrets.some((s) => s.name === inst.api_key_secret), 'La clave de n8n se guarda como secreto cifrado', inst.api_key_secret);

// ---------- 3. workflows, agentes y MCP ----------
const wfs = (await api('GET', `/v1/n8n/workflows?instance=${inst.id}`)).data.workflows;
ok(wfs.length >= 4, 'Workflows leídos de n8n', wfs.length);
const pedidos = wfs.find((w) => w.name.startsWith('Globo'));
const agentes = (await api('GET', '/v1/agents')).data;
const agent = agentes.agents.find((a) => a.instance_id === inst.id);
ok(agent?.agent.node === 'Agente clasificador' && agent.agent.model && agent.agent.tools[0]?.kind === 'mcp', 'Agente IA detectado con modelo y herramienta MCP', agent?.agent);
ok(agentes.mcpServers.some((m) => m.instance_id === inst.id && m.exposes.tools.includes('Calculadora')), 'Workflow que expone herramientas por MCP detectado');
const detail = (await api('GET', `/v1/n8n/workflows/${inst.id}/${pedidos.n8n_id}`)).data;
ok(detail.graph.nodes.length === 5 && detail.graph.edges.length === 4 && detail.editor_url.startsWith(N8N), 'Grafo del workflow listo para el lienzo', `${detail.graph.nodes.length} nodos`);

// ---------- 4. en vivo ----------
const events = [];
const ws = new WebSocket(API.replace(/^http/, 'ws') + '/v1/live');
await new Promise((resolve, reject) => {
  ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token }));
  ws.onmessage = (m) => {
    const e = JSON.parse(m.data);
    if (e.type === 'hello') resolve();
    else events.push(e);
  };
  ws.onerror = reject;
  setTimeout(() => reject(new Error('ws timeout')), 5000);
});
const t0 = Date.now();
await fetch(`${N8N}/webhook/globo-pedido`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cliente: 'Cliente e2e confidencial', importe: 250 }) });
let live;
while (Date.now() - t0 < 20000 && !live) {
  live = events.find((e) => e.type === 'execution.updated' && e.instanceId === inst.id && e.workflowId === pedidos.n8n_id && e.status === 'success');
  await sleep(250);
}
ok(Boolean(live), 'La ejecución nueva llega en vivo por WebSocket', live ? `${((Date.now() - t0) / 1000).toFixed(1)} s` : 'no llegó');

const ev = live ? (await api('GET', `/v1/n8n/executions/${inst.id}/${live.executionId}`)).data : {};
ok(ev.nodes?.['Avisar a tienda']?.status === 'success' && !ev.nodes?.['Sin aviso'], 'Detalle nodo a nodo con la rama tomada', Object.keys(ev.nodes ?? {}));
ok(!JSON.stringify(ev).includes('confidencial'), 'El detalle no copia los datos del cliente');

const failed = (await api('GET', `/v1/n8n/executions?instance=${inst.id}&status=error&limit=1`)).data.executions[0];
if (failed) {
  const fe = (await api('GET', `/v1/n8n/executions/${inst.id}/${failed.id}`)).data;
  ok(fe.failedNode && fe.error, 'Las ejecuciones fallidas indican nodo y motivo', `${fe.failedNode}: ${fe.error}`);
}

// ---------- 5. acciones gobernadas ----------
const off = await api('POST', `/v1/n8n/workflows/${inst.id}/${pedidos.n8n_id}/deactivate`);
ok(off.status === 200 && off.data.result.active === false, 'Desactivar un workflow desde el panel', off.data.result);
ok(!JSON.stringify(off.data).includes('"nodes"'), 'La respuesta no reenvía el workflow completo de n8n');
const on = await api('POST', `/v1/n8n/workflows/${inst.id}/${pedidos.n8n_id}/activate`);
ok(on.status === 200 && on.data.result.active === true, 'Volver a activarlo');

await api('PUT', '/v1/policies', { rules: [{ scope: 'workspace', server_id: inst.id, tool: 'n8n:workflow.deactivate', decision: 'deny' }] });
const denied = await api('POST', `/v1/n8n/workflows/${inst.id}/${pedidos.n8n_id}/deactivate`);
ok(denied.status === 403, 'Una política "denegar" bloquea la acción aunque la pida un propietario', denied.data.error);
await api('PUT', '/v1/policies', { rules: [] });

// ---------- 6. servidores MCP ----------
await api('POST', '/v1/secrets', { name: 'DEMO_MCP_TOKEN', value: 'demo-token-123' });
const srv = await api('POST', '/v1/servers', { name: `Demo MCP ${Date.now()}`, url: DEMO_MCP, authSecret: 'DEMO_MCP_TOKEN' });
const disc = await api('POST', `/v1/servers/${srv.data.id}/discover`);
ok(disc.status === 200 && disc.data.tools >= 6, 'Catálogo MCP: descubrimiento de herramientas con secreto inyectado', disc.data);

// ---------- 7. operaciones, negocio, aprobaciones y MCP (F2–F6) ----------
const me = await api('GET', '/v1/me');
ok(me.status === 200 && me.data.email === EMAIL, 'Perfil del usuario', me.data.role);
const wsPatch = await api('PATCH', '/v1/workspace', { legal_name: 'Nodaria Tech (e2e)', hourly_rate: 40 });
ok(wsPatch.status === 200 && wsPatch.data.hourly_rate === 40, 'Datos de la empresa editables');

await api('POST', '/v1/alerts/rules/recommended');
const rules = (await api('GET', '/v1/alerts/rules')).data.rules;
ok(['execution_failed', 'instance_down', 'monitor_down', 'cert_expiring'].every((k) => rules.some((r) => r.kind === k)), 'Reglas de aviso recomendadas', rules.length);
const mUp = await api('POST', '/v1/monitors', { client: 'Cliente e2e', name: 'n8n healthz', url: `${N8N}/healthz`, interval_s: 30 });
const mDown = await api('POST', '/v1/monitors', { client: 'Cliente e2e', name: 'Web caída', url: 'http://127.0.0.1:59998/', interval_s: 30 });
ok(mUp.status === 200 && mDown.status === 200, 'Monitores de webs creados', mUp.data.error ?? mDown.data.error);
let mons = [];
for (let i = 0; i < 20; i++) {
  await sleep(1000);
  mons = (await api('GET', '/v1/monitors')).data.monitors ?? [];
  if (mons.find((m) => m.id === mUp.data.id)?.status === 'up' && mons.find((m) => m.id === mDown.data.id)?.status === 'down') break;
}
ok(mons.find((m) => m.id === mUp.data.id)?.status === 'up', 'Una web que responde aparece como «funciona»');
ok(mons.find((m) => m.id === mDown.data.id)?.status === 'down', 'Una web que no responde aparece como caída', mons.find((m) => m.id === mDown.data.id)?.last_error);
const inc = (await api('GET', '/v1/incidents')).data.incidents ?? [];
ok(inc.some((i) => i.title.includes('Web caída') && i.status === 'open'), 'La caída abre una incidencia', inc.length);

const src = await api('POST', '/v1/signals/sources', { client: 'Cliente e2e', name: 'Tienda e2e' });
const hook = src.data.url.slice(src.data.url.indexOf('/v1/hooks/'));
const s1 = await fetch(API + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'pedido', value: 12.5 }) });
const s2 = await fetch(`${API}${hook}?event=pedido&value_from=total`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ total: '7.50', billing: { email: 'privado@cliente.es' } }) });
ok(s1.status === 202 && s2.status === 202, 'Señales recibidas desde cualquier plataforma');
const srcs = (await api('GET', '/v1/signals/sources')).data.sources;
const pedido = srcs.find((x) => x.id === src.data.id)?.last_24h.find((e) => e.event === 'pedido');
ok(pedido?.count === 2 && pedido?.sum === 20, 'Las señales se cuentan y suman', pedido);
const evs = await api('GET', `/v1/signals/events?source=${src.data.id}`);
ok(!JSON.stringify(evs.data).includes('privado@cliente.es'), 'De una señal no se guarda el resto del cuerpo');
ok((await fetch(`${API}/v1/hooks/sig_inventado_0000000000`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"event":"x"}' })).status === 404, 'Un token de señales inventado se rechaza');

const clients = (await api('GET', '/v1/clients')).data.clients;
const cli = clients.find((c) => c.name === 'Cliente e2e');
ok(Boolean(cli), 'El cliente tiene ficha automáticamente');
await api('PATCH', `/v1/clients/${cli.id}`, { monthly_fee: 50 });
await api('PUT', `/v1/n8n/workflows/${inst.id}/${pedidos.n8n_id}/value`, { minutes_per_run: 6, unit: 'pedidos avisados' });
const month = new Date().toISOString().slice(0, 7);
const rep = await api('GET', `/v1/reports/${encodeURIComponent('Cliente e2e')}?month=${month}`);
ok(rep.status === 200 && rep.data.totals.runs > 0, 'Informe mensual del cliente', rep.data.totals);
ok(rep.data.workflows?.some((w) => w.unit === 'pedidos avisados' && w.minutes_per_run === 6), 'El informe usa el valor de cada workflow');

const portal = await api('POST', `/v1/clients/${cli.id}/portal`);
const ptoken = portal.data.url.split('/portal/')[1];
const pview = await fetch(`${API}/v1/portal/${ptoken}`);
const pdata = await pview.json();
ok(pview.status === 200 && pdata.client === 'Cliente e2e' && !JSON.stringify(pdata).includes(N8N_KEY), 'Portal del cliente sin cuenta', pdata.status);
await api('DELETE', `/v1/clients/${cli.id}/portal`);
ok((await fetch(`${API}/v1/portal/${ptoken}`)).status === 404, 'Un portal desactivado deja de funcionar');

ok(Boolean((await api('GET', '/v1/push/key')).data.publicKey), 'Claves de notificaciones push generadas');

// Equipo: un operador pide una acción y queda pendiente de aprobación.
const opEmail = `operador-${Date.now()}@nodaria.local`;
const inv = await api('POST', '/v1/members', { email: opEmail, name: 'Operador e2e', role: 'operator' });
ok(inv.status === 200 && Boolean(inv.data.temporaryPassword), 'Añadir a alguien al equipo con contraseña temporal');
const ownerToken = token;
token = (await api('POST', '/v1/auth/login', { email: opEmail, password: inv.data.temporaryPassword })).data.token;
const opAct = await api('POST', `/v1/n8n/workflows/${inst.id}/${pedidos.n8n_id}/deactivate`, { reason: 'e2e' });
token = ownerToken;
ok(opAct.status === 202 && opAct.data.pending, 'Un operador no puede desactivar solo: se pide aprobación', opAct.data);
const denyOp = await api('POST', `/v1/approvals/${opAct.data.approvalId}/deny`);
ok(denyOp.data.status === 'denied', 'El administrador deniega la petición');

// Connect IA como servidor MCP.
const { createRequire } = await import('node:module');
const req = createRequire(new URL('../apps/api/package.json', import.meta.url));
const { Client, StreamableHTTPClientTransport } = await import(req.resolve('@modelcontextprotocol/client'));
const agentTok = (await api('POST', '/v1/me/tokens', { name: 'Agente e2e', can_act: true })).data.token;
const mcp = new Client({ name: 'e2e', version: '1.0.0' });
await mcp.connect(new StreamableHTTPClientTransport(new URL(`${API}/mcp`), { requestInit: { headers: { authorization: `Bearer ${agentTok}` } } }));
const toolNames = (await mcp.listTools()).tools.map((t) => t.name);
ok(['resumen_operaciones', 'fallos_recientes', 'informe_mensual', 'pedir_reintento'].every((t) => toolNames.includes(t)), 'Servidor MCP de Connect IA', toolNames.length);
const resumen = JSON.parse((await mcp.callTool({ name: 'resumen_operaciones', arguments: {} })).content[0].text);
ok(typeof resumen.n8n === 'number', 'Un agente consulta el estado general', { n8n: resumen.n8n, fallos: resumen.fallos_24h });
const pide = JSON.parse((await mcp.callTool({ name: 'pedir_activar_workflow', arguments: { instancia_id: inst.id, workflow_id: pedidos.n8n_id, motivo: 'Prueba de extremo a extremo' } })).content[0].text);
ok(pide.estado === 'pendiente_de_aprobacion', 'Lo que pide un agente nunca se aprueba solo', pide.estado);
const aprobada = await api('POST', `/v1/approvals/${pide.aprobacion_id}/approve`);
ok(aprobada.data.status === 'approved', 'Al aprobarla, la acción se ejecuta', aprobada.data.result);
await mcp.close();
ok((await fetch(`${API}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status === 401, 'El servidor MCP exige token');

// ---------- 8. auditoría ----------
ws.close();
const audit = (await api('GET', '/v1/audit?limit=300')).data.events.filter((e) => e.ts >= startedAt);
const actions = audit.map((e) => `${e.action} ${e.object}`);
ok(actions.some((a) => a.startsWith('n8n.instance.connected')), 'Auditoría: conexión de la instancia');
ok(actions.some((a) => a.startsWith('permit.issued') && a.includes('n8n:workflow.deactivate')), 'Auditoría: la desactivación queda registrada');
ok(actions.some((a) => a.startsWith('permit.deny') && a.includes('n8n:workflow.deactivate')), 'Auditoría: el bloqueo por política queda registrado');
ok(actions.some((a) => a.startsWith('approval.approved')) && actions.some((a) => a.startsWith('mcp.tool_called')), 'Auditoría: aprobaciones y llamadas de agentes');
ok(!actions.some((a) => a.includes('n8n:sync')), 'La sincronización automática no llena la auditoría');
ok(!seen.some((t) => t.includes(N8N_KEY)) && !JSON.stringify(audit).includes(N8N_KEY), 'La clave de API de n8n nunca sale en ninguna respuesta');
const verify = (await api('GET', '/v1/audit/verify')).data;
ok(verify.ok, 'Cadena de auditoría íntegra y firmada', verify);

console.log(failures ? `\n${failures} comprobaciones fallidas` : '\nTodo correcto ✔');
process.exit(failures ? 1 : 0);
