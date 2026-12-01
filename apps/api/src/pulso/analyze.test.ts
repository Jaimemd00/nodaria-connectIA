import { describe, expect, it } from 'vitest';
import { pillarScore, scoreFindings, topActions, type Finding } from '@nodaria/connect-shared';
import { analyzeSnapshot, cmpVersion, complianceFindings, detectCms, performanceFindings, securityFindings, seoFindings, aiReadinessFindings, type Snapshot } from './analyze.js';
import { parsePage } from './parse.js';
import { parseSpanishDate } from './engine.js';

const NOW = Date.parse('2026-12-01T10:00:00Z');

/** Una tienda con casi todo mal, como la que nos encontramos en una primera auditoría. */
const BAD_HTML = `<!doctype html><html><head>
<meta name="generator" content="WordPress 6.2.1">
<meta name="robots" content="noindex, nofollow">
<link rel="stylesheet" href="http://cdn.ejemplo.es/estilo.css">
<script src="https://www.googletagmanager.com/gtag/js?id=G-XXXX"></script>
<script>gtag('config','G-XXXX')</script>
</head><body>
<img src="/img/portada.jpg"><img src="/img/a.jpg" alt=""><img src="/img/b.jpg">
<form action="http://tienda.ejemplo.es/contacto" method="post"><input name="email"><input type="password" name="p"></form>
<a href="/producto/vestido"></a><a href="/no-existe">Rebajas</a><button></button>
</body></html>`;

/** Una web bien hecha. */
const GOOD_HTML = `<!doctype html><html lang="es"><head>
<title>Ropa infantil en Écija | Globo Moda Infantil</title>
<meta name="description" content="Tienda de ropa infantil en Écija: vestidos, conjuntos y calzado para niños de 0 a 14 años. Envío en 24 h.">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta property="og:title" content="Globo"><meta property="og:image" content="https://globo.es/og.jpg">
<link rel="canonical" href="https://globo.es/">
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"ClothingStore","name":"Globo"},{"@type":"Product","name":"Vestido","offers":{"price":"29.90"}}]}</script>
<script src="https://consent.cookiebot.com/uc.js"></script>
<script type="text/plain" data-cookieconsent="statistics" src="https://www.googletagmanager.com/gtag/js?id=G-1"></script>
</head><body>
<h1>Ropa infantil en Écija</h1>
<p>${'Vestidos, conjuntos y calzado para niños. '.repeat(40)}</p>
<img src="/a.webp" alt="Vestido azul" width="300" height="400" loading="lazy">
<label for="e">Email</label><form action="/suscribir" method="post"><input id="e" name="email"></form>
<footer><a href="/aviso-legal">Aviso legal</a><a href="/politica-de-privacidad">Privacidad</a><a href="/politica-de-cookies">Cookies</a>
<a href="/condiciones-de-venta">Condiciones</a><a href="/declaracion-de-accesibilidad">Accesibilidad</a></footer>
</body></html>`;

function snap(html: string, over: Partial<Snapshot> = {}, url = 'https://tienda.ejemplo.es'): Snapshot {
  return {
    site: { url, host: new URL(url).host, isShop: true, authorized: true, verifactuReady: null },
    home: { url, status: 200, headers: { server: 'nginx/1.18.0', 'x-powered-by': 'PHP/7.4.3' }, setCookies: ['PHPSESSID=abc; path=/', '_ga=GA1.1; path=/'], ms: 2300, ttfbMs: 1900, bytes: 180_000, redirects: [] },
    homeError: null,
    pages: [parsePage(html, url)],
    httpRedirect: { to: null, error: null },
    tls: { authorized: true, error: null, validTo: '2026-12-05T00:00:00Z', issuer: "Let's Encrypt", protocol: 'TLSv1.3' },
    dns: { mx: true, spf: null, dmarc: null, dkimSelectors: [] },
    domain: { expires: '2026-12-10T00:00:00Z' },
    exposed: [
      { path: '/.env', found: true },
      { path: '/.git/HEAD', found: false },
    ],
    robots: { status: 200, body: 'User-agent: *\nDisallow: /\n' },
    sitemap: null,
    llms: { status: 404 },
    links: [
      { url: 'https://tienda.ejemplo.es/no-existe', status: 404, from: url },
      { url: 'https://tienda.ejemplo.es/producto/vestido', status: 200, from: url },
    ],
    images: [{ url: 'https://tienda.ejemplo.es/img/portada.jpg', bytes: 2_400_000 }],
    assets: [
      { url: 'a.css', cache: null, encoding: null },
      { url: 'b.js', cache: 'no-cache', encoding: null },
      { url: 'c.js', cache: null, encoding: null },
    ],
    pagespeed: { score: 34, lcpMs: 6100, cls: 0.31, tbtMs: 900 },
    safeBrowsing: { listed: false, threats: [] },
    now: NOW,
    ...over,
  };
}

const keys = (fs: Finding[]) => fs.filter((f) => f.severity !== 'ok').map((f) => f.key);
const sev = (fs: Finding[], key: string) => fs.find((f) => f.key === key)?.severity;

describe('parsePage', () => {
  it('saca lo que importa de una página', () => {
    const p = parsePage(GOOD_HTML, 'https://globo.es/');
    expect(p.title).toBe('Ropa infantil en Écija | Globo Moda Infantil');
    expect(p.lang).toBe('es');
    expect(p.h1).toEqual(['Ropa infantil en Écija']);
    expect(p.jsonldTypes).toEqual(expect.arrayContaining(['ClothingStore', 'Product']));
    expect(p.productOffers).toBe(1);
    expect(p.cookieBanner).toBe('Cookiebot');
    expect(p.trackersBeforeConsent).toEqual([]); // el script de Analytics está bloqueado (type=text/plain)
    expect(p.legal).toEqual({ aviso: true, privacidad: true, cookies: true, accesibilidad: true, condiciones: true });
    expect(p.forms[0].unlabeled).toBe(0);
  });
  it('detecta seguimiento sin consentimiento, contenido mixto y barreras', () => {
    const p = parsePage(BAD_HTML, 'https://tienda.ejemplo.es/');
    expect(p.trackersBeforeConsent).toContain('Google Analytics');
    expect(p.cookieBanner).toBeNull();
    expect(p.mixed).toEqual(['http://cdn.ejemplo.es/estilo.css']);
    expect(p.forms[0]).toMatchObject({ hasPassword: true, unlabeled: 2 });
    expect(p.emptyLinks).toBe(1);
    expect(p.emptyButtons).toBe(1);
    expect(p.imgs.filter((i) => i.alt === null)).toHaveLength(2);
    expect(p.links.find((l) => l.href.endsWith('/no-existe'))?.internal).toBe(true);
  });
  it('no se rompe con JSON-LD mal formado ni con enlaces raros', () => {
    const p = parsePage('<script type="application/ld+json">{malo</script><a href="javascript:void(0)">x</a><a href="mailto:a@b.es">m</a>', 'https://x.es/');
    expect(p.jsonldTypes).toEqual([]);
    expect(p.links).toEqual([]);
  });
});

describe('seguridad', () => {
  const f = securityFindings(snap(BAD_HTML));
  it('marca como crítico un .env descargable', () => {
    expect(sev(f, 'sec.exposed.env')).toBe('critica');
    expect(f.find((x) => x.key === 'sec.exposed.env')?.title).toMatch(/\.env/);
  });
  it('avisa del certificado que caduca en 3 días, del dominio y del correo', () => {
    expect(sev(f, 'sec.tls.expiring')).toBe('alta');
    expect(sev(f, 'sec.domain.expiring')).toBe('alta');
    expect(sev(f, 'sec.mail.auth')).toBe('alta');
  });
  it('detecta WordPress antiguo, formularios sin cifrar, contenido mixto y versiones a la vista', () => {
    expect(sev(f, 'sec.cms.wordpress')).toBe('alta');
    expect(sev(f, 'sec.https.forms')).toBe('alta');
    expect(sev(f, 'sec.mixed')).toBe('media');
    expect(sev(f, 'sec.version.server')).toBe('leve');
    expect(f.find((x) => x.key === 'sec.headers')?.evidence).toMatch(/HSTS/);
    expect(sev(f, 'sec.cookies')).toBe('leve');
  });
  it('certificado no válido y lista negra son críticos', () => {
    const g = securityFindings(snap(BAD_HTML, { tls: { authorized: false, error: 'CERT_HAS_EXPIRED', validTo: null, issuer: null, protocol: null }, safeBrowsing: { listed: true, threats: ['MALWARE'] } }));
    expect(sev(g, 'sec.tls.invalid')).toBe('critica');
    expect(sev(g, 'sec.blacklist')).toBe('critica');
  });
  it('web sin https', () => {
    const g = securityFindings(snap(BAD_HTML, { tls: null }, 'http://tienda.ejemplo.es'));
    expect(sev(g, 'sec.https.none')).toBe('alta');
  });
  it('una web bien configurada solo tiene cosas correctas', () => {
    const g = securityFindings(
      snap(GOOD_HTML, {
        home: { url: 'https://globo.es', status: 200, headers: { 'strict-transport-security': 'max-age=63072000', 'content-security-policy': "frame-ancestors 'self'", 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin' }, setCookies: [], ms: 300, ttfbMs: 200, bytes: 30_000, redirects: [] },
        tls: { authorized: true, error: null, validTo: '2027-03-01T00:00:00Z', issuer: 'R11', protocol: 'TLSv1.3' },
        dns: { mx: true, spf: 'v=spf1 include:_spf.google.com ~all', dmarc: 'v=DMARC1; p=quarantine', dkimSelectors: ['google'] },
        domain: { expires: '2027-09-01T00:00:00Z' },
        exposed: [{ path: '/.env', found: false }],
        httpRedirect: { to: 'https://globo.es/', error: null },
      }, 'https://globo.es'),
    );
    expect(keys(g)).toEqual([]);
    expect(g.filter((x) => x.severity === 'ok').length).toBeGreaterThanOrEqual(4);
  });
});

describe('velocidad, SEO, legal e IA', () => {
  it('velocidad: PageSpeed bajo, imágenes pesadas, sin compresión y sin caché', () => {
    const f = performanceFindings(snap(BAD_HTML));
    expect(sev(f, 'perf.cwv')).toBe('alta');
    expect(f.find((x) => x.key === 'perf.cwv')?.title).toContain('6,1 s');
    expect(sev(f, 'perf.images')).toBe('media');
    expect(sev(f, 'perf.compression')).toBe('media');
    expect(sev(f, 'perf.ttfb')).toBe('media');
    expect(sev(f, 'perf.cache')).toBe('leve');
    expect(sev(f, 'perf.cls')).toBe('media');
  });
  it('SEO: noindex y robots que bloquean son críticos', () => {
    const f = seoFindings(snap(BAD_HTML));
    expect(sev(f, 'seo.noindex.home')).toBe('critica');
    expect(sev(f, 'seo.robots.block')).toBe('critica');
    expect(sev(f, 'seo.title.missing')).toBe('alta');
    expect(sev(f, 'seo.viewport')).toBe('alta');
    expect(sev(f, 'seo.sitemap')).toBe('media');
    expect(sev(f, 'seo.broken')).toBe('media');
    expect(sev(f, 'seo.schema.product')).toBe('media');
  });
  it('SEO: la web buena pasa lo básico', () => {
    const f = seoFindings(snap(GOOD_HTML, { robots: { status: 200, body: 'User-agent: *\nAllow: /\nSitemap: https://globo.es/sitemap.xml' }, sitemap: { url: 'https://globo.es/sitemap.xml', count: 40 }, links: [] }, 'https://globo.es'));
    expect(keys(f)).toEqual([]);
  });
  it('legal: cookies sin permiso, sin textos legales y barreras de accesibilidad', () => {
    const f = complianceFindings(snap(BAD_HTML));
    expect(sev(f, 'legal.consent')).toBe('alta');
    expect(sev(f, 'legal.consent.cookies')).toBe('alta');
    expect(sev(f, 'legal.texts.aviso')).toBe('alta');
    expect(sev(f, 'legal.texts.privacidad')).toBe('alta');
    expect(sev(f, 'legal.texts.condiciones')).toBe('media');
    expect(sev(f, 'legal.a11y')).toBe('media');
    expect(sev(f, 'legal.a11y_statement')).toBe('media');
    expect(sev(f, 'legal.verifactu')).toBe('leve');
  });
  it('legal: la web buena cumple (salvo revisar Verifactu)', () => {
    const f = complianceFindings(snap(GOOD_HTML, { home: { ...snap(GOOD_HTML).home!, setCookies: [] } }, 'https://globo.es'));
    expect(keys(f)).toEqual(['legal.verifactu']);
    const g = complianceFindings(snap(GOOD_HTML, { site: { url: 'https://globo.es', host: 'globo.es', isShop: true, authorized: true, verifactuReady: true }, home: { ...snap(GOOD_HTML).home!, setCookies: [] } }));
    expect(keys(g)).toEqual([]);
  });
  it('IA: sin ficha de negocio, sin llms.txt y sin productos legibles', () => {
    const f = aiReadinessFindings(snap(BAD_HTML));
    expect(keys(f).sort()).toEqual(['ia.llms', 'ia.product', 'ia.schema']);
    expect(keys(aiReadinessFindings(snap(GOOD_HTML, { llms: { status: 200 } })))).toEqual([]);
  });
});

describe('nota Pulso', () => {
  it('la web descuidada queda en riesgo y la buena, en forma', () => {
    const bad = analyzeSnapshot(snap(BAD_HTML));
    const s1 = scoreFindings(bad, ['seguridad', 'rendimiento', 'seo', 'cumplimiento', 'ia']);
    expect(s1.score).toBeLessThan(40);
    expect(s1.pillars.seguridad).toBeLessThan(40);
    const top = topActions(bad, 5);
    expect(top).toHaveLength(5);
    expect(top.slice(0, 3).every((x) => x.severity === 'critica')).toBe(true);
  });
  it('un crítico deja el pilar por debajo de 40 aunque sea lo único', () => {
    expect(pillarScore([{ pillar: 'seguridad', key: 'x', severity: 'critica', title: '', risk: '', fix: '' }])).toBe(39);
    expect(pillarScore([])).toBe(100);
  });
});

describe('utilidades', () => {
  it('versiones y CMS', () => {
    expect(cmpVersion('6.2.1', '6.8')).toBeLessThan(0);
    expect(cmpVersion('6.8', '6.8.0')).toBe(0);
    expect(detectCms(['WordPress 6.2.1'])).toEqual({ name: 'WordPress', version: '6.2.1' });
    expect(detectCms(['PrestaShop'])).toEqual({ name: 'PrestaShop', version: null });
  });
  it('fecha en español', () => {
    expect(parseSpanishDate('10 de diciembre de 2026')).toBe('2026-12-10T00:00:00.000Z');
    expect(parseSpanishDate('mañana')).toBeNull();
  });
});
