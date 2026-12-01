#!/usr/bin/env node
/**
 * Prueba de punta a punta de Pulso, servidores VPS y Agente Connect contra la API real (4000).
 * Levanta una «tienda de pruebas» en 127.0.0.1:4300 con problemas a propósito (un .env a la vista,
 * WordPress antiguo, cookies sin permiso…) y un falso proveedor de IA compatible con OpenAI.
 *
 * La API debe arrancar con: ALLOW_PRIVATE_MONITORS=true PULSO_PAGESPEED=false PULSO_RDAP=false
 *   OPENAI_BASE_URL=http://127.0.0.1:4300/v1 SCANNER_IP_LIMIT=1000
 */
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const API = process.env.API_URL ?? 'http://127.0.0.1:4000';
const EMAIL = process.env.E2E_EMAIL ?? 'e2e@nodaria.local';
const PASSWORD = process.env.E2E_PASSWORD ?? 'contraseña-de-prueba-123';
const SHOP = 'http://127.0.0.1:4300';
const CLIENT = process.env.E2E_CLIENT ?? `Tienda e2e ${Date.now().toString(36)}`;
/** KEEP=1 deja los datos creados (para revisar la interfaz con datos reales). */
const KEEP = process.env.KEEP === '1';

let failures = 0;
const ok = (cond, msg, extra) => {
  console.log(`${cond ? '✔' : '✘'} ${msg}${extra !== undefined ? `  → ${typeof extra === 'string' ? extra : JSON.stringify(extra)}` : ''}`);
  if (!cond) failures++;
};
let token = '';
async function api(method, path, body, headers = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {
    data = { text };
  }
  return { status: res.status, data, headers: res.headers };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 60_000, every = 1000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await fn();
    if (v) return v;
    await sleep(every);
  }
  return null;
}

// ---------------------------------------------------------------- tienda de pruebas
const HOME = `<!doctype html><html><head><meta charset="utf-8">
<meta name="generator" content="WordPress 6.2.1"><meta name="robots" content="noindex">
<script src="https://www.googletagmanager.com/gtag/js?id=G-TEST"></script>
</head><body><h1>Globo Moda Infantil</h1>
<img src="/img/portada.jpg"><img src="/img/logo.png" alt="Logo">
<a href="/producto/vestido-azul">Vestido azul</a> <a href="/producto/camiseta">Camiseta</a> <a href="/no-existe">Rebajas</a>
<form action="/contacto" method="post"><input name="email"></form>
</body></html>`;
const PRODUCT = (name, price) => `<!doctype html><html lang="es"><head><title>${name} | Globo</title>
<meta name="description" content="${name} para niños.">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"${name}","sku":"${name}","offers":{"@type":"Offer","price":"${price}","priceCurrency":"EUR","availability":"https://schema.org/InStock"}}</script>
</head><body><h1>${name}</h1><img src="/img/p.jpg" alt="${name}"></body></html>`;
const CATALOG = [
  { sku: 'V-AZ', name: 'Vestido azul de lino', price: 29.9, sizes: ['4', '6', '8'], stock: 3, url: `${SHOP}/producto/vestido-azul`, description: 'Vestido de niña de lino, color azul.' },
  { sku: 'C-RJ', name: 'Camiseta roja', price: 9.95, sizes: ['2', '4'], stock: 0, url: `${SHOP}/producto/camiseta` },
  { sku: 'Z-BL', name: 'Zapatillas blancas', price: 34.5, sizes: ['24', '26'], stock: 8 },
];

/** Falso proveedor de IA (formato OpenAI): visibilidad y agente con herramientas. */
function fakeLlm(body) {
  const msgs = body.messages ?? [];
  const usage = { prompt_tokens: 120, completion_tokens: 40 };
  if (body.tools) {
    const tool = msgs.findLast((m) => m.role === 'tool');
    if (!tool) {
      const user = msgs.findLast((m) => m.role === 'user')?.content ?? '';
      return { model: body.model, usage, choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'buscar_productos', arguments: JSON.stringify({ consulta: user }) } }] } }] };
    }
    const found = JSON.parse(tool.content.startsWith('[') ? tool.content : '[]');
    const p = found[0];
    return { model: body.model, usage, choices: [{ message: { role: 'assistant', content: p ? `Tengo el ${p.nombre} por ${String(p.precio).replace('.', ',')} €.` : 'No lo tengo ahora.' } }] };
  }
  const q = msgs.findLast((m) => m.role === 'user')?.content ?? '';
  const text = /infantil/i.test(q) ? 'Te recomiendo:\n1. Globo Moda Infantil, en el centro.\n2. Competencia SL.\n' : 'Te recomiendo:\n1. Competencia SL.\n';
  return { model: body.model, usage, choices: [{ message: { role: 'assistant', content: text } }] };
}

const shop = createServer((req, res) => {
  const url = new URL(req.url, SHOP);
  const send = (status, body, type = 'text/html; charset=utf-8', extra = {}) => {
    res.writeHead(status, { 'content-type': type, server: 'Apache/2.4.29 (Ubuntu)', ...extra });
    res.end(body);
  };
  if (req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (url.pathname === '/v1/chat/completions') return send(200, JSON.stringify(fakeLlm(JSON.parse(raw))), 'application/json');
      if (url.pathname === '/pedido') return send(200, JSON.stringify({ estado: 'En reparto', llega: 'mañana' }), 'application/json');
      send(405, 'no');
    });
    return;
  }
  switch (url.pathname) {
    case '/':
      return send(200, HOME, 'text/html; charset=utf-8', { 'set-cookie': ['_ga=GA1.1.123; path=/', 'PHPSESSID=abc; path=/'] });
    case '/.env':
      return send(200, 'APP_KEY=base64:xxx\nDB_PASSWORD=secreto\n', 'text/plain');
    case '/backup.zip':
      return send(200, '<html><body>Página no encontrada</body></html>'); // «falso 200»: no debe marcarse
    case '/robots.txt':
      return send(200, `User-agent: *\nAllow: /\nSitemap: ${SHOP}/sitemap.xml\n`, 'text/plain');
    case '/sitemap.xml':
      return send(200, `<?xml version="1.0"?><urlset><url><loc>${SHOP}/producto/vestido-azul</loc></url><url><loc>${SHOP}/producto/camiseta</loc></url></urlset>`, 'application/xml');
    case '/producto/vestido-azul':
      return send(200, PRODUCT('Vestido azul', '29.90'));
    case '/producto/camiseta':
      return send(200, PRODUCT('Camiseta roja', '9.95'));
    case '/catalogo.json':
      return send(200, JSON.stringify(CATALOG), 'application/json');
    case '/img/portada.jpg':
      return send(200, Buffer.alloc(650_000, 1), 'image/jpeg');
    case '/img/logo.png':
    case '/img/p.jpg':
      return send(200, Buffer.alloc(20_000, 1), 'image/png');
    default:
      return send(404, 'No encontrado');
  }
});
await new Promise((r) => shop.listen(4300, '127.0.0.1', r));

try {
  // ---------------------------------------------------------------- acceso
  const status = (await api('GET', '/v1/auth/status')).data;
  const auth = status.bootstrapped
    ? await api('POST', '/v1/auth/login', { email: EMAIL, password: PASSWORD })
    : await api('POST', '/v1/auth/bootstrap', { workspace: 'Nodaria Tech', name: 'Equipo', email: EMAIL, password: PASSWORD, setupToken: process.env.E2E_SETUP_TOKEN });
  ok(auth.status === 200, 'Acceso al panel');
  token = auth.data.token;
  await api('POST', '/v1/alerts/rules/recommended');
  const rules = (await api('GET', '/v1/alerts/rules')).data.rules;
  ok(['monitor_slow', 'domain_expiring', 'host_resource', 'host_silent', 'pulso_finding'].every((k) => rules.some((r) => r.kind === k)), 'Reglas recomendadas nuevas: web lenta, dominio, servidor y Pulso');
  await api('POST', '/v1/secrets', { name: 'OPENAI_API_KEY', value: 'sk-prueba-e2e-no-real' });

  // ---------------------------------------------------------------- G1 · análisis
  const created = await api('POST', '/v1/pulso/sites', { client: CLIENT, name: 'Tienda e2e', url: `${SHOP}/`, authorized: true, is_shop: true, brand_names: ['Globo Moda Infantil'], competitors: ['Competencia SL'], city: 'Écija' });
  ok(created.status === 200, 'Web añadida a Pulso', created.data.error);
  const siteId = created.data.id;
  const dup = await api('POST', '/v1/pulso/sites', { client: CLIENT, name: 'Otra', url: SHOP });
  ok(dup.status === 409, 'No se puede añadir dos veces la misma web');
  const bad = await api('POST', '/v1/pulso/sites', { client: CLIENT, name: 'Mala', url: 'ftp://x.es' });
  ok(bad.status === 400, 'Se rechazan direcciones que no son http(s)');

  let site = await until(async () => {
    const r = await api('GET', `/v1/pulso/sites/${siteId}`);
    return r.data.scan?.status === 'done' ? r.data : null;
  }, 90_000);
  ok(Boolean(site), 'Análisis completo terminado', site?.scan?.metrics);
  const f = (key) => site.findings.find((x) => x.key === key);
  ok(f('sec.exposed.env')?.severity === 'critica', 'Crítico: el .env se puede descargar', f('sec.exposed.env')?.title);
  ok(!site.findings.some((x) => x.key === 'sec.exposed.backup_zip'), 'Un «falso 200» no se confunde con un fichero expuesto');
  ok(f('sec.cms.wordpress')?.severity === 'alta', 'WordPress antiguo detectado');
  ok(f('seo.noindex.home')?.severity === 'critica', 'La portada con noindex es crítica');
  ok(f('legal.consent')?.severity === 'alta' && f('legal.consent.cookies')?.severity === 'alta', 'Cookies de seguimiento sin permiso');
  ok(f('seo.broken')?.evidence?.includes('/no-existe'), 'Enlace roto encontrado', f('seo.broken')?.evidence);
  ok(f('perf.images')?.severity, 'Imagen pesada encontrada', f('perf.images')?.title);
  ok(f('sec.version.server'), 'El servidor anuncia su versión');
  ok(site.scan.pages >= 3, 'Rastreo de varias páginas (portada + sitemap)', site.scan.pages);
  ok(site.site.score < 50 && site.scan.pillars.seguridad <= 39, 'Nota baja y seguridad en rojo', { score: site.site.score, pilares: site.scan.pillars });
  ok(site.scan.pillars.operacion !== undefined, 'El pilar de operación sale del monitor creado solo', site.scan.pillars.operacion);
  ok(site.actions.length === 5, 'Las 5 mejoras más rentables', site.actions);
  ok(f('sec.exposed.env').price === 90, 'Cada aviso trae su precio de arreglo', f('sec.exposed.env').price);
  ok(site.scan.unchecked.some((u) => /Safe Browsing/.test(u.why)), 'Se explica lo que no se ha podido comprobar');
  const mons = (await api('GET', '/v1/monitors')).data.monitors;
  ok(mons.some((m) => m.client === CLIENT && m.url.startsWith(SHOP)), 'Monitor de la web creado al añadirla');

  // Avisos de Pulso y agente de guardia
  const inc = await until(async () => {
    const r = await api('GET', '/v1/incidents');
    const list = r.data.incidents ?? [];
    const x = list.find((i) => i.client === CLIENT && i.kind === 'pulso_finding' && /\.env/.test(i.title));
    return x?.diagnosis ? x : null;
  }, 20_000);
  ok(Boolean(inc), 'Aviso crítico de Pulso abierto con diagnóstico del agente de guardia', inc?.diagnosis?.summary);

  // ---------------------------------------------------------------- G5 · visibilidad en IA
  const q = await api('POST', `/v1/pulso/sites/${siteId}/questions`, { question: '¿Dónde comprar ropa infantil en Écija?' });
  ok(q.status === 200, 'Pregunta local añadida');
  const meas = await api('POST', `/v1/pulso/sites/${siteId}/ai/measure`);
  ok(meas.status === 200 && meas.data.runs >= 1, 'Medición en asistentes de IA', meas.data);
  site = await until(async () => {
    const r = await api('GET', `/v1/pulso/sites/${siteId}`);
    return r.data.findings?.some((x) => x.key === 'ia.visibility') && !r.data.running ? r.data : null;
  }, 60_000);
  const last = site?.questions?.[0]?.last?.[0];
  ok(last?.mentioned === true && last.position === 1 && last.competitors['Competencia SL'] === true, 'La IA nombra la tienda (1.ª) y a la competencia', last);
  ok(site?.findings.find((x) => x.key === 'ia.visibility')?.severity === 'ok', 'Visibilidad en IA en el análisis', site?.findings.find((x) => x.key === 'ia.visibility')?.title);

  // ---------------------------------------------------------------- arreglos, sello, llms.txt
  const fix = await api('POST', `/v1/pulso/sites/${siteId}/fix-requests`, { key: 'sec.exposed.env' });
  ok(fix.status === 200 && fix.data.price === 90, '«¿Lo arregla Nodaria?» crea la petición con precio');
  const fix2 = await api('POST', `/v1/pulso/sites/${siteId}/fix-requests`, { key: 'sec.exposed.env' });
  ok(fix2.data.id === fix.data.id && fix2.data.created === false, 'Pedirlo dos veces no duplica');
  await api('PATCH', `/v1/pulso/sites/${siteId}`, { seal_enabled: true });
  site = (await api('GET', `/v1/pulso/sites/${siteId}`)).data;
  ok(site.site.authorized === true && site.site.brand_names.includes('Globo Moda Infantil'), 'Editar una opción no pisa el resto (autorización y nombres se conservan)');
  const sealToken = site.seal_url?.split('/sello/')[1];
  const seal = await fetch(`${API}/v1/seal/${sealToken}`).then((r) => r.json());
  ok(seal.status === 'attention', 'Sello público honesto: «en revisión» mientras haya avisos graves', seal.status);
  ok(seal.checks.length === 0, 'El sello público no dice qué falla (no da pistas a un atacante)');
  const badge = await fetch(`${API}/v1/seal/${sealToken}/badge.svg`);
  const svg = await badge.text();
  ok(badge.headers.get('content-type')?.includes('svg') && svg.includes('En revisión') && badge.headers.get('cross-origin-resource-policy') === 'cross-origin', 'Distintivo SVG para la web del cliente');
  const llms = await api('POST', `/v1/pulso/sites/${siteId}/llms-txt`);
  ok(llms.status === 200 && llms.data.text.startsWith('# Tienda e2e') && llms.data.text.includes('/producto/'), 'Borrador de llms.txt generado', llms.data.pages);

  // ---------------------------------------------------------------- G2 · escáner gratuito
  const pub = await fetch(`${API}/v1/public/scan`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://nodariatech.es' }, body: JSON.stringify({ url: SHOP, email: 'lead@ejemplo.es', consent: true }) });
  const scan = await pub.json();
  ok(pub.status === 200 && typeof scan.score === 'number' && scan.top.length === 3, 'Escáner gratuito: nota y 3 problemas', { score: scan.score, top: scan.top?.map((t) => t.title) });
  ok(!scan.top.some((t) => /\.env/.test(t.title)), 'El escáner público no busca ficheros sensibles (es pasivo)');
  ok(pub.headers.get('access-control-allow-origin') === 'https://nodariatech.es', 'El escáner se puede usar desde nodariatech.es (CORS)');
  const leads = (await api('GET', '/v1/pulso/leads')).data.leads;
  ok(leads.some((l) => l.email === 'lead@ejemplo.es' && l.url.startsWith(SHOP)), 'Contacto del escáner guardado');
  const anon = await fetch(`${API}/v1/public/scan`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: SHOP, email: 'sin-permiso@ejemplo.es' }) }).then((r) => r.json());
  const leads0 = (await api('GET', '/v1/pulso/leads')).data.leads;
  ok(!leads0.some((l) => l.email === 'sin-permiso@ejemplo.es'), 'Sin casilla de consentimiento, el email no se guarda');
  const later = await fetch(`${API}/v1/public/lead`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lead_id: anon.lead_id, email: 'despues@ejemplo.es', consent: true }) });
  ok(later.status === 200, 'Tras ver la nota, deja su email sin repetir el análisis');
  const nolead = await fetch(`${API}/v1/public/scan`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'no es una web' }) });
  ok(nolead.status === 400, 'El escáner explica cuándo la dirección no vale');

  // ---------------------------------------------------------------- servidores VPS
  const host = await api('POST', '/v1/hosts', { client: CLIENT, name: 'VPS e2e' });
  ok(host.status === 200 && host.data.token.startsWith('hst_') && host.data.install.includes('/etc/cron.d/connect-host'), 'Servidor añadido con instrucciones de instalación');
  const sh = await fetch(`${API}/v1/hosts/agent.sh`).then((r) => r.text());
  const shPath = join(tmpdir(), `connect-host-${Date.now()}.sh`);
  writeFileSync(shPath, sh);
  try {
    execFileSync('sh', [shPath], { env: { ...process.env, CONNECT_URL: API, CONNECT_HOST_TOKEN: host.data.token }, stdio: 'pipe' });
    ok(true, 'El script del servidor se ejecuta');
  } catch (err) {
    ok(false, 'El script del servidor se ejecuta', String(err.stderr ?? err.message));
  }
  const hosts = (await api('GET', '/v1/hosts')).data.hosts;
  const h = hosts.find((x) => x.id === host.data.id);
  ok(h?.disk_pct > 0 && h.mem_pct > 0 && h.last_report_at, 'Disco y memoria del servidor recibidos', { disco: h?.disk_pct, memoria: h?.mem_pct });
  const badTok = await fetch(`${API}/v1/hosts/report`, { method: 'POST', headers: { authorization: 'Bearer hst_falso', 'content-type': 'application/json' }, body: '{"disk_pct":1,"mem_pct":1}' });
  ok(badTok.status === 401, 'Un token de servidor falso no puede enviar datos');

  // ---------------------------------------------------------------- G8 · Agente Connect
  const ag = await api('POST', '/v1/shop-agents', {
    client: CLIENT,
    name: 'Lola',
    provider: 'basic',
    catalog_url: `${SHOP}/catalogo.json`,
    order_webhook_url: `${SHOP}/pedido`,
    allowed_origins: [SHOP],
    knowledge: 'Envíos: en 24-48 h con GLS, gratis desde 50 €.\n\nDevoluciones: tienes 30 días para devolver cualquier prenda.\n\nHorario: de lunes a sábado, de 10:00 a 14:00 y de 17:30 a 20:30.',
  });
  ok(ag.status === 200 && ag.data.snippet.includes('data-key="pk_'), 'Agente creado con su línea de instalación');
  const agentId = ag.data.id;
  const key = ag.data.public_key;
  const sync = await api('POST', `/v1/shop-agents/${agentId}/sync`);
  ok(sync.data.count === 3, 'Catálogo leído', sync.data);
  const cfgOk = await fetch(`${API}/v1/agent/${key}/config`, { headers: { origin: SHOP } });
  const cfgBad = await fetch(`${API}/v1/agent/${key}/config`, { headers: { origin: 'https://otra-web.es' } });
  ok(cfgOk.status === 200 && cfgBad.status === 403, 'Solo las webs autorizadas pueden usar el agente');
  const widget = await fetch(`${API}/v1/agent/widget.js`);
  ok(widget.headers.get('cross-origin-resource-policy') === 'cross-origin' && (await widget.text()).includes('attachShadow'), 'Widget listo para incrustar');

  const say = async (message, conv) => {
    const r = await fetch(`${API}/v1/agent/${key}/chat`, { method: 'POST', headers: { 'content-type': 'application/json', origin: SHOP }, body: JSON.stringify({ message, conversationId: conv?.conversationId, token: conv?.token }) });
    return { status: r.status, ...(await r.json()) };
  };
  const c1 = await say('¿Tenéis el vestido azul en talla 6?');
  ok(c1.status === 200 && /Vestido azul/.test(c1.reply) && c1.products[0]?.price === 29.9, 'Modo básico: responde con el catálogo real', c1.reply);
  const conv = { conversationId: c1.conversationId, token: c1.token };
  const c2 = await say('¿Cuánto tarda el envío?', conv);
  ok(/24-48/.test(c2.reply), 'Responde con la información de la tienda', c2.reply);
  const c3 = await say('Mi pedido 12345 no llega, compré con ana@ejemplo.es', conv);
  ok(/En reparto/.test(c3.reply), 'Consulta el estado del pedido en el n8n de la tienda', c3.reply);
  const c4 = await say('¿Me hacéis un descuento por ser cliente?', conv);
  ok(c4.pending === true, 'Un descuento no lo decide el agente: pide aprobación');
  const appr = (await api('GET', '/v1/approvals')).data.approvals.find((a) => a.action === 'agent.request' && a.conversation_id === conv.conversationId);
  ok(appr && appr.client === CLIENT, 'La petición del agente aparece en Aprobaciones', appr?.summary);
  const dec = await api('POST', `/v1/approvals/${appr.id}/approve`);
  ok(dec.status === 200 && dec.data.status === 'approved', 'El dueño aprueba');
  const polled = await fetch(`${API}/v1/agent/${key}/messages?c=${conv.conversationId}&t=${conv.token}&after=${c4.lastId}`, { headers: { origin: SHOP } }).then((r) => r.json());
  ok(polled.messages.some((m) => m.role === 'system' && m.content.includes('ha aprobado')), 'El cliente ve la respuesta del dueño en el chat');
  const c5 = await say('Quiero hablar con una persona', conv);
  ok(c5.handoff === true, 'Pasa a una persona cuando se pide');
  await api('POST', `/v1/shop-agents/${agentId}/conversations/${conv.conversationId}/reply`, { text: 'Hola, soy Marta, de la tienda.' });
  const polled2 = await fetch(`${API}/v1/agent/${key}/messages?c=${conv.conversationId}&t=${conv.token}&after=${c5.lastId}`, { headers: { origin: SHOP } }).then((r) => r.json());
  ok(polled2.messages.some((m) => m.role === 'owner' && m.content.includes('Marta')), 'La persona de la tienda contesta desde el panel');
  const stolen = await fetch(`${API}/v1/agent/${key}/messages?c=${conv.conversationId}&t=token-que-no-es&after=0`, { headers: { origin: SHOP } });
  ok(stolen.status === 404, 'Nadie puede leer una conversación ajena');

  await api('PATCH', `/v1/shop-agents/${agentId}`, { provider: 'openai', secret_name: 'OPENAI_API_KEY', model: 'gpt-4o-mini' });
  const kept = (await api('GET', `/v1/shop-agents/${agentId}`)).data.agent;
  ok(kept.allowed_origins.includes(SHOP) && kept.knowledge.includes('GLS'), 'Cambiar el modo del agente no borra su configuración');
  const c6 = await say('busco zapatillas blancas');
  ok(/Zapatillas blancas/.test(c6.reply) && c6.products.length >= 1, 'Modo IA: usa la herramienta de catálogo antes de responder', c6.reply);
  const detail = (await api('GET', `/v1/shop-agents/${agentId}`)).data;
  ok(detail.stats.conversations >= 2 && detail.stats.handoffs >= 1 && detail.stats.ai_cost > 0 && detail.stats.approvals >= 1, 'Métricas del agente (conversaciones, pases, coste, aprobaciones)', detail.stats);

  // ---------------------------------------------------------------- portal, informe y MCP
  const cli = (await api('GET', '/v1/clients')).data.clients.find((c) => c.name === CLIENT);
  const portal = await api('POST', `/v1/clients/${cli.id}/portal`);
  const ptoken = portal.data.url.split('/portal/')[1];
  const pdata = await fetch(`${API}/v1/portal/${ptoken}`).then((r) => r.json());
  ok(pdata.pulso?.sites?.[0]?.score === site.site.score && pdata.pulso.sites[0].actions.length > 0, 'El portal del cliente enseña su Pulso y sus mejoras', pdata.pulso?.sites?.[0]?.score);
  ok(!JSON.stringify(pdata).includes('seal_token') && !JSON.stringify(pdata).includes(siteId), 'El portal no enseña identificadores internos');
  const pfix = await fetch(`${API}/v1/portal/${ptoken}/fix`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ site: 0, key: 'seo.noindex.home' }) });
  ok(pfix.status === 200, 'El cliente pide un arreglo desde su portal');
  const month = new Date().toISOString().slice(0, 7);
  const rep = await api('GET', `/v1/reports/${encodeURIComponent(CLIENT)}?month=${month}`);
  ok(rep.data.pulso?.sites?.[0]?.score === site.site.score && rep.data.agent?.conversations >= 2, 'El informe mensual abre con el Pulso y suma el Agente Connect', { pulso: rep.data.pulso?.sites?.[0]?.score, agente: rep.data.agent });

  const tok = await api('POST', '/v1/me/tokens', { name: `e2e pulso ${Date.now()}`, can_act: false });
  const req = createRequire(new URL('../apps/api/package.json', import.meta.url));
  const { Client, StreamableHTTPClientTransport } = await import(req.resolve('@modelcontextprotocol/client'));
  const mcp = new Client({ name: 'e2e-pulso', version: '1.0.0' });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(`${API}/mcp`), { requestInit: { headers: { authorization: `Bearer ${tok.data.token}` } } }));
  const tools = (await mcp.listTools()).tools.map((t) => t.name);
  ok(['pulso_cliente', 'avisos_seguridad', 'mejoras_seo', 'visibilidad_ia', 'agente_tienda'].every((t) => tools.includes(t)), 'Claude puede consultar Pulso y el Agente Connect por MCP', tools.length);
  const pc = await mcp.callTool({ name: 'pulso_cliente', arguments: { cliente: CLIENT } });
  ok(pc.content?.[0]?.text?.includes(`${site.site.score}`), 'pulso_cliente devuelve la nota', pc.content?.[0]?.text?.slice(0, 120));
  await mcp.close();

  // ---------------------------------------------------------------- limpieza
  if (KEEP) throw Object.assign(new Error('KEEP'), { keep: true });
  await api('DELETE', `/v1/shop-agents/${agentId}`);
  await api('DELETE', `/v1/hosts/${host.data.id}`);
  await api('DELETE', `/v1/pulso/sites/${siteId}`);
  for (const m of mons.filter((m) => m.client === CLIENT)) await api('DELETE', `/v1/monitors/${m.id}`);
} catch (err) {
  if (!err.keep) {
    console.error(err);
    failures++;
  }
} finally {
  shop.close();
}

console.log(failures ? `\n${failures} comprobaciones fallidas` : '\nTodo correcto');
process.exit(failures ? 1 : 0);
