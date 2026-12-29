#!/usr/bin/env node
/**
 * Prueba de punta a punta de los cobros contra la API real (4000) y un Stripe simulado en 127.0.0.1:4400.
 * La API debe arrancar con: STRIPE_BASE_URL=http://127.0.0.1:4400 ALLOW_PRIVATE_MONITORS=true
 */
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';

const API = process.env.API_URL ?? 'http://127.0.0.1:4000';
const EMAIL = process.env.E2E_EMAIL ?? 'e2e@nodaria.local';
const PASSWORD = process.env.E2E_PASSWORD ?? 'contraseña-de-prueba-123';
const WHSEC = 'whsec_prueba_e2e';
const tag = Date.now().toString(36);
let failures = 0;
const ok = (c, msg, extra) => {
  console.log(`${c ? '✔' : '✘'} ${msg}${!c && extra !== undefined ? `  → ${JSON.stringify(extra)}` : ''}`);
  if (!c) failures++;
};

// ---------- Stripe simulado ----------
const S = { sessions: {}, subs: {}, invoices: {}, charges: {}, created: 0, last: null };
const stripe = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    const send = (code, b) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(b));
    if (!/^Bearer sk_(test|live)_e2e$/.test(req.headers.authorization ?? '')) return send(401, { error: { message: 'Invalid API Key' } });
    const [, , kind, id, action] = url.pathname.split('/');
    if (kind === 'checkout') {
      const sid = action;
      if (req.method === 'GET') return send(200, S.sessions[sid]);
      if (sid) return send(200, Object.assign(S.sessions[sid], { status: 'expired' }));
      const f = Object.fromEntries(new URLSearchParams(raw));
      const n = `cs_${tag}_${++S.created}`;
      S.last = f;
      S.sessions[n] = { id: n, status: 'open', url: `https://checkout.stripe.com/${n}`, metadata: Object.fromEntries(Object.entries(f).filter(([k]) => k.startsWith('metadata[')).map(([k, v]) => [k.slice(9, -1), v])) };
      return send(200, S.sessions[n]);
    }
    if (kind === 'billing_portal') return send(200, { url: 'https://billing.stripe.com/p/x' });
    const bag = { subscriptions: S.subs, invoices: S.invoices, charges: S.charges }[kind];
    if (bag && !id) return send(200, { data: [] });
    return bag?.[id] ? send(200, bag[id]) : send(404, { error: { message: `No such ${kind}` } });
  });
});
await new Promise((r) => stripe.listen(4400, '127.0.0.1', r));

let session = '';
async function api(method, path, body, auth = session) {
  const res = await fetch(API + path, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(auth ? { authorization: `Bearer ${auth}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
let hook = '';
async function event(type, object, { secret = WHSEC, livemode = false } = {}) {
  const body = JSON.stringify({ id: `evt_${Math.random()}`, type, livemode, data: { object } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return (await fetch(API + hook, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${t},v1=${v1}` }, body })).status;
}

try {
  const st = (await api('GET', '/v1/auth/status')).data;
  const a = st.bootstrapped
    ? await api('POST', '/v1/auth/login', { email: EMAIL, password: PASSWORD })
    : await api('POST', '/v1/auth/bootstrap', { workspace: 'Nodaria Tech', name: 'Equipo', email: EMAIL, password: PASSWORD, setupToken: process.env.E2E_SETUP_TOKEN });
  session = a.data.token;
  ok(a.status === 200, 'Acceso al panel');

  const clients = [];
  for (const n of ['A', 'B']) clients.push((await api('POST', '/v1/clients', { name: `Cobros ${n} ${tag}`, contact_email: 'tienda@example.com' })).data.id);
  const starts = new Date(Date.now() + 60 * 86400_000).toISOString().slice(0, 10);
  const mk = (client_id, amount, extra = {}) => api('POST', '/v1/billing/plans', { client_id, amount, return_url: 'https://tienda.example/panel/mantenimiento', ...extra });
  const A = (await mk(clients[0], 55, { starts_on: starts })).data.id;
  const B = (await mk(clients[1], 60.5)).data.id;
  ok(A && B, 'Un plan por cliente');
  ok((await mk(clients[0], 10)).status === 409, 'No se crean dos planes para el mismo cliente');
  ok((await api('POST', '/v1/billing/plans', { client_id: clients[0], amount: 5, return_url: 'javascript:alert(1)' })).status === 400, 'La página de vuelta debe ser una web');
  const tokA = (await api('POST', `/v1/billing/plans/${A}/token`)).data.token;
  const tokB = (await api('POST', `/v1/billing/plans/${B}/token`)).data.token;

  await api('POST', '/v1/secrets', { name: 'STRIPE_SECRET_KEY', value: 'sk_test_e2e' });
  await api('POST', '/v1/secrets', { name: 'STRIPE_WEBHOOK_SECRET', value: WHSEC });
  ok((await api('POST', '/v1/billing/test')).data.live === false, 'Conexión con Stripe en modo de pruebas');
  hook = new URL((await api('GET', '/v1/billing')).data.settings.webhook_url).pathname;

  // ---------- cada tienda, lo suyo ----------
  ok((await api('GET', '/v1/mantenimiento', undefined, '')).status === 401 && (await api('GET', '/v1/mantenimiento', undefined, `mnt_${'x'.repeat(32)}`)).status === 401, 'Sin clave válida no se entra');
  ok((await api('GET', '/v1/billing', undefined, tokA)).status === 401, 'La clave de una tienda no abre el panel');
  let a1 = (await api('GET', '/v1/mantenimiento', undefined, tokA)).data;
  ok(a1.amount === 55 && a1.status === 'pending' && a1.can_activate && a1.test_mode && !JSON.stringify(a1).includes('cus_'), 'La tienda ve su plan, sin datos internos', a1);
  ok((await api('GET', '/v1/mantenimiento', undefined, tokB)).data.amount === 60.5, 'La otra tienda ve el suyo');
  ok((await api('POST', '/v1/mantenimiento/portal', undefined, tokA)).status === 409, 'Sin activar no hay portal de pago');

  // ---------- activar ----------
  const [u1, u2] = await Promise.all([api('POST', '/v1/mantenimiento/activar', undefined, tokA), api('POST', '/v1/mantenimiento/activar', undefined, tokA)]);
  ok(u1.data.url && u1.data.url === u2.data.url && S.created === 1, 'Dos clics a la vez abren una sola página de pago', [u1.data, u2.data, S.created]);
  ok(S.last['line_items[0][price_data][unit_amount]'] === '5500' && S.last['subscription_data[metadata][connect_plan_id]'] === A, 'Importe correcto (55,00 €) y ligado a su plan', S.last);
  ok(new Date(S.last['subscription_data[trial_end]'] * 1000).toISOString().slice(0, 10) === starts, 'El primer cobro espera a que acaben los meses gratis');
  await api('PATCH', `/v1/billing/plans/${A}`, { amount: 58 });
  const u3 = await api('POST', '/v1/mantenimiento/activar', undefined, tokA);
  ok(u3.data.url !== u1.data.url && S.sessions[`cs_${tag}_1`].status === 'expired', 'Si cambia el precio, la página anterior caduca');

  // ---------- avisos ----------
  const sub = (id, plan, over = {}) => (S.subs[id] = { id, customer: `cus_${id}`, livemode: false, status: 'active', metadata: { connect_plan_id: plan }, items: { data: [{ current_period_end: Math.floor(Date.now() / 1000) + 30 * 86400, price: { unit_amount: 5800 } }] }, default_payment_method: { type: 'sepa_debit', sepa_debit: { last4: '3000' } }, ...over });
  const subA = `sub_${tag}_a`;
  sub(subA, A, { status: 'trialing' });
  ok((await event('customer.subscription.created', S.subs[subA], { secret: 'whsec_falsa' })) === 400, 'Un aviso con firma falsa se rechaza');
  ok((await api('GET', '/v1/mantenimiento', undefined, tokA)).data.status === 'pending', '…y no cambia nada');
  ok((await event('checkout.session.completed', { subscription: subA })) === 200, 'Aviso de activación');
  a1 = (await api('GET', '/v1/mantenimiento', undefined, tokA)).data;
  ok(a1.status === 'trial' && a1.payment_method === 'IBAN ···· 3000' && !a1.can_activate, 'Queda en meses gratis, con su método de pago', a1);
  ok((await api('POST', '/v1/mantenimiento/activar', undefined, tokA)).status === 409, 'No se puede activar dos veces');
  ok((await api('POST', '/v1/mantenimiento/portal', undefined, tokA)).data.url?.includes('billing.stripe.com'), 'Portal para cambiar tarjeta o cuenta');
  ok((await api('PATCH', `/v1/billing/plans/${A}`, { amount: 10 })).status === 409 && (await api('DELETE', `/v1/billing/plans/${A}`)).status === 409, 'Un plan activo no se cambia ni se borra por error');

  const inv = (id, status, over = {}) => (S.invoices[id] = { id, status, livemode: false, total: 5800, currency: 'eur', created: Math.floor(Date.now() / 1000), parent: { subscription_details: { subscription: subA } }, ...over });
  await event('invoice.paid', inv(`in_${tag}_0`, 'paid', { total: 0 }));
  S.subs[subA].status = 'past_due';
  const i1 = inv(`in_${tag}_1`, 'open');
  await event('invoice.payment_failed', i1);
  a1 = (await api('GET', '/v1/mantenimiento', undefined, tokA)).data;
  ok(a1.status === 'past_due' && a1.payments.length === 1 && a1.payments[0].status === 'failed', 'Cobro fallido (y la factura a 0 € no aparece)', a1);
  S.subs[subA].status = 'active';
  i1.status = 'paid';
  await event('invoice.paid', i1);
  await event('invoice.paid', i1);
  await event('invoice.payment_failed', i1); // llega tarde y desordenado
  a1 = (await api('GET', '/v1/mantenimiento', undefined, tokA)).data;
  ok(a1.status === 'active' && a1.payments.length === 1 && a1.payments[0].status === 'paid' && a1.payments[0].amount === 58, 'Avisos repetidos o desordenados no estropean el estado', a1);
  ok((await api('GET', '/v1/mantenimiento', undefined, tokB)).data.payments.length === 0, 'Los pagos de una tienda no aparecen en la otra');

  sub(`sub_${tag}_dup`, A);
  await event('customer.subscription.created', S.subs[`sub_${tag}_dup`]);
  await event('customer.subscription.deleted', { id: `sub_${tag}_otra` }).then((c) => ok(c >= 400, 'Si no se puede leer de Stripe, se pide el reintento', c));
  S.subs[`sub_${tag}_ajena`] = { id: `sub_${tag}_ajena`, status: 'active', metadata: {}, items: { data: [] } };
  ok((await event('customer.subscription.created', { id: `sub_${tag}_ajena` })) === 200, 'Las ventas ajenas de la misma cuenta se ignoran');
  ok((await event('customer.subscription.deleted', S.subs[subA], { livemode: true })) === 200 && (await api('GET', '/v1/mantenimiento', undefined, tokA)).data.status === 'active', 'Los avisos del otro modo se ignoran');

  S.charges[`ch_${tag}`] = { id: `ch_${tag}`, customer: `cus_${subA}` };
  await event('charge.dispute.created', { id: `dp_${tag}`, charge: `ch_${tag}`, amount: 5800 });
  const row = async (id) => (await api('GET', '/v1/billing')).data.plans.find((p) => p.id === id);
  ok((await row(A)).dispute_open === true, 'Recibo devuelto señalado en el panel');
  await api('POST', `/v1/billing/plans/${A}/dispute-reviewed`);
  await event('charge.dispute.created', { id: `dp_${tag}`, charge: `ch_${tag}`, amount: 5800 });
  ok((await row(A)).dispute_open === false, 'Una vez revisado, el mismo aviso no lo reabre');

  // ---------- pago hecho pero aviso perdido ----------
  await api('POST', '/v1/mantenimiento/activar', undefined, tokB);
  const sB = Object.values(S.sessions).at(-1);
  sub(`sub_${tag}_b`, B, { items: { data: [{ current_period_end: 1_900_000_000, price: { unit_amount: 6050 } }] } });
  Object.assign(sB, { status: 'complete', subscription: `sub_${tag}_b` });
  ok((await api('POST', '/v1/mantenimiento/activar', undefined, tokB)).status === 409 && (await row(B)).status === 'active', 'Si se pierde el aviso, no se cobra dos veces');

  // ---------- de pruebas a dinero real ----------
  await api('POST', '/v1/secrets', { name: 'STRIPE_SECRET_KEY', value: 'sk_live_e2e' });
  ok((await api('GET', '/v1/billing')).data.settings.live === true, 'El panel refleja al momento el cambio de clave');
  a1 = (await api('GET', '/v1/mantenimiento', undefined, tokA)).data;
  ok(a1.status === 'pending' && a1.can_activate && !a1.test_mode && a1.payments.length === 0, 'Al pasar a real, los datos de prueba no cuentan', a1);
  const real = await api('POST', '/v1/mantenimiento/activar', undefined, tokA);
  ok(real.data.url && S.last.customer === undefined, 'Y se activa de cero, sin el cliente de pruebas', S.last);
  if (process.env.KEEP !== '1') {
    await api('DELETE', `/v1/billing/plans/${A}/token`);
    ok((await api('GET', '/v1/mantenimiento', undefined, tokA)).status === 401, 'Una clave revocada deja de valer');
  } else {
    await api('POST', '/v1/secrets', { name: 'STRIPE_SECRET_KEY', value: 'sk_test_e2e' });
  }
} catch (err) {
  console.error(err);
  failures++;
} finally {
  stripe.close();
  stripe.closeAllConnections();
}
console.log(failures ? `\n${failures} fallos` : '\nTodo correcto');
process.exit(failures ? 1 : 0);
