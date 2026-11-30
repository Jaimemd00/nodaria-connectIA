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
