/**
 * Agente Connect (G8): gestión desde el panel y conversación pública desde la web de la tienda.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ShopAgentService } from '../agent/service.js';
import { WIDGET_JS } from '../agent/widget.js';
import { authenticate, requireRole } from '../auth.js';
import { withWorkspace } from '../db.js';
import type { Deps } from '../deps.js';
import { assertPublicUrl } from '../ops/monitors.js';
import { createHash, randomBytes } from 'node:crypto';

const sha256hex = (s: string) => createHash('sha256').update(s).digest('hex');

const Id = z.object({ id: z.string().uuid() });
const Conv = z.object({ id: z.string().uuid(), cid: z.string().uuid() });
const Origin = z
  .string()
  .trim()
  .regex(/^https?:\/\/[^/\s]+$/, 'Solo el origen: https://mitienda.es (sin rutas)')
  .transform((s) => s.toLowerCase());

const AgentFields = {
  client: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(60),
  greeting: z.string().trim().min(5).max(400),
  knowledge: z.string().max(8000),
  handoff_text: z.string().max(400),
  provider: z.enum(['basic', 'anthropic', 'openai']),
  model: z.string().trim().max(80).nullable().transform((v) => v || null),
  secret_name: z.string().regex(/^[A-Za-z0-9_.-]{1,80}$/).nullable().or(z.literal('').transform(() => null)),
  catalog_url: z.url().nullable().or(z.literal('').transform(() => null)),
  order_webhook_url: z.url().nullable().or(z.literal('').transform(() => null)),
  notify_url: z.url().nullable().or(z.literal('').transform(() => null)),
  allowed_origins: z.array(Origin).max(10),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  retention_days: z.coerce.number().int().min(1).max(365),
  monthly_cap_eur: z.coerce.number().min(0).max(10_000),
  enabled: z.boolean(),
};
const AgentBody = z.object({
  ...AgentFields,
  name: AgentFields.name.default('Asistente'),
  greeting: AgentFields.greeting.optional(),
  knowledge: AgentFields.knowledge.default(''),
  handoff_text: AgentFields.handoff_text.default(''),
  provider: AgentFields.provider.default('basic'),
  model: AgentFields.model.optional(),
  secret_name: AgentFields.secret_name.optional(),
  catalog_url: AgentFields.catalog_url.optional(),
  order_webhook_url: AgentFields.order_webhook_url.optional(),
  notify_url: AgentFields.notify_url.optional(),
  allowed_origins: AgentFields.allowed_origins.default([]),
  color: AgentFields.color.default('#2c47e8'),
  retention_days: AgentFields.retention_days.default(30),
  monthly_cap_eur: AgentFields.monthly_cap_eur.default(30),
  enabled: AgentFields.enabled.default(true),
});
/** Editar: solo cambia lo que se envía. */
const AgentPatch = z.object(AgentFields).partial();
const ChatBody = z.object({
  message: z.string().trim().min(1).max(600),
  conversationId: z.string().uuid().optional(),
  token: z.string().max(60).optional(),
  page: z.string().max(300).optional(),
});

export default async function shopAgentRoutes(app: FastifyInstance, deps: Deps) {
  const { db, verifier, shield, agents, config } = deps;
  const auth = authenticate(verifier);
  const ws = <T>(wsId: string, fn: Parameters<typeof withWorkspace<T>>[2]) => withWorkspace(db, wsId, fn);
  const base = config.PUBLIC_URL.replace(/\/$/, '');
  const snippet = (key: string) => `<script src="${base}/v1/agent/widget.js" data-key="${key}" async></script>`;

  async function checkUrls(b: { catalog_url?: string | null; order_webhook_url?: string | null; notify_url?: string | null }) {
    for (const u of [b.catalog_url, b.order_webhook_url, b.notify_url]) if (u) await assertPublicUrl(u, config.ALLOW_PRIVATE_MONITORS);
  }
  async function checkSecret(wsId: string, name?: string | null) {
    if (!name) return;
    const r = await ws(wsId, (tx) => tx.query('SELECT 1 FROM secrets WHERE name = $1', [name]));
    if (!r.rowCount) throw Object.assign(new Error(`No existe el secreto ${name}: guárdalo antes en Secretos`), { statusCode: 400 });
  }

  // ================= panel =================
  app.get('/v1/shop-agents', { preHandler: auth }, async (req) => {
    const { rows } = await ws(req.user.workspaceId, (tx) =>
      tx.query(
        `SELECT a.id, a.client, a.name, a.public_key, a.provider, a.enabled, a.catalog_count, a.catalog_synced_at, a.catalog_error, a.color, a.allowed_origins,
                (SELECT count(*)::int FROM shop_agent_conversations c WHERE c.agent_id = a.id AND c.started_at >= date_trunc('month', now())) AS conversations_month,
                (SELECT count(*)::int FROM shop_agent_conversations c WHERE c.agent_id = a.id AND c.status = 'handoff' AND c.last_at > now() - interval '24 hours') AS waiting,
                (SELECT coalesce(sum(ai_cost),0)::float FROM shop_agent_conversations c WHERE c.agent_id = a.id AND c.started_at >= date_trunc('month', now())) AS cost_month
           FROM shop_agents a ORDER BY a.client, a.name`,
      ),
    );
    return { agents: rows };
  });

  app.post('/v1/shop-agents', { preHandler: [auth, requireRole('admin')] }, async (req) => {
    const b = AgentBody.parse(req.body);
    await checkUrls(b);
    await checkSecret(req.user.workspaceId, b.secret_name);
    if (b.provider !== 'basic' && !b.secret_name) throw Object.assign(new Error('Para usar IA indica el secreto con la clave del proveedor'), { statusCode: 400 });
    const key = ShopAgentService.newKey();
    const greeting = b.greeting ?? `¡Hola! Soy ${b.name}, el asistente virtual de ${b.client}. Puedo ayudarte con tallas, stock, envíos o tu pedido. ¿Qué buscas?`;
    const { rows } = await ws(req.user.workspaceId, (tx) =>
      tx.query<{ id: string }>(
        `INSERT INTO shop_agents (workspace_id, client, name, public_key, allowed_origins, greeting, knowledge, handoff_text, provider, model, secret_name, catalog_url, order_webhook_url, color, retention_days, monthly_cap_eur, enabled, notify_url)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`,
        [req.user.workspaceId, b.client, b.name, key, b.allowed_origins, greeting, b.knowledge, b.handoff_text, b.provider, b.model ?? null, b.secret_name ?? null, b.catalog_url ?? null, b.order_webhook_url ?? null, b.color, b.retention_days, b.monthly_cap_eur, b.enabled, b.notify_url ?? null],
      ),
    );
    await shield.audit(req.user.workspaceId, req.user.id, 'shop_agent.created', `shop_agent:${rows[0].id}`, { client: b.client, provider: b.provider });
    if (b.catalog_url) void agents.syncCatalog(req.user.workspaceId, rows[0].id).catch(() => {});
    return { id: rows[0].id, public_key: key, snippet: snippet(key) };
  });

  app.patch('/v1/shop-agents/:id', { preHandler: [auth, requireRole('admin')] }, async (req) => {
    const { id } = Id.parse(req.params);
    const b = AgentPatch.parse(req.body);
    await checkUrls(b);
    await checkSecret(req.user.workspaceId, b.secret_name);
    const sets: string[] = [];
    const vals: unknown[] = [id];
    for (const [k, v] of Object.entries(b)) {
      if (v === undefined) continue;
      vals.push(v);
      sets.push(`${k} = $${vals.length}`);
    }
    if (sets.length) await ws(req.user.workspaceId, (tx) => tx.query(`UPDATE shop_agents SET ${sets.join(', ')} WHERE id = $1`, vals));
    await shield.audit(req.user.workspaceId, req.user.id, 'shop_agent.updated', `shop_agent:${id}`, { fields: Object.keys(b) });
    return { ok: true };
  });

  app.delete('/v1/shop-agents/:id', { preHandler: [auth, requireRole('admin')] }, async (req) => {
    const { id } = Id.parse(req.params);
    await ws(req.user.workspaceId, (tx) => tx.query('DELETE FROM shop_agents WHERE id = $1', [id]));
    await shield.audit(req.user.workspaceId, req.user.id, 'shop_agent.deleted', `shop_agent:${id}`);
    return { ok: true };
  });

  app.post('/v1/shop-agents/:id/sync', { preHandler: [auth, requireRole('editor')], config: { rateLimit: { max: 6, timeWindow: '10 minutes' } } }, async (req) => {
    const { id } = Id.parse(req.params);
    return agents.syncCatalog(req.user.workspaceId, id);
  });

  app.get('/v1/shop-agents/:id', { preHandler: auth }, async (req, reply) => {
    const { id } = Id.parse(req.params);
    const a = await agents.byId(req.user.workspaceId, id);
    if (!a) return reply.code(404).send({ error: 'No existe ese agente' });
    const data = await ws(req.user.workspaceId, async (tx) => {
      const meta = await tx.query('SELECT catalog_synced_at, catalog_count, catalog_error, created_at FROM shop_agents WHERE id = $1', [id]);
      const stats = await tx.query(
        `SELECT count(*)::int AS conversations,
                count(*) FILTER (WHERE status <> 'handoff')::int AS solved_alone,
                count(*) FILTER (WHERE status = 'handoff')::int AS handoffs,
                coalesce(sum(messages),0)::int AS messages,
                coalesce(sum(products_shown),0)::int AS products_shown,
                coalesce(sum(ai_cost),0)::float AS ai_cost,
                (SELECT count(*)::int FROM approvals ap WHERE ap.conversation_id IN (SELECT id FROM shop_agent_conversations WHERE agent_id = $1) AND ap.created_at >= date_trunc('month', now())) AS approvals
           FROM shop_agent_conversations WHERE agent_id = $1 AND started_at >= date_trunc('month', now())`,
        [id],
      );
      const convs = await tx.query(
        `SELECT c.id, c.status, c.messages, c.page, c.started_at, c.last_at, c.ai_cost::float,
                (SELECT content FROM shop_agent_messages m WHERE m.conversation_id = c.id AND m.role = 'visitor' ORDER BY id LIMIT 1) AS first_question
           FROM shop_agent_conversations c WHERE c.agent_id = $1 ORDER BY (c.status = 'handoff') DESC, c.last_at DESC LIMIT 60`,
        [id],
      );
      const products = await tx.query('SELECT sku, name, price::float, sizes, available FROM shop_agent_products WHERE agent_id = $1 ORDER BY name LIMIT 12', [id]);
      return { meta: meta.rows[0], stats: stats.rows[0], conversations: convs.rows, products: products.rows };
    });
    const { workspace_id: _w, inbox_token_hash: _h, ...agent } = a;
    return { agent: { ...agent, ...data.meta }, stats: data.stats, conversations: data.conversations, products: data.products, snippet: snippet(a.public_key) };
  });

  app.get('/v1/shop-agents/:id/conversations/:cid', { preHandler: auth }, async (req) => {
    const { id, cid } = Conv.parse(req.params);
    const { rows } = await ws(req.user.workspaceId, (tx) =>
      tx.query('SELECT m.id, m.role, m.content, m.at FROM shop_agent_messages m JOIN shop_agent_conversations c ON c.id = m.conversation_id WHERE c.id = $1 AND c.agent_id = $2 ORDER BY m.id', [cid, id]),
    );
    return { messages: rows };
  });

  app.post('/v1/shop-agents/:id/conversations/:cid/reply', { preHandler: [auth, requireRole('operator')] }, async (req, reply) => {
    const { id, cid } = Conv.parse(req.params);
    const { text } = z.object({ text: z.string().trim().min(1).max(1000) }).parse(req.body);
    const ok = await ws(req.user.workspaceId, (tx) => tx.query('SELECT 1 FROM shop_agent_conversations WHERE id = $1 AND agent_id = $2', [cid, id]));
    if (!ok.rowCount) return reply.code(404).send({ error: 'No existe esa conversación' });
    const msgId = await agents.addMessage(req.user.workspaceId, cid, 'owner', text);
    return { id: msgId };
  });

  app.post('/v1/shop-agents/:id/conversations/:cid/resolve', { preHandler: [auth, requireRole('operator')] }, async (req) => {
    const { id, cid } = Conv.parse(req.params);
    await ws(req.user.workspaceId, (tx) => tx.query("UPDATE shop_agent_conversations SET status = 'resolved' WHERE id = $1 AND agent_id = $2", [cid, id]));
    return { ok: true };
  });

  /** Probar el agente desde el panel, sin instalarlo en ninguna web. */
  app.post('/v1/shop-agents/:id/preview', { preHandler: [auth, requireRole('operator')], config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { id } = Id.parse(req.params);
    const a = await agents.byId(req.user.workspaceId, id);
    if (!a) return reply.code(404).send({ error: 'No existe ese agente' });
    const b = ChatBody.parse(req.body);
    return agents.chat(a, { ...b, page: 'vista previa (panel)', visitor: `panel:${req.user.id}` });
  });

  // ================= bandeja de la tienda (clave propia por agente) =================
  app.post('/v1/shop-agents/:id/inbox-token', { preHandler: [auth, requireRole('admin')] }, async (req, reply) => {
    const { id } = Id.parse(req.params);
    const a = await agents.byId(req.user.workspaceId, id);
    if (!a) return reply.code(404).send({ error: 'No existe ese agente' });
    const token = `inb_${randomBytes(24).toString('base64url')}`;
    await ws(req.user.workspaceId, (tx) => tx.query('UPDATE shop_agents SET inbox_token_hash = $2, inbox_token_hint = $3 WHERE id = $1', [id, sha256hex(token), token.slice(-4)]));
    await shield.audit(req.user.workspaceId, req.user.id, 'shop_agent.inbox_token', `shop_agent:${id}`);
    return { token };
  });
  app.delete('/v1/shop-agents/:id/inbox-token', { preHandler: [auth, requireRole('admin')] }, async (req) => {
    const { id } = Id.parse(req.params);
    await ws(req.user.workspaceId, (tx) => tx.query('UPDATE shop_agents SET inbox_token_hash = NULL, inbox_token_hint = NULL WHERE id = $1', [id]));
    await shield.audit(req.user.workspaceId, req.user.id, 'shop_agent.inbox_token_revoked', `shop_agent:${id}`);
    return { ok: true };
  });

  /** La web de la tienda entra con «Authorization: Bearer inb_…»: solo ve y contesta las conversaciones de su agente. */
  const inboxAgent = async (authz: string | undefined) => {
    const token = /^Bearer\s+(inb_[\w-]{20,60})$/.exec(authz ?? '')?.[1];
    if (!token) return null;
    const { rows } = await db.query<{ id: string; workspace_id: string; name: string; client: string }>('SELECT id, workspace_id, name, client FROM shop_agents WHERE inbox_token_hash = $1', [sha256hex(token)]);
    return rows[0] ?? null;
  };
  const inbox = { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  const noAuth = (reply: { code: (n: number) => { send: (b: unknown) => unknown } }) => reply.code(401).send({ error: 'Clave de bandeja no válida' });

  app.get('/v1/inbox', inbox, async (req, reply) => {
    const a = await inboxAgent(req.headers.authorization);
    if (!a) return noAuth(reply);
    const q = z.object({ status: z.enum(['all', 'open', 'handoff', 'resolved']).default('all') }).parse(req.query);
    const { rows } = await ws(a.workspace_id, (tx) =>
      tx.query(
        `SELECT * FROM (
           SELECT c.id, c.status, c.messages, c.page, c.started_at, c.last_at,
                  (SELECT content FROM shop_agent_messages m WHERE m.conversation_id = c.id AND m.role = 'visitor' ORDER BY id LIMIT 1) AS first_question,
                  (SELECT content FROM shop_agent_messages m WHERE m.conversation_id = c.id AND m.role = 'visitor' ORDER BY id DESC LIMIT 1) AS last_visitor,
                  (SELECT row_to_json(x) FROM (SELECT role, content, at FROM shop_agent_messages m WHERE m.conversation_id = c.id ORDER BY id DESC LIMIT 1) x) AS last_message,
                  -- espera respuesta: pasada a persona y la clienta ha escrito después de la última respuesta de la tienda
                  (c.status = 'handoff' AND coalesce((SELECT max(id) FROM shop_agent_messages m WHERE m.conversation_id = c.id AND m.role = 'visitor'), 0)
                                          > coalesce((SELECT max(id) FROM shop_agent_messages m WHERE m.conversation_id = c.id AND m.role = 'owner'), 0)) AS needs_reply
             FROM shop_agent_conversations c
            WHERE c.agent_id = $1 AND ($2 = 'all' OR c.status = $2)) t
          ORDER BY needs_reply DESC, last_at DESC LIMIT 100`,
        [a.id, q.status],
      ),
    );
    const waiting = rows.filter((r: { needs_reply: boolean }) => r.needs_reply).length;
    reply.header('cache-control', 'no-store');
    return { agent: { name: a.name, client: a.client }, waiting, conversations: rows };
  });

  app.get('/v1/inbox/:cid', inbox, async (req, reply) => {
    const a = await inboxAgent(req.headers.authorization);
    if (!a) return noAuth(reply);
    const { cid } = z.object({ cid: z.string().uuid() }).parse(req.params);
    const { rows } = await ws(a.workspace_id, (tx) =>
      tx.query('SELECT m.id, m.role, m.content, m.at, c.status FROM shop_agent_messages m JOIN shop_agent_conversations c ON c.id = m.conversation_id WHERE c.id = $1 AND c.agent_id = $2 ORDER BY m.id', [cid, a.id]),
    );
    if (!rows.length) return reply.code(404).send({ error: 'No existe esa conversación' });
    reply.header('cache-control', 'no-store');
    return { status: rows[0].status, messages: rows.map(({ status: _s, ...m }: { status: string }) => m) };
  });

  app.post('/v1/inbox/:cid/reply', inbox, async (req, reply) => {
    const a = await inboxAgent(req.headers.authorization);
    if (!a) return noAuth(reply);
    const { cid } = z.object({ cid: z.string().uuid() }).parse(req.params);
    const { text } = z.object({ text: z.string().trim().min(1).max(1000) }).parse(req.body);
    const ok = await ws(a.workspace_id, (tx) => tx.query('SELECT 1 FROM shop_agent_conversations WHERE id = $1 AND agent_id = $2', [cid, a.id]));
    if (!ok.rowCount) return reply.code(404).send({ error: 'No existe esa conversación' });
    const msgId = await agents.addMessage(a.workspace_id, cid, 'owner', text);
    return { id: msgId };
  });

  app.post('/v1/inbox/:cid/resolve', inbox, async (req, reply) => {
    const a = await inboxAgent(req.headers.authorization);
    if (!a) return noAuth(reply);
    const { cid } = z.object({ cid: z.string().uuid() }).parse(req.params);
    await ws(a.workspace_id, (tx) => tx.query("UPDATE shop_agent_conversations SET status = 'resolved' WHERE id = $1 AND agent_id = $2", [cid, a.id]));
    return { ok: true };
  });

  // ================= público (desde la web de la tienda) =================
  app.get('/v1/agent/widget.js', async (_req, reply) => {
    reply.header('content-type', 'application/javascript; charset=utf-8').header('cache-control', 'public, max-age=600').header('cross-origin-resource-policy', 'cross-origin');
    return WIDGET_JS;
  });

  const publicAgent = async (key: string, origin: string | undefined) => {
    const a = await agents.byKey(key);
    if (!a || !a.enabled) return { error: 404 as const, a: null };
    if (!agents.originAllowed(a, origin, false)) return { error: 403 as const, a: null };
    return { error: null, a };
  };

  app.get('/v1/agent/:key/config', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { key } = z.object({ key: z.string().min(10).max(40) }).parse(req.params);
    const r = await publicAgent(key, req.headers.origin);
    if (r.error) return reply.code(r.error).send({ error: r.error === 403 ? 'Esta web no está autorizada para usar el asistente' : 'Asistente no disponible' });
    reply.header('cache-control', 'no-store');
    return { name: r.a!.name, client: r.a!.client, greeting: r.a!.greeting, color: r.a!.color, ai: r.a!.provider !== 'basic' };
  });

  app.post('/v1/agent/:key/chat', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { key } = z.object({ key: z.string().min(10).max(40) }).parse(req.params);
    const r = await publicAgent(key, req.headers.origin);
    if (r.error) return reply.code(r.error).send({ error: r.error === 403 ? 'Esta web no está autorizada para usar el asistente' : 'Asistente no disponible' });
    const b = ChatBody.parse(req.body);
    reply.header('cache-control', 'no-store');
    const out = await agents.chat(r.a!, { ...b, visitor: req.ip });
    return { ...out, products: out.products.map((p) => ({ name: p.name, price: p.price, url: p.url, image: p.image, available: p.available })) };
  });

  app.get('/v1/agent/:key/messages', { config: { rateLimit: { max: 40, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { key } = z.object({ key: z.string().min(10).max(40) }).parse(req.params);
    const q = z.object({ c: z.string().uuid(), t: z.string().min(10).max(60), after: z.coerce.number().int().min(0).default(0) }).parse(req.query);
    const r = await publicAgent(key, req.headers.origin);
    if (r.error) return reply.code(r.error).send({ error: 'Asistente no disponible' });
    const messages = await agents.messagesSince(r.a!, q.c, q.t, q.after);
    if (!messages) return reply.code(404).send({ error: 'Conversación no encontrada' });
    reply.header('cache-control', 'no-store');
    return { messages };
  });
}
