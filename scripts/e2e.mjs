#!/usr/bin/env node
/**
 * Prueba de punta a punta de Nodaria Connect IA contra servicios reales.
 *
 * Requiere: API (4000), Shield (4100) y el servidor demo MCP (4200) con DEMO_MCP_TOKEN=demo-token-123.
 *   node scripts/e2e.mjs
 *
 * Variables opcionales: API_URL, DEMO_MCP_URL, E2E_EMAIL, E2E_PASSWORD.
 */
const API = process.env.API_URL ?? 'http://127.0.0.1:4000';
const DEMO = process.env.DEMO_MCP_URL ?? 'http://127.0.0.1:4200/mcp';
const EMAIL = process.env.E2E_EMAIL ?? 'jaime@nodariatech.es';
const PASSWORD = process.env.E2E_PASSWORD ?? 'contraseña-de-prueba-123';

let token = '';
let failures = 0;
const ok = (cond, msg, extra) => {
  console.log(`${cond ? '✔' : '✘'} ${msg}${extra !== undefined ? `  → ${typeof extra === 'string' ? extra : JSON.stringify(extra)}` : ''}`);
  if (!cond) failures++;
};

async function api(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitRun(runId, wanted, timeout = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const { data } = await api('GET', `/v1/runs/${runId}`);
    if (wanted.includes(data.status)) return data;
    await sleep(200);
  }
  throw new Error(`La ejecución ${runId} no llegó a ${wanted}`);
}

// ---------- 1. acceso ----------
const status = (await api('GET', '/v1/auth/status')).data;
if (!status.bootstrapped) {
  const r = await api('POST', '/v1/auth/bootstrap', { workspace: 'Nodaria Tech', name: 'Jaime', email: EMAIL, password: PASSWORD });
  ok(r.status === 200, 'Bootstrap del primer workspace y propietario', r.data.workspace?.name);
  token = r.data.token;
} else {
  const r = await api('POST', '/v1/auth/login', { email: EMAIL, password: PASSWORD });
  ok(r.status === 200, 'Login', r.data.role);
  token = r.data.token;
}
ok((await api('POST', '/v1/auth/login', { email: EMAIL, password: 'mala-contraseña-x' })).status === 401, 'Login con contraseña incorrecta rechazado');
const me = (await api('GET', '/v1/me')).data;
ok(me.role === 'owner', 'Sesión válida verificada con la clave pública de Shield', me.email);

// ---------- 2. secreto + servidor MCP ----------
const sec = await api('POST', '/v1/secrets', { name: 'DEMO_MCP_TOKEN', value: 'demo-token-123' });
ok(sec.status === 200, 'Secreto guardado cifrado');
const list = (await api('GET', '/v1/secrets')).data.secrets;
ok(!JSON.stringify(list).includes('demo-token-123') && !JSON.stringify(list).includes('ciphertext'), 'La lista de secretos no expone el valor');

const srv = await api('POST', '/v1/servers', { name: 'Nodaria Demo Tools', url: DEMO, authSecret: 'DEMO_MCP_TOKEN' });
ok(srv.status === 200, 'Servidor MCP registrado');
const serverId = srv.data.id;
const disc = await api('POST', `/v1/servers/${serverId}/discover`);
ok(disc.status === 200 && disc.data.tools >= 6, 'Descubrimiento de herramientas vía pasarela + Shield', disc.data);

const tools = (await api('GET', '/v1/tools')).data.tools.filter((t) => t.server_id === serverId);
const risk = Object.fromEntries(tools.map((t) => [t.name, t.risk]));
ok(risk.contar_palabras === 'read' && risk.crear_ticket === 'write' && risk.borrar_tickets === 'destructive', 'Riesgo deducido de las anotaciones MCP', risk);
const byName = Object.fromEntries(tools.map((t) => [t.name, t]));

const tryRead = await api('POST', `/v1/tools/${byName.contar_palabras.id}/try`, { args: { texto: 'hola mundo desde Connect IA' } });
ok(tryRead.status === 200 && tryRead.data.json?.palabras === 5, 'Playground: herramienta de lectura permitida', tryRead.data.text);
const tryWrite = await api('POST', `/v1/tools/${byName.crear_ticket.id}/try`, { args: { titulo: 'x' } });
ok(tryWrite.status === 409 && tryWrite.data.decision === 'ask', 'Playground: herramienta de escritura pide aprobación', tryWrite.data.error);

// ---------- 3. flujo con rama y aprobación ----------
const wf = (await api('POST', '/v1/workflows', { name: 'Triaje de soporte (e2e)' })).data;
const graph = {
  nodes: [
    { id: 'inicio', type: 'trigger', position: { x: 0, y: 160 }, data: { label: 'Mensaje de cliente' } },
    { id: 'clasificar', type: 'mcp_tool', position: { x: 300, y: 160 }, data: { label: 'Clasificar prioridad', serverId, tool: 'clasificar_prioridad', args: { mensaje: '{{input}}' } } },
    { id: 'es_alta', type: 'condition', position: { x: 600, y: 160 }, data: { label: '¿Prioridad alta?', value: '{{last.text}}', operator: 'equals', compare: 'alta' } },
    { id: 'ticket', type: 'mcp_tool', position: { x: 900, y: 40 }, data: { label: 'Crear ticket', serverId, tool: 'crear_ticket', args: { titulo: 'Urgente: {{input}}', prioridad: 'alta' } } },
    { id: 'respuesta', type: 'agent', position: { x: 900, y: 280 }, data: { label: 'Redactar respuesta', prompt: 'Responde amablemente a: {{input}}' } },
    { id: 'fin_ticket', type: 'output', position: { x: 1200, y: 40 }, data: { label: 'Ticket creado', template: 'Ticket: {{steps.ticket.json.id}}' } },
    { id: 'fin_resp', type: 'output', position: { x: 1200, y: 280 }, data: { label: 'Respuesta', template: '{{last.text}}' } },
  ],
  edges: [
    { id: 'e1', source: 'inicio', target: 'clasificar' },
    { id: 'e2', source: 'clasificar', target: 'es_alta' },
    { id: 'e3', source: 'es_alta', target: 'ticket', sourceHandle: 'true' },
    { id: 'e4', source: 'es_alta', target: 'respuesta', sourceHandle: 'false' },
    { id: 'e5', source: 'ticket', target: 'fin_ticket' },
    { id: 'e6', source: 'respuesta', target: 'fin_resp' },
  ],
};
const saved = await api('PUT', `/v1/workflows/${wf.id}`, { graph });
ok(saved.status === 200 && saved.data.version === 2, 'Flujo guardado como versión 2', saved.data);
const bad = await api('PUT', `/v1/workflows/${wf.id}`, { graph: { ...graph, edges: [...graph.edges, { id: 'ciclo', source: 'fin_ticket', target: 'inicio' }] } });
ok(bad.status === 422, 'Un flujo con ciclo se rechaza', bad.data.issues?.[0]?.message);

// WebSocket en vivo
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
ok(true, 'WebSocket en vivo autenticado');

// Rama urgente: se pausa en crear_ticket hasta aprobar
let run = await api('POST', `/v1/workflows/${wf.id}/runs`, { input: 'La web está caída, es urgente' });
ok(run.status === 202, 'Ejecución lanzada');
let r = await waitRun(run.data.runId, ['paused', 'error', 'ok']);
ok(r.status === 'paused', 'Se pausa esperando aprobación en "Crear ticket"', r.steps.map((s) => `${s.node_id}:${s.status}`).join(' '));
ok(events.some((e) => e.type === 'approval.requested' && e.nodeId === 'ticket'), 'Evento approval.requested recibido en vivo');
await api('POST', `/v1/runs/${run.data.runId}/approve`);
r = await waitRun(run.data.runId, ['ok', 'error']);
ok(r.status === 'ok' && /Ticket: TCK-\d+/.test(r.output), 'Tras aprobar, el flujo termina y crea el ticket', r.output);

// Rama normal: agente (simulado si no hay ANTHROPIC_API_KEY)
run = await api('POST', `/v1/workflows/${wf.id}/runs`, { input: 'Tengo una duda cuando puedas' });
r = await waitRun(run.data.runId, ['ok', 'error', 'paused']);
ok(r.status === 'ok' && r.steps.some((s) => s.node_id === 'respuesta') && !r.steps.some((s) => s.node_id === 'ticket'), 'La condición envía la consulta normal al agente', r.output?.slice(0, 80));

const types = new Set(events.filter((e) => e.runId === run.data.runId).map((e) => e.type));
ok(['run.started', 'step.started', 'tool.called', 'tool.result', 'step.finished', 'run.finished'].every((t) => types.has(t)), 'Secuencia completa de eventos en vivo', [...types]);
ws.close();

// ---------- 4. políticas y auditoría ----------
await api('PUT', '/v1/policies', { rules: [{ scope: 'workspace', server_id: serverId, tool: 'contar_palabras', decision: 'deny' }] });
const denied = await api('POST', `/v1/tools/${byName.contar_palabras.id}/try`, { args: { texto: 'hola' } });
ok(denied.status === 403, 'Una regla "deny" bloquea la herramienta', denied.data.error);
await api('PUT', '/v1/policies', { rules: [] });

const audit = (await api('GET', '/v1/audit?limit=200')).data.events;
const actions = new Set(audit.map((e) => e.action));
ok(['permit.issued', 'permit.redeemed', 'permit.ask', 'permit.deny', 'approval.granted', 'secret.stored', 'workflow.saved'].every((a) => actions.has(a)), 'Auditoría registra permisos, aprobaciones y cambios', audit.length + ' eventos');
ok(!JSON.stringify(audit).includes('demo-token-123'), 'El secreto nunca aparece en la auditoría');
const verify = (await api('GET', '/v1/audit/verify')).data;
ok(verify.ok, 'Cadena de auditoría íntegra y firmada', verify);

console.log(failures ? `\n${failures} comprobaciones fallidas` : '\nTodo correcto ✔');
process.exit(failures ? 1 : 0);
