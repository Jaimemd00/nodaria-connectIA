import { describe, expect, it } from 'vitest';
import { aiShareScore, CreateSiteBody, fixPrice, grade, mentionPosition, mentions, normalizeSiteUrl, pulsoScore, registrableDomain, topActions, UpdateSiteBody, type Finding } from './pulso';

describe('Pulso', () => {
  it('la nota global pondera solo los pilares medidos', () => {
    expect(pulsoScore({})).toBeNull();
    expect(pulsoScore({ seguridad: 100 })).toBe(100);
    expect(pulsoScore({ seguridad: 0, operacion: 100 })).toBe(44); // 25 vs 20
    expect(grade(85)).toBe('forma');
    expect(grade(49)).toBe('riesgo');
  });
  it('las mejoras: primero lo grave', () => {
    const f = (key: string, severity: Finding['severity'], impact = 3, effort = 2): Finding => ({ pillar: 'seo', key, severity, title: key, risk: '', fix: '', impact, effort });
    expect(topActions([f('a', 'leve', 5, 1), f('b', 'critica', 1, 5), f('c', 'ok'), f('d', 'media')], 2).map((x) => x.key)).toEqual(['b', 'd']);
  });
  it('precios de arreglo por familia y personalizados', () => {
    expect(fixPrice('sec.exposed.env')).toBe(90);
    expect(fixPrice('sec.exposed.env', { 'sec.exposed': 120 })).toBe(120);
    expect(fixPrice('op.uptime')).toBeNull();
  });
  it('detecta al negocio en las respuestas de la IA', () => {
    const t = 'Te recomiendo:\n1. Moda Pepa\n2. Globo Moda Infantil, en Écija';
    expect(mentions(t, ['Globo Moda Infantil'])).toBe(true);
    expect(mentions('Visita modaglobo.es', [], 'www.modaglobo.es')).toBe(true);
    expect(mentions('Globos de feria', ['Globo'])).toBe(false);
    expect(mentionPosition(t, ['Globo Moda Infantil'])).toBe(2);
    expect(aiShareScore(0.3)).toBe(50);
  });
  it('direcciones y dominios', () => {
    expect(normalizeSiteUrl('MiTienda.es/')).toBe('https://mitienda.es');
    expect(normalizeSiteUrl('no es web')).toBeNull();
    expect(registrableDomain('www.tienda.com.es')).toBe('tienda.com.es');
    expect(registrableDomain('shop.ejemplo.es')).toBe('ejemplo.es');
  });
  it('al editar no se aplican valores por defecto (no se pisa lo guardado)', () => {
    expect(UpdateSiteBody.parse({ seal_enabled: true })).toEqual({ seal_enabled: true });
    expect(CreateSiteBody.parse({ client: 'C', name: 'N', url: 'https://x.es/' })).toMatchObject({ authorized: false, url: 'https://x.es' });
  });
});
