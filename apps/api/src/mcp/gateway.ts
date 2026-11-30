/**
 * Pasarela MCP: el ÚNICO sitio que habla con servidores MCP.
 *
 * Cada llamada sigue el mismo camino:
 *   1. pedir a Shield un permiso para (servidor, herramienta, argumentos exactos)
 *   2. si la política dice "preguntar" o "denegar", parar aquí
 *   3. canjear el permiso en Shield, que devuelve los secretos descifrados SOLO para esta llamada
 *   4. llamar al servidor con esos secretos en cabeceras; nunca pasan al modelo ni a los logs
 */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Db } from '../db.js';
import { withWorkspace } from '../db.js';
import type { Decision, ShieldClient } from '../shield.js';

export interface ServerRow {
  id: string;
  workspace_id: string;
  name: string;
  url: string;
  auth_secret: string | null;
}

export interface ToolInfo {
  name: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; title?: string };
}

export type Risk = 'read' | 'write' | 'destructive' | 'unknown';

export function riskFromAnnotations(a: ToolInfo['annotations']): Risk {
  if (!a) return 'unknown';
  if (a.destructiveHint) return 'destructive';
  if (a.readOnlyHint) return 'read';
  if (a.readOnlyHint === false) return 'write';
  return 'unknown';
}

export interface CallContext {
  actor: string;
  runId?: string | null;
  stepId?: string | null;
  workflowId?: string | null;
  approvedBy?: string | null;
}

export type GatewayResult<T> =
  | { status: 'ok'; value: T; ms: number }
  | { status: 'blocked'; decision: Exclude<Decision, 'allow'>; reason: string };

const DISCOVER = '__discover__';

export class McpGateway {
  constructor(private db: Db, private shield: ShieldClient, private timeoutMs = 30_000) {}

  /** Pide permiso, canjea secretos y abre un cliente MCP para una sola operación. */
  private async authorized<T>(
    server: ServerRow,
    tool: string,
    args: Record<string, unknown>,
    risk: Risk,
    ctx: CallContext,
    fn: (client: Client) => Promise<T>,
  ): Promise<GatewayResult<T>> {
    const secretNames = server.auth_secret ? [server.auth_secret] : [];
    const decision = await this.shield.requestPermit({
      workspace_id: server.workspace_id,
      actor: ctx.actor,
      server_id: server.id,
      tool,
      args,
      risk,
      run_id: ctx.runId,
      step_id: ctx.stepId,
      workflow_id: ctx.workflowId,
      secret_names: secretNames,
      approved_by: ctx.approvedBy,
    });
    if (decision.decision !== 'allow' || !decision.permit) {
      return { status: 'blocked', decision: decision.decision === 'deny' ? 'deny' : 'ask', reason: decision.reason };
    }

    const ciphertexts = secretNames.length
      ? await withWorkspace(this.db, server.workspace_id, async (tx) => {
          const { rows } = await tx.query<{ name: string; ciphertext: string }>(
            'UPDATE secrets SET last_used_at = now() WHERE name = ANY($1) RETURNING name, ciphertext',
            [secretNames],
          );
          return rows;
        })
      : [];
    if (ciphertexts.length !== secretNames.length) {
      return { status: 'blocked', decision: 'deny', reason: `Falta el secreto ${server.auth_secret}` };
    }

    const redeemed = await this.shield.redeemPermit(decision.permit, server.id, tool, args, ciphertexts);
    const headers: Record<string, string> = {};
    if (server.auth_secret) headers.authorization = `Bearer ${redeemed.secrets[server.auth_secret]}`;

    const client = new Client({ name: 'nodaria-connect-gateway', version: '0.1.0' });
    const transport = new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers } });
    const started = performance.now();
    try {
      await withTimeout(client.connect(transport), this.timeoutMs, 'conectar');
      const value = await withTimeout(fn(client), this.timeoutMs, tool);
      return { status: 'ok', value, ms: Math.round(performance.now() - started) };
    } finally {
      await client.close().catch(() => {});
    }
  }

  discover(server: ServerRow, ctx: CallContext) {
    return this.authorized(server, DISCOVER, {}, 'read', ctx, async (c) => {
      const tools: ToolInfo[] = [];
      let cursor: string | undefined;
      do {
        const page = await c.listTools(cursor ? { cursor } : undefined);
        tools.push(...(page.tools as ToolInfo[]));
        cursor = page.nextCursor;
      } while (cursor);
      return tools;
    });
  }

  callTool(server: ServerRow, tool: string, args: Record<string, unknown>, risk: Risk, ctx: CallContext) {
    return this.authorized(server, tool, args, risk, ctx, (c) => c.callTool({ name: tool, arguments: args }));
  }

  /** Comprobación de salud barata y sin secretos: ¿responde el endpoint? (un 401 también cuenta como vivo). */
  async ping(url: string): Promise<{ online: boolean; ms: number }> {
    const started = performance.now();
    try {
      await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: '{}',
        signal: AbortSignal.timeout(5000),
      });
      return { online: true, ms: Math.round(performance.now() - started) };
    } catch {
      return { online: false, ms: Math.round(performance.now() - started) };
    }
  }
}

/** Extrae texto legible del resultado de una herramienta MCP. */
export function resultToText(result: unknown): { text: string; json?: unknown; isError: boolean } {
  const r = result as { content?: { type: string; text?: string }[]; structuredContent?: unknown; isError?: boolean };
  const text = (r.content ?? [])
    .filter((c) => c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join('\n');
  let json: unknown = r.structuredContent;
  if (json === undefined) {
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
  }
  return { text, json, isError: Boolean(r.isError) };
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`Tiempo agotado (${ms} ms) en ${what}`)), ms);
    p.then((v) => (clearTimeout(t), resolve(v)), (e) => (clearTimeout(t), reject(e)));
  });
}
