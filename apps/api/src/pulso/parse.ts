/**
 * Lee una página HTML y saca solo lo que Pulso necesita para opinar (títulos, imágenes, enlaces,
 * formularios, datos estructurados, señales de cookies y textos legales). El HTML no se guarda.
 */
import { parse, type HTMLElement } from 'node-html-parser';

export interface ParsedPage {
  url: string;
  title: string | null;
  description: string | null;
  robots: string | null;
  canonical: string | null;
  lang: string | null;
  viewport: boolean;
  h1: string[];
  imgs: { src: string; alt: string | null; hasDims: boolean; lazy: boolean }[];
  links: { href: string; text: string; internal: boolean }[];
  forms: { action: string | null; method: string; hasPassword: boolean; inputs: number; unlabeled: number }[];
  scripts: string[];
  styles: string[];
  jsonldTypes: string[];
  productOffers: number;
  og: { title: boolean; image: boolean };
  generator: string | null;
  mixed: string[];
  cookieBanner: string | null;
  trackersBeforeConsent: string[];
  legal: { aviso: boolean; privacidad: boolean; cookies: boolean; accesibilidad: boolean; condiciones: boolean };
  emptyLinks: number;
  emptyButtons: number;
  words: number;
  metaVersionHints: string[];
}

const CMP = [
  ['cookiebot', 'Cookiebot'],
  ['onetrust', 'OneTrust'],
  ['cookieyes', 'CookieYes'],
  ['cookie-law-info', 'CookieYes'],
  ['complianz', 'Complianz'],
  ['iubenda', 'iubenda'],
  ['cookie-notice', 'Cookie Notice'],
  ['moove_gdpr', 'GDPR Cookie Compliance'],
  ['borlabs', 'Borlabs'],
  ['didomi', 'Didomi'],
  ['quantcast', 'Quantcast'],
  ['usercentrics', 'Usercentrics'],
  ['klaro', 'Klaro'],
  ['tarteaucitron', 'tarteaucitron'],
  ['cookieconsent', 'Cookie Consent'],
  ['lgcookieslaw', 'LGCookiesLaw (PrestaShop)'],
] as const;

/** Etiquetas que cargan seguimiento: si están en el HTML sin gestor de consentimiento, se cargan sin permiso. */
const TRACKERS = [
  [/googletagmanager\.com\/gtag\/js|google-analytics\.com\/(analytics|ga)\.js|gtag\(\s*['"]config['"]/, 'Google Analytics'],
  [/googletagmanager\.com\/gtm\.js/, 'Google Tag Manager'],
  [/connect\.facebook\.net\/[^"']*fbevents\.js|fbq\(\s*['"]init/, 'Píxel de Meta'],
  [/static\.hotjar\.com|hotjar\.com\/c\/hotjar/, 'Hotjar'],
  [/analytics\.tiktok\.com/, 'Píxel de TikTok'],
  [/clarity\.ms\/tag/, 'Microsoft Clarity'],
  [/snap\.licdn\.com/, 'LinkedIn Insight'],
] as const;

const text = (el: HTMLElement | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export function parsePage(html: string, pageUrl: string): ParsedPage {
  const root = parse(html, { comment: false, blockTextElements: { script: true, style: true, noscript: true } });
  const base = new URL(pageUrl);
  const abs = (u: string | undefined | null) => {
    if (!u) return null;
    try {
      return new URL(u.trim(), base).href;
    } catch {
      return null;
    }
  };
  const meta = (name: string) => root.querySelector(`meta[name="${name}" i]`)?.getAttribute('content')?.trim() ?? null;
  const prop = (p: string) => root.querySelector(`meta[property="${p}" i]`)?.getAttribute('content')?.trim() ?? null;

  // ----- datos estructurados -----
  const jsonldTypes: string[] = [];
  let productOffers = 0;
  for (const s of root.querySelectorAll('script[type="application/ld+json" i]')) {
    try {
      const data = JSON.parse(s.textContent);
      const walk = (n: unknown): void => {
        if (Array.isArray(n)) return n.forEach(walk);
        if (!n || typeof n !== 'object') return;
        const o = n as Record<string, unknown>;
        const t = o['@type'];
        for (const x of Array.isArray(t) ? t : t ? [t] : []) if (typeof x === 'string') jsonldTypes.push(x);
        if ((t === 'Product' || (Array.isArray(t) && t.includes('Product'))) && o.offers) productOffers++;
        if (o['@graph']) walk(o['@graph']);
        for (const k of ['mainEntity', 'itemListElement', 'item']) if (o[k]) walk(o[k]);
      };
      walk(data);
    } catch {
      /* JSON-LD mal formado: se trata como ausente */
    }
  }
  if (root.querySelector('[itemtype*="schema.org/Product" i]')) jsonldTypes.push('Product');
  if (root.querySelector('[itemtype*="schema.org/LocalBusiness" i]')) jsonldTypes.push('LocalBusiness');

  // ----- imágenes, enlaces, formularios -----
  const imgs = root.querySelectorAll('img').map((i) => ({
    src: abs(i.getAttribute('src') ?? i.getAttribute('data-src')) ?? '',
    alt: i.hasAttribute('alt') ? (i.getAttribute('alt') ?? '').trim() : null,
    hasDims: i.hasAttribute('width') && i.hasAttribute('height'),
    lazy: (i.getAttribute('loading') ?? '').toLowerCase() === 'lazy' || i.hasAttribute('data-src'),
  }));
  const links = root
    .querySelectorAll('a[href]')
    .map((a) => {
      const raw = a.getAttribute('href') ?? '';
      if (/^(mailto:|tel:|javascript:|#|data:|whatsapp:)/i.test(raw.trim())) return null;
      const href = abs(raw);
      if (!href || !/^https?:/.test(href)) return null;
      const u = new URL(href);
      u.hash = '';
      return { href: u.href, text: text(a) || (a.getAttribute('aria-label') ?? '') || (a.querySelector('img')?.getAttribute('alt') ?? ''), internal: u.host === base.host };
    })
    .filter((l): l is NonNullable<typeof l> => l !== null);
  const labelled = new Set(root.querySelectorAll('label[for]').map((l) => l.getAttribute('for')));
  const forms = root.querySelectorAll('form').map((f) => {
    const inputs = f.querySelectorAll('input, select, textarea').filter((i) => !/^(hidden|submit|button|image|reset)$/i.test(i.getAttribute('type') ?? ''));
    const unlabeled = inputs.filter(
      (i) => !(i.getAttribute('id') && labelled.has(i.getAttribute('id'))) && !i.getAttribute('aria-label') && !i.getAttribute('aria-labelledby') && i.closest('label') === null && !i.getAttribute('title'),
    ).length;
    return {
      action: abs(f.getAttribute('action') ?? pageUrl),
      method: (f.getAttribute('method') ?? 'get').toLowerCase(),
      hasPassword: Boolean(f.querySelector('input[type="password" i]')),
      inputs: inputs.length,
      unlabeled,
    };
  });

  const scripts = root.querySelectorAll('script[src]').map((s) => abs(s.getAttribute('src'))).filter((s): s is string => Boolean(s));
  const styles = root.querySelectorAll('link[rel~="stylesheet" i]').map((s) => abs(s.getAttribute('href'))).filter((s): s is string => Boolean(s));

  // ----- contenido mixto (recursos http en página https) -----
  const mixed: string[] = [];
  if (base.protocol === 'https:') {
    for (const u of [...scripts, ...styles, ...imgs.map((i) => i.src), ...root.querySelectorAll('iframe[src]').map((x) => abs(x.getAttribute('src')) ?? '')]) {
      if (u.startsWith('http://')) mixed.push(u);
    }
  }

  // ----- cookies y seguimiento -----
  const lowerHtml = html.toLowerCase();
  let cookieBanner: string | null = null;
  for (const [needle, label] of CMP) if (!cookieBanner && lowerHtml.includes(needle)) cookieBanner = label;
  if (!cookieBanner) {
    const t = fold(text(root.querySelector('body')));
    if (/cookies?/.test(t) && /(aceptar|rechazar|configurar|accept)/.test(t) && /(consentimiento|utilizamos cookies|usamos cookies|esta web utiliza|este sitio web utiliza)/.test(t)) {
      cookieBanner = 'Aviso propio';
    }
  }
  const trackersBeforeConsent: string[] = [];
  const scriptBlob = root
    .querySelectorAll('script')
    .filter((s) => {
      const type = (s.getAttribute('type') ?? '').toLowerCase();
      // Los gestores de consentimiento bloquean scripts cambiando su tipo (text/plain, data-cookieconsent…).
      return !type || type === 'text/javascript' || type === 'module' || type === 'application/javascript';
    })
    .filter((s) => !s.hasAttribute('data-cookieconsent') && !s.hasAttribute('data-category') && !s.hasAttribute('data-cookiecategory'))
    .map((s) => `${s.getAttribute('src') ?? ''}\n${s.textContent}`)
    .join('\n');
  for (const [re, label] of TRACKERS) if (re.test(scriptBlob)) trackersBeforeConsent.push(label);

  // ----- textos legales (por el texto o la dirección del enlace) -----
  const legalHay = links.map((l) => fold(`${l.text} ${l.href}`)).join(' | ');
  const legal = {
    aviso: /aviso[- ]legal|legal[- ]notice|informacion[- ]legal/.test(legalHay),
    privacidad: /privacidad|privacy|proteccion[- ]de[- ]datos/.test(legalHay),
    cookies: /politica[- ]de[- ]cookies|cookies?[- ]policy|\/cookies/.test(legalHay),
    accesibilidad: /accesibilidad|accessibility/.test(legalHay),
    condiciones: /condiciones|terminos|terms/.test(legalHay),
  };

  const body = root.querySelector('body');
  const words = text(body).split(' ').filter((w) => w.length > 1).length;
  const generator = meta('generator');
  const metaVersionHints = [generator, ...root.querySelectorAll('link[href*="ver="], script[src*="ver="]').slice(0, 30).map((x) => x.getAttribute('href') ?? x.getAttribute('src') ?? '')].filter(
    (v): v is string => Boolean(v),
  );

  return {
    url: pageUrl,
    title: text(root.querySelector('head title') ?? root.querySelector('title')) || null,
    description: meta('description'),
    robots: meta('robots'),
    canonical: abs(root.querySelector('link[rel="canonical" i]')?.getAttribute('href')),
    lang: root.querySelector('html')?.getAttribute('lang')?.trim() || null,
    viewport: Boolean(meta('viewport')),
    h1: root.querySelectorAll('h1').map(text).filter(Boolean),
    imgs,
    links,
    forms,
    scripts,
    styles,
    jsonldTypes: [...new Set(jsonldTypes)],
    productOffers,
    og: { title: Boolean(prop('og:title')), image: Boolean(prop('og:image')) },
    generator,
    mixed: [...new Set(mixed)],
    cookieBanner,
    trackersBeforeConsent,
    legal,
    emptyLinks: root.querySelectorAll('a[href]').filter((a) => !text(a) && !a.getAttribute('aria-label') && !a.getAttribute('title') && !a.querySelector('img[alt]:not([alt=""])')).length,
    emptyButtons: root.querySelectorAll('button').filter((b) => !text(b) && !b.getAttribute('aria-label') && !b.getAttribute('title')).length,
    words,
    metaVersionHints,
  };
}
