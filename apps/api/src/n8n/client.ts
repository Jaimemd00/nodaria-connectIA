/** Cliente mínimo de la API pública de n8n (/api/v1). Solo lo que Connect IA necesita. */
import type { N8nExecution, N8nWorkflow } from '@nodaria/connect-shared';

export class N8nError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export class N8nClient {
  constructor(private baseUrl: string, private apiKey: string, private timeoutMs = 15_000) {}

  private async req<T>(method: string, path: string, query: Record<string, string | number | boolean | undefined> = {}): Promise<T> {
    const url = new URL(`${this.baseUrl}/api/v1${path}`);
    for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: { 'X-N8N-API-KEY': this.apiKey, accept: 'application/json' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new N8nError(0, `n8n no responde: ${(err as Error).message}`);
    }
    if (res.status === 401) throw new N8nError(401, 'n8n rechaza la clave de API');
    if (res.status === 403) throw new N8nError(403, 'La clave de API no tiene permiso para esta acción en n8n');
    const data = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) throw new N8nError(res.status, data.message ?? `n8n respondió ${res.status}`);
    return data as T;
  }

  async listWorkflows(): Promise<N8nWorkflow[]> {
    const out: N8nWorkflow[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.req<{ data: N8nWorkflow[]; nextCursor?: string | null }>('GET', '/workflows', { limit: 250, cursor });
      out.push(...page.data);
      cursor = page.nextCursor ?? undefined;
    } while (cursor && out.length < 5000);
    return out;
  }

  listExecutions(opts: { limit?: number; workflowId?: string; status?: string } = {}) {
    return this.req<{ data: N8nExecution[]; nextCursor?: string | null }>('GET', '/executions', {
      limit: opts.limit ?? 50,
      workflowId: opts.workflowId,
      status: opts.status,
      includeData: false,
    });
  }

  getExecution(id: string) {
    return this.req<N8nExecution>('GET', `/executions/${encodeURIComponent(id)}`, { includeData: true });
  }

  activate = (id: string) => this.req<N8nWorkflow>('POST', `/workflows/${encodeURIComponent(id)}/activate`);
  deactivate = (id: string) => this.req<N8nWorkflow>('POST', `/workflows/${encodeURIComponent(id)}/deactivate`);
  retry = (id: string) => this.req<N8nExecution>('POST', `/executions/${encodeURIComponent(id)}/retry`);
  stop = (id: string) => this.req<N8nExecution>('POST', `/executions/${encodeURIComponent(id)}/stop`);
}
