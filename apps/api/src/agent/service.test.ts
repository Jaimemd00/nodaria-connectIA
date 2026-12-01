import { describe, expect, it } from 'vitest';
import { fold } from '@nodaria/connect-shared';
import { knowledgeFor, normalizeCatalog, searchProducts } from './service.js';
import { PERSISTENT, TRANSIENT } from '../ops/oncall.js';

describe('catálogo del Agente Connect', () => {
  it('lee el formato propio', () => {
    const p = normalizeCatalog([{ sku: 'A', name: 'Vestido azul', price: '29,90', tallas: ['4', '6'], stock: 0 }]);
    expect(p[0]).toMatchObject({ sku: 'A', price: 29.9, sizes: ['4', '6'], available: false });
  });
  it('lee la Store API de WooCommerce (precios en céntimos, tallas como atributo)', () => {
    const p = normalizeCatalog([
      { id: 7, name: 'Camiseta', permalink: 'https://t.es/p/camiseta', prices: { price: '995', currency_code: 'EUR', currency_minor_unit: 2 }, is_in_stock: true, attributes: [{ name: 'Talla', terms: [{ name: 'S' }, { name: 'M' }] }], short_description: '<p>Algodón <b>100 %</b></p>', images: [{ src: 'https://t.es/c.jpg' }] },
    ]);
    expect(p[0]).toMatchObject({ sku: '7', price: 9.95, sizes: ['S', 'M'], available: true, url: 'https://t.es/p/camiseta', image: 'https://t.es/c.jpg', description: 'Algodón 100 %' });
  });
  it('ignora basura sin romperse', () => {
    expect(normalizeCatalog({ nada: 1 })).toEqual([]);
    expect(normalizeCatalog([null, 3, { price: 1 }])).toEqual([]);
  });
  it('busca por palabras, plurales y talla, con lo disponible primero', () => {
    const list = normalizeCatalog([
      { sku: '1', name: 'Vestido azul de lino', sizes: ['4', '6'], stock: 0 },
      { sku: '2', name: 'Vestido rojo', sizes: ['6'], stock: 2 },
      { sku: '3', name: 'Zapatillas blancas', sizes: ['26'] },
    ]).map((p) => ({ ...p, search: fold(`${p.name} ${p.sizes.join(' ')}`) }));
    expect(searchProducts(list, '¿Tenéis vestidos?').map((p) => p.sku)).toEqual(['2', '1']);
    expect(searchProducts(list, 'vestido', '4').map((p) => p.sku)).toEqual(['1']);
    expect(searchProducts(list, 'abrigo')).toEqual([]);
  });
  it('encuentra el párrafo de la información que toca', () => {
    const k = 'Envíos: 24-48 h con GLS.\n\nDevoluciones: 30 días.\n\nHorario: de 10:00 a 14:00.';
    expect(knowledgeFor(k, '¿Cuándo llega mi envío?')).toEqual(['Envíos: 24-48 h con GLS.']);
    expect(knowledgeFor(k, '¿A qué hora abrís?')).toEqual(['Horario: de 10:00 a 14:00.']);
    expect(knowledgeFor(k, 'hola')).toEqual([]);
  });
});

describe('agente de guardia', () => {
  it('distingue fallos momentáneos de fallos que se repetirán', () => {
    expect(TRANSIENT.test('HTTP Request: ETIMEDOUT')).toBe(true);
    expect(TRANSIENT.test('OpenAI: 429 Too Many Requests')).toBe(true);
    expect(PERSISTENT.test('Gmail: 401 Unauthorized')).toBe(true);
    expect(TRANSIENT.test('Gmail: 401 Unauthorized')).toBe(false);
  });
});
