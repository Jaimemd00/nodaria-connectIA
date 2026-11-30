/**
 * Servidor MCP de demostración ("Nodaria Demo Tools").
 *
 * Expone herramientas de lectura, escritura y destructivas para probar el catálogo,
 * las políticas de Shield y la vista en vivo. Si DEMO_MCP_TOKEN está definido, exige
 * `Authorization: Bearer <token>`: así se prueba la inyección de secretos de la pasarela.
 *
 *   PORT=4200 DEMO_MCP_TOKEN=demo-token-123 pnpm --filter @nodaria/demo-mcp start
 *   Endpoint: POST http://127.0.0.1:4200/mcp
 */
import { createServer } from 'node:http';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import * as z from 'zod/v4';

const PORT = Number(process.env.PORT ?? 4200);
const HOST = process.env.HOST ?? '127.0.0.1';
const TOKEN = process.env.DEMO_MCP_TOKEN ?? '';

const tickets = new Map<string, { titulo: string; prioridad: string; creado: string }>();
const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });

const handler = createMcpHandler(() => {
  const server = new McpServer({ name: 'nodaria-demo-tools', version: '0.1.0' });

  server.registerTool(
    'contar_palabras',
    {
      description: 'Cuenta las palabras y caracteres de un texto.',
      inputSchema: z.object({ texto: z.string() }),
      annotations: { readOnlyHint: true },
    },
    async ({ texto }) => {
      const palabras = texto.trim() ? texto.trim().split(/\s+/).length : 0;
      return text(JSON.stringify({ palabras, caracteres: texto.length }));
    },
  );

  server.registerTool(
    'sumar',
    {
      description: 'Suma dos números.',
      inputSchema: z.object({ a: z.number(), b: z.number() }),
      annotations: { readOnlyHint: true },
    },
    async ({ a, b }) => text(String(a + b)),
  );

  server.registerTool(
    'hora_actual',
    {
      description: 'Devuelve la fecha y hora actuales en una zona horaria (por defecto Europe/Madrid).',
      inputSchema: z.object({ zona: z.string().default('Europe/Madrid') }),
      annotations: { readOnlyHint: true },
    },
    async ({ zona }) => text(new Date().toLocaleString('es-ES', { timeZone: zona })),
  );

  server.registerTool(
    'clasificar_prioridad',
    {
      description: 'Clasifica un mensaje de cliente como prioridad alta, media o baja según palabras clave.',
      inputSchema: z.object({ mensaje: z.string() }),
      annotations: { readOnlyHint: true },
    },
    async ({ mensaje }) => {
      const m = mensaje.toLowerCase();
      const prioridad = /urgente|caído|caida|no funciona|error|bloquead/.test(m)
        ? 'alta'
        : /cuando puedas|duda|pregunta/.test(m)
          ? 'baja'
          : 'media';
      return text(prioridad);
    },
  );

  server.registerTool(
    'crear_ticket',
    {
      description: 'Crea un ticket de soporte (escritura: por defecto pide aprobación en Connect IA).',
      inputSchema: z.object({ titulo: z.string().min(1), prioridad: z.enum(['alta', 'media', 'baja']).default('media') }),
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ titulo, prioridad }) => {
      const id = `TCK-${String(tickets.size + 1).padStart(4, '0')}`;
      tickets.set(id, { titulo, prioridad, creado: new Date().toISOString() });
      return text(JSON.stringify({ id, titulo, prioridad }));
    },
  );

  server.registerTool(
    'borrar_tickets',
    {
      description: 'Borra todos los tickets (destructiva: siempre requiere aprobación).',
      inputSchema: z.object({ confirmar: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async ({ confirmar }) => {
      if (!confirmar) return text('No se ha borrado nada.');
      const n = tickets.size;
      tickets.clear();
      return text(`Borrados ${n} tickets.`);
    },
  );

  return server;
});

const nodeHandler = toNodeHandler(handler);

createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
    return;
  }
  if (TOKEN && req.headers.authorization !== `Bearer ${TOKEN}`) {
    res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"unauthorized"}');
    return;
  }
  void nodeHandler(req, res);
}).listen(PORT, HOST, () => {
  console.log(`[demo-mcp] escuchando en http://${HOST}:${PORT}/mcp${TOKEN ? ' (con token)' : ''}`);
});
