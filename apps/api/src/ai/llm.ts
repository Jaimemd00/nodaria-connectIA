/**
 * Llamadas a modelos de IA para Pulso (visibilidad en IA), el agente de guardia y Agente Connect.
 *
 * - Las claves viven cifradas en Shield (secretos del workspace) y se piden en cada uso.
 * - Las direcciones base se pueden cambiar en la configuración (proveedores compatibles o pruebas).
 * - Solo se usa `fetch`: sin SDK, para que todo pase por el mismo control de tiempo y tamaño.
 */
import { DEFAULT_AI_PRICES, priceFor, type AiPrice } from '@nodaria/connect-shared';

export type ProviderId = 'anthropic' | 'openai' | 'gemini' | 'perplexity';
export const PROVIDER_LABEL: Record<ProviderId, string> = { anthropic: 'Claude', openai: 'ChatGPT', gemini: 'Gemini', perplexity: 'Perplexity' };
/** Nombre del secreto con la clave de cada proveedor. */
export const PROVIDER_SECRET: Record<ProviderId, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  gemini: 'GEMINI_API_KEY',
  perplexity: 'PERPLEXITY_API_KEY',
};

export interface LlmEndpoints {
  anthropic: string;
  openai: string;
  gemini: string;
  perplexity: string;
}
export const DEFAULT_ENDPOINTS: LlmEndpoints = {
  anthropic: 'https://api.anthropic.com',
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  perplexity: 'https://api.perplexity.ai',
};
export const DEFAULT_MODELS: Record<ProviderId, string> = {
  anthropic: 'claude-haiku-5-5',
  openai: 'gpt-4o-mini-search-preview',
  gemini: 'gemini-2.5-flash',
  perplexity: 'sonar',
};

export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}
export interface ChatMsg {
  role: 'user' | 'assistant';
  content: string;
}
export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}
export interface LlmTurn {
  text: string;
  toolCalls: ToolCall[];
  tokensIn: number;
  tokensOut: number;
  model: string;
}

class LlmError extends Error {}

async function post(url: string, headers: Record<string, string>, body: unknown, timeoutMs = 45_000) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 200);
    try {
      const j = JSON.parse(text);
      msg = j.error?.message ?? j.message ?? msg;
    } catch {
      /* no es JSON */
    }
    throw new LlmError(`${res.status}: ${msg}`);
  }
  return JSON.parse(text);
}

/**
 * Pregunta abierta, con búsqueda web cuando el proveedor la ofrece (así responde lo que vería
 * hoy alguien que pregunta, no lo que recordaba el modelo).
 */
export async function askWithSearch(provider: ProviderId, key: string, question: string, ep: LlmEndpoints, model = DEFAULT_MODELS[provider]): Promise<LlmTurn> {
  const system = 'Responde en español de España, como a alguien que busca dónde comprar o a quién contratar. Da nombres concretos de negocios si los conoces.';
  if (provider === 'anthropic') {
    const j = await post(
      `${ep.anthropic}/v1/messages`,
      { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      { model, max_tokens: 900, system, messages: [{ role: 'user', content: question }], tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3, user_location: { type: 'approximate', country: 'ES' } }] },
      90_000,
    );
    const text = (j.content ?? []).filter((c: { type: string }) => c.type === 'text').map((c: { text: string }) => c.text).join('\n');
    return { text, toolCalls: [], tokensIn: j.usage?.input_tokens ?? 0, tokensOut: j.usage?.output_tokens ?? 0, model: j.model ?? model };
  }
  if (provider === 'gemini') {
    const j = await post(
      `${ep.gemini}/models/${encodeURIComponent(model)}:generateContent`,
      { 'x-goog-api-key': key },
      { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: question }] }], tools: [{ google_search: {} }] },
      90_000,
    );
    const text = (j.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? '').join('');
    return { text, toolCalls: [], tokensIn: j.usageMetadata?.promptTokenCount ?? 0, tokensOut: j.usageMetadata?.candidatesTokenCount ?? 0, model };
  }
  // OpenAI (modelos con búsqueda) y Perplexity hablan el mismo formato de chat.
  const base = provider === 'openai' ? ep.openai : ep.perplexity;
  const j = await post(`${base}/chat/completions`, { authorization: `Bearer ${key}` }, { model, messages: [{ role: 'system', content: system }, { role: 'user', content: question }] }, 90_000);
  return { text: j.choices?.[0]?.message?.content ?? '', toolCalls: [], tokensIn: j.usage?.prompt_tokens ?? 0, tokensOut: j.usage?.completion_tokens ?? 0, model: j.model ?? model };
}

/** Un turno de conversación con herramientas (Agente Connect). */
export async function chatWithTools(
  provider: 'anthropic' | 'openai',
  key: string,
  ep: LlmEndpoints,
  model: string,
  system: string,
  messages: ({ role: 'user' | 'assistant'; content: string } | { role: 'tool_round'; calls: ToolCall[]; results: { id: string; content: string }[]; text: string })[],
  tools: ToolDef[],
): Promise<LlmTurn> {
  if (provider === 'anthropic') {
    const msgs: unknown[] = [];
    for (const m of messages) {
      if (m.role === 'tool_round') {
        msgs.push({ role: 'assistant', content: [...(m.text ? [{ type: 'text', text: m.text }] : []), ...m.calls.map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: c.args }))] });
        msgs.push({ role: 'user', content: m.results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.content })) });
      } else msgs.push({ role: m.role, content: m.content });
    }
    const j = await post(
      `${ep.anthropic}/v1/messages`,
      { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      { model, max_tokens: 700, system, messages: msgs, ...(tools.length ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) } : {}) },
    );
    const content = (j.content ?? []) as { type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }[];
    return {
      text: content.filter((c) => c.type === 'text').map((c) => c.text).join('\n'),
      toolCalls: content.filter((c) => c.type === 'tool_use').map((c) => ({ id: c.id!, name: c.name!, args: c.input ?? {} })),
      tokensIn: j.usage?.input_tokens ?? 0,
      tokensOut: j.usage?.output_tokens ?? 0,
      model: j.model ?? model,
    };
  }
  const msgs: unknown[] = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (m.role === 'tool_round') {
      msgs.push({ role: 'assistant', content: m.text || null, tool_calls: m.calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) });
      for (const r of m.results) msgs.push({ role: 'tool', tool_call_id: r.id, content: r.content });
    } else msgs.push({ role: m.role, content: m.content });
  }
  const j = await post(`${ep.openai}/chat/completions`, { authorization: `Bearer ${key}` }, {
    model,
    messages: msgs,
    max_tokens: 700,
    ...(tools.length ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
  });
  const msg = j.choices?.[0]?.message ?? {};
  return {
    text: msg.content ?? '',
    toolCalls: (msg.tool_calls ?? []).map((c: { id: string; function: { name: string; arguments: string } }) => {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(c.function.arguments || '{}');
      } catch {
        /* argumentos mal formados: se pasan vacíos */
      }
      return { id: c.id, name: c.function.name, args };
    }),
    tokensIn: j.usage?.prompt_tokens ?? 0,
    tokensOut: j.usage?.completion_tokens ?? 0,
    model: j.model ?? model,
  };
}

export function costOf(t: Pick<LlmTurn, 'model' | 'tokensIn' | 'tokensOut'>, prices: AiPrice[] | null): number {
  const p = priceFor(t.model, prices ?? DEFAULT_AI_PRICES);
  return p ? Math.round(((t.tokensIn * p.input + t.tokensOut * p.output) / 1_000_000) * 1e6) / 1e6 : 0;
}
