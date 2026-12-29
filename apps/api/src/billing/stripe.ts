/** Lo justo de la API de Stripe para cobrar cuotas mensuales, sin dependencias. */
import { createHmac, timingSafeEqual } from 'node:crypto';

/** Versión fijada: así un cambio en la cuenta de Stripe no altera lo que recibimos. */
const API_VERSION = '2025-03-31.basil';

export type StripeObject = Record<string, any>;

export class StripeError extends Error {
  /** 4xx de Stripe → 422 (el mensaje ayuda a corregirlo). Sin conexión o 5xx → 503. */
  statusCode: number;
  constructor(public stripeStatus: number, message: string) {
    super(message);
    this.statusCode = stripeStatus >= 400 && stripeStatus < 500 ? 422 : 503;
  }
}

/** Convierte { a: { b: 1 }, c: [{ d: 2 }] } en a[b]=1&c[0][d]=2, que es lo que espera Stripe. */
export function formEncode(obj: Record<string, unknown>): string {
  const out = new URLSearchParams();
  const walk = (key: string, v: unknown) => {
    if (v === undefined || v === null) return;
    if (Array.isArray(v)) v.forEach((x, i) => walk(`${key}[${i}]`, x));
    else if (typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(`${key}[${k}]`, x);
    else out.append(key, String(v));
  };
  for (const [k, v] of Object.entries(obj)) walk(k, v);
  return out.toString();
}

/** true = dinero real, false = pruebas, null = no es una clave secreta de Stripe. */
export function keyMode(key: string): boolean | null {
  const m = /^(?:sk|rk)_(test|live)_/.exec(key.trim());
  return m ? m[1] === 'live' : null;
}

export class StripeApi {
  constructor(private key: string, private baseUrl = 'https://api.stripe.com') {}

  async call(method: 'GET' | 'POST', path: string, params: Record<string, unknown> = {}, idempotencyKey?: string): Promise<StripeObject> {
    const form = formEncode(params);
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/v1${path}${method === 'GET' && form ? `?${form}` : ''}`, {
        method,
        headers: {
          authorization: `Bearer ${this.key.trim()}`,
          'stripe-version': API_VERSION,
          ...(method === 'POST' ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
          ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
        },
        body: method === 'POST' ? form : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new StripeError(0, `Stripe no responde: ${(err as Error).message}`);
    }
    const data = (await res.json().catch(() => ({}))) as StripeObject;
    if (!res.ok) throw new StripeError(res.status, `Stripe: ${data.error?.message ?? res.status}`);
    return data;
  }
}

/**
 * Comprueba la firma «Stripe-Signature» sobre el cuerpo exacto recibido. Solo valen las entradas v1,
 * puede haber varias (cambio de clave) y se rechazan las de hace más de 5 minutos.
 */
export function verifySignature(raw: Buffer, header: string | undefined, secret: string, nowMs = Date.now(), toleranceS = 300): boolean {
  if (!header) return false;
  let t = '';
  const sigs: string[] = [];
  for (const part of header.split(',')) {
    const i = part.indexOf('=');
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === 't') t = v;
    else if (k === 'v1') sigs.push(v);
  }
  if (!/^\d+$/.test(t) || Math.abs(nowMs / 1000 - Number(t)) > toleranceS) return false;
  const expected = createHmac('sha256', secret.trim()).update(`${t}.`).update(raw).digest();
  return sigs.some((s) => {
    const got = Buffer.from(s, 'hex');
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}

// ---------- lectura de los objetos de Stripe ----------
export type PlanStatus = 'pending' | 'trial' | 'active' | 'past_due' | 'paused' | 'canceled';

export function planStatus(s: string): PlanStatus {
  switch (s) {
    case 'trialing':
      return 'trial';
    case 'active':
    case 'paused':
      return s;
    case 'past_due':
    case 'unpaid':
      return 'past_due';
    case 'canceled':
      return 'canceled';
    default:
      return 'pending'; // incomplete, incomplete_expired: el primer pago no llegó a completarse
  }
}
/** Suscripción en marcha: no se debe crear otra. */
export const isLive = (s: PlanStatus) => s === 'trial' || s === 'active' || s === 'past_due' || s === 'paused';

const date = (s: unknown) => (typeof s === 'number' ? new Date(s * 1000) : null);

export function readSubscription(sub: StripeObject) {
  const item = sub.items?.data?.[0];
  const status = planStatus(String(sub.status));
  const ends = date(sub.cancel_at) ?? (sub.cancel_at_period_end ? date(item?.current_period_end ?? sub.current_period_end) : null);
  const pm = sub.default_payment_method;
  return {
    id: String(sub.id),
    customer: typeof sub.customer === 'string' ? sub.customer : (sub.customer?.id as string),
    livemode: sub.livemode === true,
    status,
    amount: (item?.price?.unit_amount as number | undefined) ?? null,
    nextChargeAt: (status === 'trial' || status === 'active') && !ends ? date(item?.current_period_end ?? sub.current_period_end) : null,
    endsAt: status === 'canceled' ? date(sub.ended_at) : ends,
    method: pm && typeof pm === 'object' ? methodLabel(pm) : null,
  };
}

export function methodLabel(pm: StripeObject): string | null {
  if (pm.type === 'sepa_debit') return `IBAN ···· ${pm.sepa_debit?.last4 ?? ''}`.trim();
  if (pm.type === 'card') {
    const b = String(pm.card?.brand ?? 'Tarjeta');
    return `${b.charAt(0).toUpperCase()}${b.slice(1)} ···· ${pm.card?.last4 ?? ''}`.trim();
  }
  return pm.type ? String(pm.type) : null;
}

/** La suscripción de una factura: cambió de sitio en las versiones nuevas de la API. */
export function invoiceSubscription(inv: StripeObject): string | null {
  const s = inv.parent?.subscription_details?.subscription ?? inv.subscription;
  return typeof s === 'string' ? s : (s?.id ?? null);
}

/**
 * Fin del periodo gratis para Stripe (segundos). Stripe exige al menos 48 h de margen: si el primer cobro
 * cae antes, se retrasa un poco en lugar de cobrar antes de lo acordado.
 */
export function trialEnd(startsOn: string | null, nowMs = Date.now()): number | undefined {
  if (!startsOn) return undefined;
  const start = Date.parse(`${startsOn}T10:00:00Z`);
  if (!(start > nowMs)) return undefined;
  return Math.floor(Math.max(start, nowMs + 49 * 3600_000) / 1000);
}
