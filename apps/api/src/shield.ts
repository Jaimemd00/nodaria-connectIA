/** Cliente HTTP de Connect Shield. Toda operación sensible de la API pasa por aquí. */

export class ShieldError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export type Decision = 'allow' | 'ask' | 'deny';

export interface PermitRequest {
  workspace_id: string;
  actor: string;
  server_id: string;
  tool: string;
  args: Record<string, unknown>;
  risk: 'read' | 'write' | 'destructive' | 'unknown';
  run_id?: string | null;
  step_id?: string | null;
  workflow_id?: string | null;
  agent_id?: string | null;
  secret_names?: string[];
  approved_by?: string | null;
  quiet?: boolean;
}

export class ShieldClient {
  constructor(private baseUrl: string, private serviceToken: string, private timeoutMs = 5000) {}

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: { 'content-type': 'application/json', 'x-service-token': this.serviceToken },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      // Falla cerrado: sin Shield no se hace nada sensible.
      throw new ShieldError(503, `Shield no responde: ${(err as Error).message}`);
    }
    const data = (await res.json().catch(() => ({}))) as { detail?: unknown };
    if (!res.ok) {
      const detail = typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail ?? res.statusText);
      throw new ShieldError(res.status, detail);
    }
    return data as T;
  }

  health = () => this.call<{ ok: boolean }>('GET', '/health');
  initKeys = (ws: string) => this.call<{ key_id: string }>('POST', `/v1/workspaces/${ws}/keys/init`);
  encrypt = (workspace_id: string, name: string, plaintext: string, actor: string) =>
    this.call<{ ciphertext: string }>('POST', '/v1/secrets/encrypt', { workspace_id, name, plaintext, actor });
  hashPassword = (password: string) => this.call<{ hash: string }>('POST', '/v1/passwords/hash', { password });
  verifyPassword = (password: string, hash: string) =>
    this.call<{ valid: boolean; needs_rehash: boolean }>('POST', '/v1/passwords/verify', { password, hash });
  issueSession = (sub: string, workspace_id: string, role: string, email: string) =>
    this.call<{ token: string; expires_in: number }>('POST', '/v1/sessions/issue', { sub, workspace_id, role, email });
  totpEnroll = (user_id: string, account: string) =>
    this.call<{ secret: string; uri: string; ciphertext: string }>('POST', '/v1/totp/enroll', { user_id, account });
  totpVerify = (user_id: string, ciphertext: string, code: string) =>
    this.call<{ valid: boolean }>('POST', '/v1/totp/verify', { user_id, ciphertext, code });
  requestPermit = (req: PermitRequest) =>
    this.call<{ decision: Decision; reason: string; permit?: string; expires_at?: number }>('POST', '/v1/permits/request', req);
  redeemPermit = (permit: string, server_id: string, tool: string, args: Record<string, unknown>, secrets: { name: string; ciphertext: string }[]) =>
    this.call<{ ok: boolean; secrets: Record<string, string> }>('POST', '/v1/permits/redeem', { permit, server_id, tool, args, secrets });
  getPolicies = (ws: string) => this.call<{ rules: unknown[] }>('GET', `/v1/workspaces/${ws}/policies`);
  putPolicies = (ws: string, rules: unknown[], actor: string) =>
    this.call<{ rules: unknown[] }>('PUT', `/v1/workspaces/${ws}/policies`, { rules, actor });
  audit = (workspace_id: string, actor: string, action: string, object: string, data: Record<string, unknown> = {}) =>
    this.call<{ seq: number }>('POST', '/v1/audit', { workspace_id, actor, action, object, data });
  listAudit = (ws: string, limit = 100, beforeSeq?: number) =>
    this.call<{ events: unknown[] }>('GET', `/v1/audit?workspace_id=${encodeURIComponent(ws)}&limit=${limit}${beforeSeq ? `&before_seq=${beforeSeq}` : ''}`);
  verifyAudit = () => this.call<{ ok: boolean; count: number; broken_at: number | null }>('GET', '/v1/audit/verify');
}
