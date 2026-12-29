# Cobrar los mantenimientos

Cada tienda paga su mantenimiento desde su propio panel y el dinero llega a la cuenta de Stripe de Nodaria, y de ahí a su banco. Connect IA guarda el plan de cada cliente y copia el estado desde Stripe. Nunca guarda tarjetas ni IBAN.

No confundas las dos cuentas de Stripe: la de **Nodaria** (solo aquí) y la de **cada tienda**, con la que cobra a sus clientas. La clave de Nodaria nunca se pone en una tienda.

## 1. Preparar Stripe en modo de pruebas

1. Crea la cuenta de Stripe a nombre de Nodaria y quédate en el entorno de pruebas.
2. En **Métodos de pago**, activa tarjeta y **Adeudo directo SEPA**.
3. En **Billing → Portal de clientes**, guarda la configuración. Sin este paso, «Cambiar tarjeta o cuenta» no se abre. Decide ahí si la clienta puede darse de baja ella misma.
4. En Connect IA → **Secretos**, guarda la clave secreta (`sk_test_…`) como `STRIPE_SECRET_KEY`.
5. En Stripe → **Webhooks**, crea un destino con formato **Snapshot** y la dirección que enseña Connect IA → **Cobros**. Eventos:
   `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`, `invoice.voided`, `charge.dispute.created`.
6. Guarda su clave (`whsec_…`) en Secretos como `STRIPE_WEBHOOK_SECRET`.
7. En **Cobros**, pulsa **Probar conexión**.

## 2. Dar de alta una tienda

1. **Cobros → Nuevo plan:** cliente, importe **con IVA incluido** (es lo que se cobra), fecha del primer cobro tras los meses gratis y la página de su panel.
2. **Crear clave** y ponerla en el `.env` del servidor de la tienda:

```bash
CONNECT_URL=https://connect.nodariatech.es
CONNECT_MNT_TOKEN=mnt_…
```

Esa clave solo sirve para ver y pagar el mantenimiento de esa tienda, y se puede anular desde Cobros creando otra.

## 3. API para la tienda

Siempre desde el **servidor** de la tienda, con `Authorization: Bearer mnt_…`.

| Ruta | Qué hace |
| --- | --- |
| `GET /v1/mantenimiento` | Plan, importe, estado, próximo cobro, método de pago y últimos 12 pagos |
| `POST /v1/mantenimiento/activar` | Devuelve `{ url }` de la página de pago de Stripe. `409` si ya está activo |
| `POST /v1/mantenimiento/portal` | Devuelve `{ url }` para cambiar tarjeta o cuenta y ver recibos |

Estados: `pending` (sin activar), `trial` (meses gratis), `active` (al día), `past_due` (pago pendiente), `paused` y `canceled`.

### Ejemplo en Next.js (App Router)

`lib/mantenimiento.ts`

```ts
import 'server-only';

export interface Mantenimiento {
  plan: string; amount: number; currency: string; status: 'pending' | 'trial' | 'active' | 'past_due' | 'paused' | 'canceled';
  starts_on: string | null; next_charge_at: string | null; ends_at: string | null; payment_method: string | null;
  can_activate: boolean; test_mode: boolean; payments: { amount: number; currency: string; status: string; at: string }[];
}

async function connect<T>(method: 'GET' | 'POST', path = ''): Promise<T> {
  const res = await fetch(`${process.env.CONNECT_URL}/v1/mantenimiento${path}`, {
    method,
    headers: { authorization: `Bearer ${process.env.CONNECT_MNT_TOKEN}` },
    cache: 'no-store',
    signal: AbortSignal.timeout(20_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? 'No disponible ahora mismo');
  return data as T;
}

/** null si Connect IA no responde: el panel de la tienda debe seguir funcionando igual. */
export const verMantenimiento = () => connect<Mantenimiento>('GET').catch(() => null);
export const abrirPago = (accion: 'activar' | 'portal') => connect<{ url: string }>('POST', `/${accion}`);
```

`app/panel/mantenimiento/actions.ts`

```ts
'use server';
import { redirect } from 'next/navigation';
import { abrirPago } from '@/lib/mantenimiento';
import { requireAdmin } from '@/lib/auth'; // la comprobación de sesión que ya use el panel

export async function pagar(form: FormData) {
  await requireAdmin(); // imprescindible: una acción de servidor se puede llamar desde fuera
  const { url } = await abrirPago(form.get('accion') === 'portal' ? 'portal' : 'activar');
  redirect(url);
}
```

En la página, un formulario con `action={pagar}` y un botón «Activar mantenimiento» si `can_activate`, o «Cambiar tarjeta o cuenta» en otro caso. La tienda vuelve con `?mantenimiento=activado` o `?mantenimiento=cancelado`; ese texto es solo para el mensaje: el estado bueno es el de `verMantenimiento()`.

**La tienda nunca se apaga por un impago ni porque Connect IA no responda.** Un cobro fallido avisa a los administradores de Connect IA y Stripe lo reintenta.

## 4. Pasar a cobrar de verdad

1. Completa la verificación de la cuenta de Stripe y añade la cuenta bancaria de Nodaria.
2. Repite en modo real los métodos de pago, el portal de clientes y el webhook.
3. Cambia las **dos** claves en Secretos (`sk_live_…` y el `whsec_…` nuevo).
4. Las activaciones de prueba dejan de contar: cada tienda activa su mantenimiento una vez con su tarjeta o IBAN reales.

## Facturas

El recibo de Stripe no sustituye la factura de Nodaria. Emítela con tu programa de facturación.
