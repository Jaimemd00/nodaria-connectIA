import { describe, expect, it } from 'vitest';
import { hasCycle, renderTemplate, validateGraph, type WorkflowGraph } from './index';

const base: WorkflowGraph = {
  nodes: [
    { id: 't', type: 'trigger', position: { x: 0, y: 0 }, data: {} },
    { id: 'c', type: 'condition', position: { x: 0, y: 100 }, data: { compare: 'hola' } },
    { id: 'o', type: 'output', position: { x: 0, y: 200 }, data: {} },
  ],
  edges: [
    { id: 'e1', source: 't', target: 'c' },
    { id: 'e2', source: 'c', target: 'o', sourceHandle: 'true' },
  ],
};

describe('validateGraph', () => {
  it('acepta un grafo correcto', () => {
    expect(validateGraph(base)).toEqual([]);
  });
  it('exige un único inicio', () => {
    const g = { ...base, nodes: base.nodes.filter((n) => n.type !== 'trigger') };
    expect(validateGraph(g).some((i) => i.message.includes('inicio'))).toBe(true);
  });
  it('detecta ciclos', () => {
    const g = { ...base, edges: [...base.edges, { id: 'e3', source: 'o', target: 't' }] };
    expect(hasCycle(g)).toBe(true);
  });
  it('exige salidas sí/no en condiciones', () => {
    const g = { ...base, edges: [base.edges[0], { id: 'e2', source: 'c', target: 'o' }] };
    expect(validateGraph(g).length).toBeGreaterThan(0);
  });
  it('para ejecutar, las herramientas deben tener servidor y nombre', () => {
    const g: WorkflowGraph = {
      nodes: [...base.nodes, { id: 'm', type: 'mcp_tool', position: { x: 0, y: 0 }, data: {} }],
      edges: base.edges,
    };
    expect(validateGraph(g, { forRun: true }).some((i) => i.nodeId === 'm')).toBe(true);
  });
});

describe('renderTemplate', () => {
  const ctx = { input: 'hola', steps: { a: { text: '5', json: { n: 5 } } }, last: { text: '5' } };
  it('sustituye texto', () => expect(renderTemplate('dijo {{input}}', ctx)).toBe('dijo hola'));
  it('conserva el tipo si es una plantilla completa', () => expect(renderTemplate('{{steps.a.json.n}}', ctx)).toBe(5));
  it('recorre objetos', () => expect(renderTemplate({ a: ['{{input}}'] }, ctx)).toEqual({ a: ['hola'] }));
});
