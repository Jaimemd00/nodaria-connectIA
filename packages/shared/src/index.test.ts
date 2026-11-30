/** Pruebas con workflows y ejecuciones reales exportados de n8n 2.35 (contenido de los elementos anonimizado). */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CreateInstanceBody, describeAgents, describeMcp, roleOf, toExecutionView, toViewGraph, triggerTypes, type N8nWorkflow } from './index';

const load = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8'));
const pedidos: N8nWorkflow = load('wf-jyQKdms6Jq5cwtPN.json');
const agente: N8nWorkflow = load('wf-U6Hwj2g1DxfGo8tG.json');
const mcp: N8nWorkflow = load('wf-Mz0gIau3LEKywvTo.json');

describe('roleOf', () => {
  it('clasifica los tipos de nodo de n8n', () => {
    expect(roleOf('n8n-nodes-base.webhook')).toBe('trigger');
    expect(roleOf('n8n-nodes-base.scheduleTrigger')).toBe('trigger');
    expect(roleOf('@n8n/n8n-nodes-langchain.agent')).toBe('agent');
    expect(roleOf('@n8n/n8n-nodes-langchain.lmChatAnthropic')).toBe('model');
    expect(roleOf('@n8n/n8n-nodes-langchain.mcpClientTool')).toBe('mcp_client');
    expect(roleOf('@n8n/n8n-nodes-langchain.mcpTrigger')).toBe('mcp_server');
    expect(roleOf('@n8n/n8n-nodes-langchain.toolCalculator')).toBe('tool');
    expect(roleOf('n8n-nodes-base.if')).toBe('logic');
    expect(roleOf('n8n-nodes-base.set')).toBe('action');
  });
});

describe('toViewGraph', () => {
  const g = toViewGraph(pedidos);
  it('convierte nodos y conexiones', () => {
    expect(g.nodes).toHaveLength(5);
    expect(g.edges).toHaveLength(4);
    expect(g.nodes.find((n) => n.id === '¿Pedido grande?')?.outputs).toBe(2);
    expect(g.nodes.find((n) => n.id === 'Pedido recibido')?.detail).toBe('POST /globo-pedido');
  });
  it('distingue las conexiones de subnodos de IA', () => {
    const ga = toViewGraph(agente);
    expect(ga.edges.filter((e) => e.kind.startsWith('ai_')).map((e) => e.kind).sort()).toEqual(['ai_languageModel', 'ai_memory', 'ai_tool']);
  });
  it('no expone URLs completas (pueden llevar tokens)', () => {
    const g2 = toViewGraph({
      nodes: [{ name: 'H', type: 'n8n-nodes-base.httpRequest', position: [0, 0], parameters: { url: 'https://api.x.es/v1?token=SECRETO' } }],
      connections: {},
    });
    expect(JSON.stringify(g2)).not.toContain('SECRETO');
    expect(g2.nodes[0].detail).toBe('api.x.es');
  });
});

describe('agentes y MCP', () => {
  it('describe el agente con su modelo, memoria y herramientas MCP', () => {
    const [a] = describeAgents(agente);
    expect(a.node).toBe('Agente clasificador');
    expect(a.model).toBe('claude-sonnet-5-5');
    expect(a.memory).toBe('Memoria');
    expect(a.tools).toEqual([{ node: 'Herramientas Nodaria (MCP)', kind: 'mcp', endpoint: 'http://127.0.0.1:4200/mcp' }]);
    expect(describeMcp(agente).consumes).toEqual(['http://127.0.0.1:4200/mcp']);
  });
  it('detecta workflows que exponen herramientas por MCP', () => {
    expect(describeMcp(mcp).exposes).toEqual([{ node: 'Servidor MCP Everest', path: 'everest-tools', tools: ['Calculadora'] }]);
    expect(triggerTypes(mcp)).toEqual(['Servidor MCP']);
  });
});

describe('toExecutionView', () => {
  it('pinta estados, tiempos y la rama tomada', () => {
    const exec = load('exec-success.json');
    const v = toExecutionView(exec, toViewGraph(pedidos));
    expect(v.status).toBe('success');
    expect(Object.keys(v.nodes).sort()).toEqual(['Pedido recibido', 'Preparar datos', 'Sin aviso', '¿Pedido grande?'].sort());
    expect(v.nodes['¿Pedido grande?'].items).toEqual([0, 1]);
    expect(v.edgesTaken.some((e) => e.includes('|main|1|Sin aviso'))).toBe(true);
    expect(v.edgesTaken.some((e) => e.includes('Avisar a tienda'))).toBe(false);
    expect(JSON.stringify(v)).not.toContain('redacted');
  });
});

describe('CreateInstanceBody', () => {
  it('normaliza la URL base', () => {
    const r = CreateInstanceBody.parse({ name: 'n8n', client: 'Globo', baseUrl: 'https://n8n.globo.es/api/v1/', apiKey: 'x'.repeat(30) });
    expect(r.baseUrl).toBe('https://n8n.globo.es');
  });
});

import { judgeCheck, isPrivateAddress, scopeMatches, SignalBody, CreateRuleBody } from './ops';
describe('operaciones', () => {
  it('decide el estado de un monitor', () => {
    expect(judgeCheck({ statusCode: 200, ms: 120, expectStatus: 0, keyword: null, body: '' }).status).toBe('up');
    expect(judgeCheck({ statusCode: 503, ms: 120, expectStatus: 0, keyword: null, body: '' })).toEqual({ status: 'down', error: 'Respondió 503' });
    expect(judgeCheck({ statusCode: 200, ms: 120, expectStatus: 0, keyword: 'Añadir al carrito', body: '<h1>Mantenimiento</h1>' }).status).toBe('down');
    expect(judgeCheck({ statusCode: 200, ms: 6000, expectStatus: 0, keyword: null, body: '' }).status).toBe('degraded');
    expect(judgeCheck({ statusCode: null, ms: 10000, expectStatus: 0, keyword: null, body: null }).status).toBe('down');
  });
  it('bloquea direcciones internas', () => {
    for (const ip of ['127.0.0.1', '10.0.0.5', '172.18.0.3', '192.168.1.1', '169.254.169.254', '::1', '::ffff:10.1.1.1', 'fd00::1']) expect(isPrivateAddress(ip)).toBe(true);
    for (const ip of ['165.22.183.6', '1.1.1.1', '2606:4700::1111']) expect(isPrivateAddress(ip)).toBe(false);
  });
  it('ámbitos de reglas y señales', () => {
    expect(scopeMatches({}, { client: 'Globo' })).toBe(true);
    expect(scopeMatches({ client: 'Everest' }, { client: 'Globo' })).toBe(false);
    expect(SignalBody.parse({ event: 'Pedido', value: '59.90' })).toEqual({ event: 'pedido', value: 59.9 });
    expect(() => SignalBody.parse({ event: 'con espacios' })).toThrow();
    expect(CreateRuleBody.safeParse({ name: 'x', kind: 'signal_missing' }).success).toBe(false);
  });
});

import { aiCost, DEFAULT_AI_PRICES, extractTokenUsage, failureSummary, monthLabel, previousMonth, savings } from './metrics';
describe('métricas', () => {
  const graph = { nodes: [{ id: 'Modelo Claude', role: 'model', n8nType: 'lmChatAnthropic', label: 'Modelo Claude', detail: 'claude-sonnet-4-5', position: [0, 0], disabled: false, outputs: [] }], edges: [] } as never;
  const exec = {
    id: '1', status: 'success', mode: 'webhook', startedAt: '', stoppedAt: '', workflowId: 'w',
    data: { resultData: { runData: {
      'Modelo Claude': [
        { data: { ai_languageModel: [[{ json: { response: { generations: [['texto privado']] }, tokenUsage: { promptTokens: 1200, completionTokens: 300 } } }]] } },
        { data: { ai_languageModel: [[{ json: { tokenUsageEstimate: { promptTokens: 800, completionTokens: 200 } } }]] } },
      ],
      'Otro nodo': [{ data: { main: [[{ json: { tokenUsage: { promptTokens: 999999 } } }]] } }],
    } } },
  } as never;
  it('suma tokens solo de los nodos de modelo y calcula el coste', () => {
    const u = extractTokenUsage(exec, graph)!;
    expect(u).toMatchObject({ tokensIn: 2000, tokensOut: 500, model: 'claude-sonnet-4-5' });
    expect(aiCost(u, DEFAULT_AI_PRICES)).toBeCloseTo((2000 * 3 + 500 * 15) / 1e6, 6);
    expect(extractTokenUsage({ ...(exec as object), data: { resultData: { runData: {} } } } as never, graph)).toBeNull();
  });
  it('resume fallos, ahorro y meses', () => {
    expect(failureSummary({ data: { resultData: { error: { message: 'Timeout\nstack…', node: { name: 'Guardar en CRM' } } } } } as never)).toBe('Guardar en CRM: Timeout');
    expect(savings(120, 5, 30)).toEqual({ hours: 10, value: 300 });
    expect(previousMonth('2026-01')).toBe('2025-12');
    expect(monthLabel('2026-11')).toBe('Noviembre de 2026');
  });
});
