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

// ---------- 7. auditoría ----------
ws.close();
const audit = (await api('GET', '/v1/audit?limit=300')).data.events.filter((e) => e.ts >= startedAt);
const actions = audit.map((e) => `${e.action} ${e.object}`);
ok(actions.some((a) => a.startsWith('n8n.instance.connected')), 'Auditoría: conexión de la instancia');
ok(actions.some((a) => a.startsWith('permit.issued') && a.includes('n8n:workflow.deactivate')), 'Auditoría: la desactivación queda registrada');
ok(actions.some((a) => a.startsWith('permit.deny') && a.includes('n8n:workflow.deactivate')), 'Auditoría: el bloqueo por política queda registrado');
ok(!actions.some((a) => a.includes('n8n:sync')), 'La sincronización automática no llena la auditoría');
ok(!seen.some((t) => t.includes(N8N_KEY)) && !JSON.stringify(audit).includes(N8N_KEY), 'La clave de API de n8n nunca sale en ninguna respuesta');
const verify = (await api('GET', '/v1/audit/verify')).data;
ok(verify.ok, 'Cadena de auditoría íntegra y firmada', verify);

console.log(failures ? `\n${failures} comprobaciones fallidas` : '\nTodo correcto ✔');
process.exit(failures ? 1 : 0);
