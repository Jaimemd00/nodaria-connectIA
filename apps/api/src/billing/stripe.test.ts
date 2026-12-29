import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { formEncode, invoiceSubscription, keyMode, readSubscription, trialEnd, verifySignature } from './stripe.js';

const NOW = Date.parse('2026-12-29T12:00:00Z');
const sign = (body: string, secret: string, t = NOW / 1000) => createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');

describe('firma de los avisos de Stripe', () => {
  const body = '{"id":"evt_1"}';
  const t = NOW / 1000;
  it('acepta una firma buena, aunque haya otras entradas', () => {
    expect(verifySignature(Buffer.from(body), `t=${t},v1=${sign(body, 'otra')},v1=${sign(body, 'whsec')},v0=abc,payload=ff`, 'whsec', NOW)).toBe(true);
  });
  it('rechaza cuerpo cambiado, clave distinta, firma v0, antigua o ausente', () => {
    const good = `t=${t},v1=${sign(body, 'whsec')}`;
    expect(verifySignature(Buffer.from(`${body} `), good, 'whsec', NOW)).toBe(false);
    expect(verifySignature(Buffer.from(body), good, 'mala', NOW)).toBe(false);
    expect(verifySignature(Buffer.from(body), `t=${t},v0=${sign(body, 'whsec')}`, 'whsec', NOW)).toBe(false);
    expect(verifySignature(Buffer.from(body), good, 'whsec', NOW + 301_000)).toBe(false);
    expect(verifySignature(Buffer.from(body), undefined, 'whsec', NOW)).toBe(false);
  });
});

describe('Stripe', () => {
  it('codifica objetos y listas', () => {
    expect(decodeURIComponent(formEncode({ a: { b: 1, c: undefined }, d: [{ e: 'x' }] }))).toBe('a[b]=1&d[0][e]=x');
  });
  it('distingue pruebas y dinero real', () => {
    expect([keyMode('sk_test_1'), keyMode('rk_live_1'), keyMode('pk_live_1')]).toEqual([false, true, null]);
  });
  it('nunca cobra antes de la fecha acordada', () => {
    expect(trialEnd(null, NOW)).toBeUndefined();
    expect(trialEnd('2026-12-01', NOW)).toBeUndefined();
    expect(trialEnd('2027-03-15', NOW)).toBe(Date.parse('2027-03-15T10:00:00Z') / 1000);
    expect(trialEnd('2026-12-30', NOW)).toBe((NOW + 49 * 3600_000) / 1000);
  });
  it('lee la suscripción: método, próximo cobro y baja programada', () => {
    const base = { id: 'sub_1', customer: 'cus_1', livemode: false, status: 'active', items: { data: [{ current_period_end: 1_800_000_000, price: { unit_amount: 5500 } }] }, default_payment_method: { type: 'sepa_debit', sepa_debit: { last4: '3000' } } };
    expect(readSubscription(base)).toMatchObject({ status: 'active', amount: 5500, method: 'IBAN ···· 3000', nextChargeAt: new Date(1_800_000_000_000), endsAt: null });
    expect(readSubscription({ ...base, cancel_at_period_end: true })).toMatchObject({ nextChargeAt: null, endsAt: new Date(1_800_000_000_000) });
    expect(readSubscription({ ...base, status: 'unpaid' }).status).toBe('past_due');
  });
  it('encuentra la suscripción en facturas nuevas y antiguas', () => {
    expect(invoiceSubscription({ parent: { subscription_details: { subscription: 'sub_n' } } })).toBe('sub_n');
    expect(invoiceSubscription({ subscription: 'sub_v' })).toBe('sub_v');
    expect(invoiceSubscription({})).toBeNull();
  });
});
