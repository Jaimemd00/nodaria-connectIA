/**
 * Agente Connect (G8): el asistente de IA dentro de la tienda del cliente.
 *
 * - Responde con el catálogo real (tallas, precio, disponibilidad) y la información de la tienda.
 * - Sin clave de IA funciona en «modo básico»: busca en el catálogo y en la información, sin inventar.
 * - Lo delicado (descuentos, devoluciones, reservas) nunca lo decide él: pide permiso al dueño, que
 *   aprueba o deniega desde el móvil, y el agente se lo comunica al cliente.
 * - Siempre se presenta como asistente virtual (IA) y puede pasar la conversación a una persona.
 * - Las conversaciones se borran solas pasado el plazo de conservación de cada agente.
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { fold } from '@nodaria/connect-shared';
import type { FastifyBaseLogger } from 'fastify';
import { chatWithTools, costOf, DEFAULT_MODELS, type LlmTurn, type ToolCall, type ToolDef } from '../ai/llm.js';
import type { Config } from '../config.js';
import { withWorkspace, type Db } from '../db.js';
import { now, type EventBus } from '../events.js';
import type { ActionService } from '../ops/actions.js';
import { assertPublicUrl } from '../ops/monitors.js';
import type { PushService } from '../ops/push.js';
import { useSecret } from '../ops/secret-use.js';
import { endpoints } from '../pulso/engine.js';
import { safeFetch } from '../pulso/collect.js';
import { parse } from 'node-html-parser';
import type { ShieldClient } from '../shield.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export interface AgentRow {
  id: string;
  workspace_id: string;
  client: string;
  name: string;
  public_key: string;
  allowed_origins: string[];
  greeting: string;
  knowledge: string;
  handoff_text: string;
  provider: 'basic' | 'anthropic' | 'openai';
  model: string | null;
  secret_name: string | null;
  catalog_url: string | null;
  order_webhook_url: string | null;
  notify_url: string | null;
  inbox_token_hash: string | null;
  inbox_token_hint: string | null;
  color: string;
  enabled: boolean;
  retention_days: number;
  monthly_cap_eur: number;
}
const AGENT_COLS =
  'id, workspace_id, client, name, public_key, allowed_origins, greeting, knowledge, handoff_text, provider, model, secret_name, catalog_url, order_webhook_url, notify_url, inbox_token_hash, inbox_token_hint, color, enabled, retention_days, monthly_cap_eur::float';

export interface Product {
  sku: string;
  name: string;
  price: number | null;
  currency: string;
  url: string | null;
  image: string | null;
  sizes: string[];
  available: boolean;
  stock: number | null;
  description: string | null;
}

const strip = (html: string | null | undefined) => (html ? parse(html).textContent.replace(/\s+/g, ' ').trim() : '');
const num = (v: unknown) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(',', '.')) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** Convierte un catálogo en JSON (formato propio, WooCommerce Store API o similar) en productos. */
export function normalizeCatalog(data: unknown): Product[] {
  const list = Array.isArray(data) ? data : Array.isArray((data as { products?: unknown[] })?.products) ? (data as { products: unknown[] }).products : [];
  const out: Product[] = [];
  for (const raw of list.slice(0, 2000)) {
    if (!raw || typeof raw !== 'object') continue;
    const p = raw as Record<string, unknown>;
    const name = String(p.name ?? p.title ?? '').trim();
    if (!name) continue;
    // WooCommerce Store API: precios en unidades menores (céntimos).
    const prices = p.prices as { price?: string; currency_code?: string; currency_minor_unit?: number } | undefined;
    const price = prices?.price !== undefined ? Number(prices.price) / 10 ** (prices.currency_minor_unit ?? 2) : num(p.price ?? p.precio);
    const attrs = (p.attributes as { name?: string; terms?: { name: string }[] }[] | undefined) ?? [];
    const sizeAttr = attrs.find((a) => /talla|size|tamaño/i.test(a.name ?? ''));
    const sizes = Array.isArray(p.sizes) ? (p.sizes as unknown[]).map(String) : Array.isArray(p.tallas) ? (p.tallas as unknown[]).map(String) : (sizeAttr?.terms ?? []).map((t) => t.name);
    const images = p.images as { src?: string }[] | undefined;
    const stock = num(p.stock ?? p.stock_quantity ?? (p.add_to_cart as { maximum?: number } | undefined)?.maximum);
    const available = typeof p.is_in_stock === 'boolean' ? p.is_in_stock : typeof p.available === 'boolean' ? p.available : stock === null ? true : stock > 0;
    out.push({
      sku: String(p.sku || p.id || name).slice(0, 80),
      name: name.slice(0, 200),
      price,
      currency: prices?.currency_code ?? String(p.currency ?? 'EUR'),
      url: typeof (p.url ?? p.permalink ?? p.link) === 'string' ? String(p.url ?? p.permalink ?? p.link) : null,
      image: typeof p.image === 'string' ? p.image : images?.[0]?.src ?? null,
      sizes: sizes.map((s) => s.trim()).filter(Boolean).slice(0, 40),
      available,
      stock,
      description: strip(String(p.short_description ?? p.description ?? '')).slice(0, 400) || null,
    });
  }
  return out;
}

/** Busca en el catálogo: cada palabra suma; primero lo disponible. */
export function searchProducts(products: (Product & { search: string })[], query: string, size?: string | null, limit = 5) {
  const stop = new Set(['de', 'la', 'el', 'los', 'las', 'un', 'una', 'para', 'con', 'en', 'y', 'o', 'que', 'tienes', 'teneis', 'tenéis', 'hay', 'busco', 'quiero', 'talla', 'me', 'mi', 'por', 'favor']);
  const words = fold(query).split(/[^a-z0-9ñ]+/).filter((w) => w.length > 2 && !stop.has(w));
  const stem = (w: string) => w.replace(/(es|s)$/, '');
  const scored = products
    .map((p) => {
      let score = 0;
      for (const w of words) if (p.search.includes(stem(w))) score += fold(p.name).includes(stem(w)) ? 3 : 1;
      if (size && p.sizes.some((s) => fold(s) === fold(size))) score += 2;
      return { p, score };
    })
    .filter((x) => x.score > 0 && (!size || !x.p.sizes.length || x.p.sizes.some((s) => fold(s) === fold(size))))
    .sort((a, b) => Number(b.p.available) - Number(a.p.available) || b.score - a.score);
  return scored.slice(0, limit).map((x) => x.p);
}

/** Párrafos de la información de la tienda que tratan de lo que se pregunta. */
export function knowledgeFor(knowledge: string, question: string): string[] {
  const words = fold(question).split(/[^a-z0-9ñ]+/).filter((w) => w.length > 3);
  const topics: Record<string, RegExp> = {
    envio: /envi|entreg|llega|gls|correos|seur|mensajer/,
    devolucion: /devol|cambi|reembols|desist/,
    horario: /horari|abr|cierr|hora/,
    direccion: /direcci|donde|ubica|calle|tienda fisica|local/,
    pago: /pag|tarjeta|bizum|paypal|transfer/,
  };
  const asked = Object.entries(topics).filter(([, re]) => re.test(fold(question))).map(([, re]) => re);
  return knowledge
    .split(/\n\s*\n|\n(?=[-•*]|\w+:)/)
    .map((p) => p.trim())
    .filter(Boolean)
    .filter((p) => {
      const f = fold(p);
      return asked.some((re) => re.test(f)) || words.filter((w) => f.includes(w)).length >= 2;
    })
    .slice(0, 3);
}

const HANDOFF = /(hablar con (una )?persona|humano|alguien de la tienda|dependient|que me llam|atencion al cliente|no me ayudas)/;
const APPROVAL = /(descuento|rebaja especial|devolver el dinero|reembolso|devoluci|reserv|apart(a|ad)me|guard(a|ad)me)/;
const ORDER = /(mi pedido|estado del pedido|donde esta mi|cuando llega|seguimiento|numero de pedido)/;

const TOOLS: ToolDef[] = [
  { name: 'buscar_productos', description: 'Busca en el catálogo real de la tienda. Úsalo SIEMPRE antes de hablar de productos, precios, tallas o stock.', parameters: { type: 'object', properties: { consulta: { type: 'string' }, talla: { type: 'string' } }, required: ['consulta'] } },
  { name: 'info_tienda', description: 'Información de la tienda: horario, dirección, envíos, devoluciones, pagos.', parameters: { type: 'object', properties: { tema: { type: 'string' } }, required: ['tema'] } },
  { name: 'estado_pedido', description: 'Consulta el estado de un pedido. Pide antes el número de pedido y el email de la compra.', parameters: { type: 'object', properties: { numero: { type: 'string' }, email: { type: 'string' } }, required: ['numero', 'email'] } },
  { name: 'pedir_aprobacion', description: 'Pide permiso al dueño para algo que el agente no puede decidir: descuentos, devoluciones, reservas, excepciones. El dueño responde desde el móvil.', parameters: { type: 'object', properties: { tipo: { type: 'string', enum: ['descuento', 'devolucion', 'reserva', 'otro'] }, detalle: { type: 'string' } }, required: ['tipo', 'detalle'] } },
  { name: 'pasar_a_persona', description: 'Pasa la conversación a una persona de la tienda cuando el cliente lo pide o no sabes ayudar.', parameters: { type: 'object', properties: { motivo: { type: 'string' }, contacto: { type: 'string', description: 'Teléfono o email del cliente, si lo ha dado' } }, required: ['motivo'] } },
];

export class ShopAgentService {
  private lastPurge = 0;

  constructor(
    private db: Db,
    private shield: ShieldClient,
    private bus: EventBus,
    private actions: ActionService,
    private push: PushService,
    private config: Config,
    private log: FastifyBaseLogger,
  ) {
    actions.onAgentDecision = async (ws, conversationId, decision, summary) => {
      await this.addMessage(ws, conversationId, 'system', decision === 'approved' ? `✅ La tienda ha aprobado: ${summary}.` : `La tienda no ha podido aprobar: ${summary}. Si quieres, te pongo en contacto con una persona.`);
    };
  }

  async byKey(publicKey: string): Promise<AgentRow | null> {
    const { rows } = await this.db.query<AgentRow>(`SELECT ${AGENT_COLS} FROM shop_agents WHERE public_key = $1`, [publicKey]);
    return rows[0] ?? null;
  }
  async byId(ws: string, id: string): Promise<AgentRow | null> {
    const { rows } = await withWorkspace(this.db, ws, (tx) => tx.query<AgentRow>(`SELECT ${AGENT_COLS} FROM shop_agents WHERE id = $1`, [id]));
    return rows[0] ?? null;
  }

  static newKey() {
    return `pk_${randomBytes(15).toString('base64url')}`;
  }

  /** ¿Puede esta web usar el agente? Las direcciones permitidas las fija Nodaria. */
  originAllowed(a: AgentRow, origin: string | undefined, preview: boolean) {
    if (preview) return true;
    if (!origin) return false;
    return a.allowed_origins.some((o) => o.replace(/\/$/, '') === origin.replace(/\/$/, ''));
  }

  // ---------- catálogo ----------
  async syncCatalog(ws: string, agentId: string): Promise<{ count: number }> {
    const a = await this.byId(ws, agentId);
    if (!a) throw Object.assign(new Error('No existe ese agente'), { statusCode: 404 });
    if (!a.catalog_url) throw Object.assign(new Error('Indica antes la dirección del catálogo'), { statusCode: 409 });
    let products: Product[] = [];
    try {
      const u = new URL(a.catalog_url);
      const fetchJson = async (url: string) => {
        const r = await safeFetch(url, { allowPrivate: this.config.ALLOW_PRIVATE_MONITORS, maxBytes: 8_000_000, timeoutMs: 20_000 });
        if (r.status >= 400) throw new Error(`El catálogo respondió ${r.status}`);
        return { json: r.contentType.includes('json') ? JSON.parse(r.body.toString('utf8')) : null, html: r.body.toString('utf8'), type: r.contentType };
      };
      if (/\/wp-json\/wc\/store/.test(u.pathname)) {
        for (let page = 1; page <= 10; page++) {
          const sep = a.catalog_url.includes('?') ? '&' : '?';
          const { json } = await fetchJson(`${a.catalog_url}${sep}per_page=100&page=${page}`);
          const batch = normalizeCatalog(json);
          products.push(...batch);
          if (batch.length < 100) break;
        }
      } else {
        const { json, html } = await fetchJson(a.catalog_url);
        if (json) products = normalizeCatalog(json);
        else if (/<(urlset|sitemapindex)/i.test(html)) products = await this.fromSitemap(html);
        else throw new Error('El catálogo no es JSON ni un sitemap');
      }
    } catch (err) {
      await withWorkspace(this.db, ws, (tx) => tx.query('UPDATE shop_agents SET catalog_error = $2 WHERE id = $1', [agentId, (err as Error).message.slice(0, 200)]));
      throw Object.assign(new Error(`No se pudo leer el catálogo: ${(err as Error).message}`), { statusCode: 502 });
    }
    await withWorkspace(this.db, ws, async (tx) => {
      await tx.query('DELETE FROM shop_agent_products WHERE agent_id = $1', [agentId]);
      for (const p of products) {
        await tx.query(
          `INSERT INTO shop_agent_products (agent_id, workspace_id, sku, name, price, currency, url, image, sizes, available, stock, description, search)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (agent_id, sku) DO NOTHING`,
          [agentId, ws, p.sku, p.name, p.price, p.currency, p.url, p.image, p.sizes, p.available, p.stock, p.description, fold(`${p.name} ${p.description ?? ''} ${p.sizes.join(' ')}`)],
        );
      }
      await tx.query('UPDATE shop_agents SET catalog_synced_at = now(), catalog_count = $2, catalog_error = NULL WHERE id = $1', [agentId, products.length]);
    });
    return { count: products.length };
  }

  /** Si la tienda no tiene API, se leen los productos de sus páginas (datos estructurados). */
  private async fromSitemap(xml: string): Promise<Product[]> {
    const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]).filter((x) => /\/(producto|product|p)\//i.test(x)).slice(0, 80);
    const out: Product[] = [];
    for (const url of locs) {
      try {
        const r = await safeFetch(url, { allowPrivate: this.config.ALLOW_PRIVATE_MONITORS, maxBytes: 1_500_000, timeoutMs: 10_000 });
        const root = parse(r.body.toString('utf8'));
        for (const s of root.querySelectorAll('script[type="application/ld+json" i]')) {
          const items = ([] as unknown[]).concat(JSON.parse(s.textContent)).flatMap((x) => ((x as { '@graph'?: unknown[] })['@graph'] ?? [x]) as Record<string, unknown>[]);
          for (const it of items) {
            if (it['@type'] !== 'Product') continue;
            const offer = ([] as Record<string, unknown>[]).concat((it.offers as Record<string, unknown>) ?? [])[0] ?? {};
            out.push({
              sku: String(it.sku ?? url).slice(0, 80),
              name: String(it.name ?? '').slice(0, 200),
              price: num(offer.price),
              currency: String(offer.priceCurrency ?? 'EUR'),
              url,
              image: typeof it.image === 'string' ? it.image : null,
              sizes: [],
              available: !/OutOfStock|SoldOut/i.test(String(offer.availability ?? '')),
              stock: null,
              description: strip(String(it.description ?? '')).slice(0, 400) || null,
            });
          }
        }
      } catch {
        /* página que no se puede leer: se salta */
      }
    }
    return out.filter((p) => p.name);
  }

  /**
   * Aviso a la web de la tienda (bandeja propia): POST JSON firmado con HMAC-SHA256, cuya clave es la huella
   * (sha256 en hex) de la clave de bandeja. Solo si la tienda tiene bandeja y dirección de aviso.
   */
  async notifyShop(a: AgentRow, payload: { event: 'persona' | 'mensaje'; conversationId: string; motivo?: string; contacto?: string; texto?: string }) {
    if (!a.notify_url || !a.inbox_token_hash) return;
    try {
      await assertPublicUrl(a.notify_url, this.config.ALLOW_PRIVATE_MONITORS);
      const body = JSON.stringify({ ...payload, agent: a.name, client: a.client, at: now() });
      await fetch(a.notify_url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-connect-signature': createHmac('sha256', a.inbox_token_hash).update(body).digest('hex') },
        body,
        signal: AbortSignal.timeout(6_000),
      });
    } catch (err) {
      this.log.warn({ err, agent: a.id }, 'agente: no se pudo avisar a la web de la tienda');
    }
  }

  // ---------- conversación ----------
  async addMessage(ws: string, conversationId: string, role: 'visitor' | 'agent' | 'system' | 'owner', content: string) {
    const { rows } = await withWorkspace(this.db, ws, async (tx) => {
      await tx.query("UPDATE shop_agent_conversations SET messages = messages + 1, last_at = now(), status = CASE WHEN $2 = 'owner' THEN 'handoff' ELSE status END WHERE id = $1", [conversationId, role]);
      return tx.query<{ id: number; agent_id: string }>(
        'INSERT INTO shop_agent_messages (workspace_id, conversation_id, role, content) VALUES ($1, $2, $3, $4) RETURNING id, (SELECT agent_id FROM shop_agent_conversations WHERE id = $2::uuid) AS agent_id',
        [ws, conversationId, role, content.slice(0, 4000)],
      );
    });
    this.bus.publish(ws, { type: 'agent.message', agentId: rows[0].agent_id, conversationId, role, handoff: false, at: now() });
    return rows[0].id;
  }

  /** Mensajes nuevos de una conversación (para el navegador del cliente). */
  async messagesSince(a: AgentRow, conversationId: string, token: string, after: number) {
    return withWorkspace(this.db, a.workspace_id, async (tx) => {
      const c = await tx.query('SELECT 1 FROM shop_agent_conversations WHERE id = $1 AND agent_id = $2 AND token_hash = $3', [conversationId, a.id, sha(token)]);
      if (!c.rowCount) return null;
      const { rows } = await tx.query("SELECT id, role, content, at FROM shop_agent_messages WHERE conversation_id = $1 AND id > $2 AND role <> 'visitor' ORDER BY id", [conversationId, after]);
      return rows;
    });
  }

  async chat(
    a: AgentRow,
    input: { message: string; conversationId?: string; token?: string; page?: string; visitor: string },
  ): Promise<{ conversationId: string; token: string | null; reply: string; products: Product[]; lastId: number; handoff: boolean; pending: boolean }> {
    const ws = a.workspace_id;
    let conversationId = input.conversationId ?? null;
    let token: string | null = null;
    if (conversationId) {
      const ok = await withWorkspace(this.db, ws, (tx) =>
        tx.query("SELECT 1 FROM shop_agent_conversations WHERE id = $1 AND agent_id = $2 AND token_hash = $3 AND last_at > now() - interval '24 hours'", [conversationId, a.id, sha(input.token ?? '')]),
      );
      if (!ok.rowCount) conversationId = null;
    }
    if (!conversationId) {
      token = randomBytes(18).toString('base64url');
      const { rows } = await withWorkspace(this.db, ws, (tx) =>
        tx.query<{ id: string }>('INSERT INTO shop_agent_conversations (workspace_id, agent_id, token_hash, visitor_hash, page) VALUES ($1,$2,$3,$4,$5) RETURNING id', [
          ws,
          a.id,
          sha(token!),
          sha(`visitor|${input.visitor}`),
          input.page?.slice(0, 300) ?? null,
        ]),
      );
      conversationId = rows[0].id;
      await this.addMessage(ws, conversationId, 'agent', a.greeting);
    }
    await this.addMessage(ws, conversationId, 'visitor', input.message);
    // Si la conversación ya la lleva una persona, el asistente no se mete: avisa de que se lo pasa a la tienda.
    if (input.conversationId === conversationId) {
      const st = await withWorkspace(this.db, ws, (tx) => tx.query<{ status: string }>('SELECT status FROM shop_agent_conversations WHERE id = $1', [conversationId]));
      if (st.rows[0]?.status === 'handoff') {
        this.notifyShop(a, { event: 'mensaje', conversationId: conversationId!, texto: input.message.slice(0, 300) }).catch(() => {});
        const reply = 'Se lo paso a la tienda: te responden aquí mismo en cuanto puedan. 🙂';
        const lastId = await this.addMessage(ws, conversationId, 'agent', reply);
        return { conversationId: conversationId!, token, reply, products: [], lastId, handoff: true, pending: false };
      }
    }

    const history = await withWorkspace(this.db, ws, (tx) =>
      tx.query<{ role: string; content: string }>('SELECT role, content FROM (SELECT id, role, content FROM shop_agent_messages WHERE conversation_id = $1 ORDER BY id DESC LIMIT 16) t ORDER BY id', [conversationId]),
    );
    const ctx = { a, ws, conversationId, shown: [] as Product[], handoff: false, pending: false };

    let reply: string;
    let usage: LlmTurn | null = null;
    const useAi = a.provider !== 'basic' && a.secret_name && (await this.underCap(a));
    if (useAi) {
      try {
        const r = await this.aiReply(ctx, history.rows);
        reply = r.text;
        usage = r.usage;
      } catch (err) {
        this.log.warn({ err, agent: a.id }, 'agente: IA no disponible, modo básico');
        reply = await this.basicReply(ctx, input.message);
      }
    } else reply = await this.basicReply(ctx, input.message);

    const lastId = await this.addMessage(ws, conversationId, 'agent', reply);
    const prices = (await withWorkspace(this.db, ws, (tx) => tx.query<{ ai_prices: null }>('SELECT ai_prices FROM workspaces WHERE id = $1', [ws]))).rows[0]?.ai_prices ?? null;
    await withWorkspace(this.db, ws, (tx) =>
      tx.query(
        `UPDATE shop_agent_conversations SET products_shown = products_shown + $2, tokens_in = tokens_in + $3, tokens_out = tokens_out + $4, ai_cost = ai_cost + $5,
                status = CASE WHEN $6 THEN 'handoff' ELSE status END WHERE id = $1`,
        [conversationId, ctx.shown.length, usage?.tokensIn ?? 0, usage?.tokensOut ?? 0, usage ? costOf(usage, prices) : 0, ctx.handoff],
      ),
    );
    this.purge().catch(() => {});
    return { conversationId, token, reply, products: ctx.shown.slice(0, 4), lastId, handoff: ctx.handoff, pending: ctx.pending };
  }

  private async underCap(a: AgentRow) {
    const { rows } = await withWorkspace(this.db, a.workspace_id, (tx) =>
      tx.query<{ spent: number }>("SELECT coalesce(sum(ai_cost),0)::float AS spent FROM shop_agent_conversations WHERE agent_id = $1 AND started_at >= date_trunc('month', now())", [a.id]),
    );
    return rows[0].spent < a.monthly_cap_eur;
  }

  private async products(ws: string, agentId: string) {
    const { rows } = await withWorkspace(this.db, ws, (tx) =>
      tx.query<Product & { search: string }>('SELECT sku, name, price::float, currency, url, image, sizes, available, stock, description, search FROM shop_agent_products WHERE agent_id = $1', [agentId]),
    );
    return rows;
  }

  // ---------- herramientas (las usan el modo IA y el modo básico) ----------
  private async tool(ctx: { a: AgentRow; ws: string; conversationId: string; shown: Product[]; handoff: boolean; pending: boolean }, call: Pick<ToolCall, 'name' | 'args'>): Promise<string> {
    const { a, ws } = ctx;
    const s = (k: string) => String(call.args[k] ?? '').slice(0, 300);
    if (call.name === 'buscar_productos') {
      const found = searchProducts(await this.products(ws, a.id), s('consulta'), s('talla') || null);
      ctx.shown.push(...found);
      if (!found.length) return 'No hay productos en el catálogo que encajen con esa búsqueda.';
      return JSON.stringify(found.map((p) => ({ nombre: p.name, precio: p.price, moneda: p.currency, tallas: p.sizes, disponible: p.available, stock: p.stock, enlace: p.url })));
    }
    if (call.name === 'info_tienda') {
      const parts = knowledgeFor(a.knowledge, s('tema'));
      return parts.length ? parts.join('\n\n') : a.knowledge.slice(0, 1500) || 'La tienda no ha indicado esa información.';
    }
    if (call.name === 'estado_pedido') {
      if (!a.order_webhook_url) return 'La consulta de pedidos no está disponible: ofrece pasar con una persona.';
      try {
        await assertPublicUrl(a.order_webhook_url, this.config.ALLOW_PRIVATE_MONITORS);
        const r = await fetch(a.order_webhook_url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ numero: s('numero'), email: s('email') }), signal: AbortSignal.timeout(10_000) });
        const t = (await r.text()).slice(0, 800);
        return r.ok ? t : 'No se ha podido consultar el pedido ahora.';
      } catch {
        return 'No se ha podido consultar el pedido ahora.';
      }
    }
    if (call.name === 'pedir_aprobacion') {
      const summary = `${s('tipo') || 'Petición'} para un cliente del chat: ${s('detalle')}`.slice(0, 200);
      await this.actions.requestForAgent(ws, { conversationId: ctx.conversationId, client: a.client, summary, reason: null, label: `Agente Connect (${a.name})` });
      ctx.pending = true;
      return 'Petición enviada al dueño de la tienda. Dile al cliente que se lo has consultado y que la respuesta aparecerá en este chat.';
    }
    if (call.name === 'pasar_a_persona') {
      ctx.handoff = true;
      const admins = await this.db.query<{ user_id: string }>("SELECT user_id FROM memberships WHERE workspace_id = $1 AND role IN ('owner','admin','editor','operator')", [ws]);
      const base = this.config.PUBLIC_URL.replace(/\/$/, '');
      await this.push
        .send(ws, { title: `${a.client}: un cliente quiere hablar con una persona`, body: `${s('motivo')}${s('contacto') ? ` · ${s('contacto')}` : ''}`, url: `${base}/#/agente/${a.id}/${ctx.conversationId}`, tag: `handoff-${ctx.conversationId}` }, admins.rows.map((r) => r.user_id))
        .catch(() => {});
      await this.notifyShop(a, { event: 'persona', conversationId: ctx.conversationId, motivo: s('motivo'), contacto: s('contacto') || undefined });
      return a.handoff_text || 'Avisada la tienda. Dile al cliente que una persona le responderá en este chat o por el contacto que ha dado.';
    }
    return 'Herramienta desconocida';
  }

  /** Modo básico: sin IA, con reglas sencillas y el catálogo real. Nunca inventa. */
  async basicReply(ctx: Parameters<ShopAgentService['tool']>[0], message: string): Promise<string> {
    const m = fold(message);
    if (HANDOFF.test(m)) {
      const r = await this.tool(ctx, { name: 'pasar_a_persona', args: { motivo: message.slice(0, 200) } });
      return ctx.a.handoff_text || `De acuerdo, aviso ahora a la tienda para que una persona te atienda aquí mismo. ${r.startsWith('Avisada') ? '' : r}`.trim();
    }
    if (APPROVAL.test(m)) {
      await this.tool(ctx, { name: 'pedir_aprobacion', args: { tipo: /descuento|rebaja/.test(m) ? 'descuento' : /devol|reembols/.test(m) ? 'devolucion' : 'reserva', detalle: message.slice(0, 200) } });
      return 'Eso lo tiene que aprobar la tienda. Se lo acabo de consultar: la respuesta aparecerá en este chat en cuanto la den.';
    }
    if (ORDER.test(m)) {
      const order = message.match(/\b([A-Za-z]{1,4}-?\d{1,10}|\d{3,12})\b/)?.[1];
      const email = message.match(/[\w.+-]+@[\w-]+\.[\w.]+/)?.[0];
      if (!ctx.a.order_webhook_url) return 'Para consultar un pedido te pongo con la tienda. Escribe «hablar con una persona» y te atienden aquí.';
      if (!order || !email) return 'Te lo miro. Escríbeme el número de pedido y el email con el que compraste.';
      return this.tool(ctx, { name: 'estado_pedido', args: { numero: order, email } });
    }
    const info = knowledgeFor(ctx.a.knowledge, message);
    if (info.length && !/(tienes|teneis|hay|busco|quiero|precio|cuanto|talla)/.test(m)) return info.join('\n\n');
    const size = message.match(/\btalla\s+([a-z0-9]{1,4})\b/i)?.[1] ?? null;
    const found = searchProducts(await this.products(ctx.ws, ctx.a.id), message, size);
    ctx.shown.push(...found);
    if (found.length) {
      const lines = found.slice(0, 3).map((p) => `• ${p.name}${p.price !== null ? ` — ${p.price.toFixed(2).replace('.', ',')} €` : ''}${p.sizes.length ? ` (tallas ${p.sizes.join(', ')})` : ''}${p.available ? '' : ' · ahora agotado'}`);
      return `Esto es lo que tengo${size ? ` en talla ${size}` : ''}:\n${lines.join('\n')}`;
    }
    if (info.length) return info.join('\n\n');
    return 'No lo encuentro en el catálogo. ¿Me lo describes de otra forma (prenda, color, talla)? Si prefieres, escribe «hablar con una persona».';
  }

  private async aiReply(ctx: Parameters<ShopAgentService['tool']>[0], history: { role: string; content: string }[]) {
    const { a, ws } = ctx;
    const key = await useSecret(this.db, this.shield, ws, a.secret_name!, 'agent.chat', { agent: a.id });
    const system = [
      `Eres el asistente virtual de ${a.client}, una tienda. Eres una IA y, si te preguntan, lo dices.`,
      'Responde en español, breve (2–4 frases), cercano y claro. Tutea salvo que el cliente use usted.',
      'Precios, tallas y stock SOLO de buscar_productos: nunca los inventes. Si no aparece, dilo.',
      'Horario, envíos, devoluciones y pagos SOLO de info_tienda.',
      'No puedes prometer descuentos, devoluciones, reservas ni excepciones: usa pedir_aprobacion y explica que la tienda responderá aquí.',
      'Si el cliente quiere una persona o no sabes ayudar, usa pasar_a_persona.',
      'No pidas datos personales salvo número de pedido y email para estado_pedido.',
    ].join('\n');
    const msgs: Parameters<typeof chatWithTools>[5] = [];
    for (const h of history) {
      if (h.role === 'visitor') msgs.push({ role: 'user', content: h.content });
      else if (h.role === 'agent' || h.role === 'owner' || h.role === 'system') {
        const last = msgs[msgs.length - 1];
        const text = h.role === 'agent' ? h.content : `[${h.role === 'owner' ? 'La tienda' : 'Aviso'}] ${h.content}`;
        if (last && last.role === 'assistant') last.content += `\n${text}`;
        else msgs.push({ role: 'assistant', content: text });
      }
    }
    while (msgs.length && msgs[0].role !== 'user') msgs.shift();
    const provider = a.provider as 'anthropic' | 'openai';
    const model = a.model || DEFAULT_MODELS[provider].replace('-search-preview', '');
    const ep = endpoints(this.config);
    let total: LlmTurn = { text: '', toolCalls: [], tokensIn: 0, tokensOut: 0, model };
    for (let round = 0; round < 4; round++) {
      const t = await chatWithTools(provider, key, ep, model, system, msgs, a.order_webhook_url ? TOOLS : TOOLS.filter((x) => x.name !== 'estado_pedido'));
      total = { ...t, tokensIn: total.tokensIn + t.tokensIn, tokensOut: total.tokensOut + t.tokensOut };
      if (!t.toolCalls.length) return { text: t.text.trim() || 'Perdona, ¿me lo repites?', usage: total };
      const results = [];
      for (const c of t.toolCalls.slice(0, 4)) results.push({ id: c.id, content: await this.tool(ctx, c) });
      msgs.push({ role: 'tool_round', calls: t.toolCalls.slice(0, 4), results, text: t.text });
    }
    return { text: 'Perdona, me he liado. ¿Quieres que te pase con una persona de la tienda?', usage: total };
  }

  /** Borra las conversaciones más antiguas que el plazo de conservación de cada agente. */
  async purge(force = false) {
    if (!force && Date.now() - this.lastPurge < 3_600_000) return;
    this.lastPurge = Date.now();
    await this.db.query(
      `DELETE FROM shop_agent_conversations c USING shop_agents a WHERE a.id = c.agent_id AND c.last_at < now() - a.retention_days * interval '1 day'`,
    );
  }
}
