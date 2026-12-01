/**
 * Recoge lo que Pulso necesita de una web, como lo vería un visitante o un buscador.
 * Comprobaciones pasivas: nada de ataques, formularios ni contraseñas. Los ficheros sensibles
 * solo se buscan en webs cuyo dueño lo ha autorizado.
 *
 * Seguridad: cada petición (y cada redirección) pasa el filtro de red interna, con tiempo y
 * tamaño máximos. Del contenido solo se queda lo que extrae `parsePage`; el HTML no se guarda.
 */
import { promises as dns } from 'node:dns';
import { connect as tlsConnect } from 'node:tls';
import { registrableDomain } from '@nodaria/connect-shared';
import { assertPublicUrl } from '../ops/monitors.js';
import type { PageSnap, Snapshot } from './analyze.js';
import { parsePage, type ParsedPage } from './parse.js';

export const UA = 'NodariaPulso/1.0 (+https://nodariatech.es/pulso)';

export type ScanMode = 'full' | 'standard' | 'quick';
export interface CollectOptions {
  mode: ScanMode;
  allowPrivate: boolean;
  isShop: boolean;
  authorized: boolean;
  verifactuReady: boolean | null;
  maxPages?: number;
  pagespeed?: { enabled: boolean; key?: string };
  safeBrowsingKey?: string;
  rdap?: boolean;
  deadlineMs?: number;
}
export interface Unchecked {
  what: string;
  why: string;
}

interface FetchResult extends PageSnap {
  body: Buffer;
  contentType: string;
}

export async function safeFetch(
  url: string,
  o: { allowPrivate: boolean; method?: 'GET' | 'HEAD'; maxBytes?: number; timeoutMs?: number; follow?: boolean },
): Promise<FetchResult> {
  const max = o.maxBytes ?? 1_500_000;
  const redirects: string[] = [];
  let current = url;
  const t0 = performance.now();
  for (let hop = 0; hop < 6; hop++) {
    await assertPublicUrl(current, o.allowPrivate);
    const tReq = performance.now();
    const res = await fetch(current, {
      method: o.method ?? 'GET',
      redirect: 'manual',
      headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'accept-language': 'es-ES,es;q=0.9' },
      signal: AbortSignal.timeout(o.timeoutMs ?? 12_000),
    });
    const ttfbMs = Math.round(performance.now() - tReq);
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc && o.follow !== false) {
      await res.body?.cancel().catch(() => {});
      current = new URL(loc, current).href;
      redirects.push(current);
      continue;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (res.body && o.method !== 'HEAD') {
      const reader = res.body.getReader();
      while (size < max) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        size += value.length;
      }
      await reader.cancel().catch(() => {});
    }
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      if (k !== 'set-cookie') headers[k.toLowerCase()] = v;
    });
    return {
      url: current,
      status: res.status,
      headers,
      setCookies: res.headers.getSetCookie?.() ?? [],
      ms: Math.round(performance.now() - t0),
      ttfbMs,
      bytes: size,
      redirects,
      body: Buffer.concat(chunks),
      contentType: (res.headers.get('content-type') ?? '').toLowerCase(),
    };
  }
  throw new Error('Demasiadas redirecciones');
}

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]);
      }
    }),
  );
  return out;
}

function tlsInfo(host: string, port: number): Promise<Snapshot['tls']> {
  return new Promise((resolve) => {
    const sock = tlsConnect({ host, port, servername: host, timeout: 8000, rejectUnauthorized: false }, () => {
      const c = sock.getPeerCertificate();
      const r = {
        authorized: sock.authorized,
        error: sock.authorizationError ? String(sock.authorizationError) : null,
        validTo: c?.valid_to ? new Date(c.valid_to).toISOString() : null,
        issuer: ((c?.issuer?.O ?? c?.issuer?.CN) as string | undefined) ?? null,
        protocol: sock.getProtocol(),
      };
      sock.end();
      resolve(r);
    });
    sock.on('timeout', () => {
      sock.destroy();
      resolve(null);
    });
    sock.on('error', () => resolve(null));
  });
}

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T | null> =>
  Promise.race([p.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), ms))]);

const DKIM_SELECTORS = ['default', 'google', 'selector1', 'selector2', 'k1', 'mail', 'dkim', 's1', 's2', 'smtp', 'ionos', 'zoho', 'mxvault'];
async function mailDns(domain: string): Promise<Snapshot['dns']> {
  const txt = async (name: string) => ((await withTimeout(dns.resolveTxt(name), 5000)) ?? []).map((r) => r.join(''));
  const mx = ((await withTimeout(dns.resolveMx(domain), 5000)) ?? []).length > 0;
  const spf = (await txt(domain)).find((t) => /^v=spf1/i.test(t)) ?? null;
  const dmarc = (await txt(`_dmarc.${domain}`)).find((t) => /^v=DMARC1/i.test(t)) ?? null;
  const dkim = await Promise.all(DKIM_SELECTORS.map(async (s) => ((await txt(`${s}._domainkey.${domain}`)).some((t) => /p=/.test(t)) ? s : null)));
  return { mx, spf, dmarc, dkimSelectors: dkim.filter((s): s is string => Boolean(s)) };
}

async function rdapExpiry(domain: string): Promise<string | null> {
  const res = await fetch(`https://rdap.org/domain/${encodeURIComponent(domain)}`, { headers: { accept: 'application/rdap+json', 'user-agent': UA }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) return null;
  const j = (await res.json()) as { events?: { eventAction: string; eventDate: string }[] };
  return j.events?.find((e) => e.eventAction === 'expiration')?.eventDate ?? null;
}

/** Firmas que distinguen un fichero real de una página de «no encontrado» que responde 200. */
const EXPOSED: [string, (b: Buffer, type: string) => boolean][] = [
  ['/.env', (b, t) => !t.includes('html') && /^\s*[A-Z][A-Z0-9_]{2,}\s*=/m.test(b.toString('utf8'))],
  ['/.git/HEAD', (b) => /^ref: refs\//.test(b.toString('utf8'))],
  ['/.git/config', (b) => /\[core\]/.test(b.toString('utf8'))],
  ['/wp-config.php.bak', (b) => /DB_(PASSWORD|NAME|USER)/.test(b.toString('utf8'))],
  ['/wp-config.php~', (b) => /DB_(PASSWORD|NAME|USER)/.test(b.toString('utf8'))],
  ['/backup.zip', (b) => b.subarray(0, 4).toString('binary') === 'PK\x03\x04'],
  ['/backup.sql', (b) => /(CREATE TABLE|INSERT INTO|MySQL dump|PostgreSQL database dump)/i.test(b.toString('utf8'))],
  ['/dump.sql', (b) => /(CREATE TABLE|INSERT INTO|MySQL dump|PostgreSQL database dump)/i.test(b.toString('utf8'))],
  ['/database.sql', (b) => /(CREATE TABLE|INSERT INTO|MySQL dump|PostgreSQL database dump)/i.test(b.toString('utf8'))],
  ['/phpinfo.php', (b) => /<title>\s*phpinfo\(\)/i.test(b.toString('utf8'))],
  ['/.DS_Store', (b) => b.subarray(4, 8).toString('binary') === 'Bud1'],
  ['/server-status', (b) => /Apache Server Status/i.test(b.toString('utf8'))],
];

const SKIP_EXT = /\.(jpe?g|png|gif|webp|avif|svg|pdf|zip|mp4|mp3|webm|ico|css|js|xml|json|txt|woff2?)(\?|$)/i;
const SKIP_PATH = /(add-to-cart|carrito|cart|checkout|mi-cuenta|my-account|login|wp-admin|wp-login|logout|\?s=|\/feed\/?$|replytocom|orderby=)/i;

export async function collect(siteUrl: string, o: CollectOptions): Promise<{ snapshot: Snapshot; unchecked: Unchecked[]; metrics: Record<string, unknown> }> {
  const started = Date.now();
  const deadline = started + (o.deadlineMs ?? (o.mode === 'quick' ? 25_000 : 150_000));
  const left = () => deadline - Date.now();
  const unchecked: Unchecked[] = [];
  const u = new URL(siteUrl);
  const origin = u.origin;
  const isIp = /^[\d.]+$|:/.test(u.hostname) || !u.hostname.includes('.');
  const f = (url: string, extra: Partial<Parameters<typeof safeFetch>[1]> = {}) => safeFetch(url, { allowPrivate: o.allowPrivate, ...extra });

  const snapshot: Snapshot = {
    site: { url: siteUrl, host: u.host, isShop: o.isShop, authorized: o.authorized, verifactuReady: o.verifactuReady },
    home: null,
    homeError: null,
    pages: [],
    httpRedirect: null,
    tls: null,
    dns: null,
    domain: null,
    exposed: null,
    robots: null,
    sitemap: null,
    llms: null,
    links: null,
    images: null,
    assets: null,
    pagespeed: null,
    safeBrowsing: null,
  };

  // ---------- portada ----------
  let homeRes: FetchResult;
  try {
    homeRes = await f(siteUrl);
  } catch (err) {
    const e = err as Error & { cause?: { code?: string } };
    snapshot.homeError = e.message === 'Dirección interna bloqueada' ? e.message : e.name === 'TimeoutError' ? 'La web no responde en 12 s' : (e.cause?.code ?? e.message);
    return { snapshot, unchecked: [{ what: 'Toda la web', why: `No se pudo abrir: ${snapshot.homeError}` }], metrics: { ms: Date.now() - started } };
  }
  const { body: homeBody, contentType: _ct, ...home } = homeRes;
  snapshot.home = home;
  if (homeRes.status >= 400) snapshot.homeError = `La portada responde ${homeRes.status}`;
  const homeHtml = homeBody.toString('utf8');
  const finalUrl = homeRes.url;
  snapshot.pages.push(parsePage(homeHtml, finalUrl));

  // ---------- en paralelo: TLS, http→https, DNS, robots, sitemap, llms ----------
  const host = new URL(finalUrl).hostname;
  const domain = registrableDomain(host);
  const jobs: Promise<unknown>[] = [];
  if (finalUrl.startsWith('https://')) jobs.push(tlsInfo(host, Number(new URL(finalUrl).port) || 443).then((t) => (snapshot.tls = t)));
  if (siteUrl.startsWith('https://') && !isIp) {
    jobs.push(
      f(`http://${u.host}/`, { follow: false, method: 'GET', maxBytes: 2048, timeoutMs: 6000 })
        .then((r) => (snapshot.httpRedirect = { to: r.status >= 300 && r.status < 400 ? (r.headers.location ? new URL(r.headers.location, `http://${u.host}/`).href : null) : null, error: null }))
        .catch((e: Error) => (snapshot.httpRedirect = { to: null, error: e.message })),
    );
  }
  if (!isIp) jobs.push(mailDns(domain).then((d) => (snapshot.dns = d)).catch(() => unchecked.push({ what: 'Correo (SPF, DKIM, DMARC)', why: 'No se pudo consultar el DNS' })));
  else unchecked.push({ what: 'Correo y dominio', why: 'La web se vigila por IP, sin dominio' });
  jobs.push(
    f(`${origin}/robots.txt`, { maxBytes: 64_000, timeoutMs: 6000 })
      .then((r) => (snapshot.robots = { status: r.status, body: r.contentType.includes('html') ? '' : r.body.toString('utf8') }))
      .catch(() => (snapshot.robots = null)),
  );
  jobs.push(
    f(`${origin}/llms.txt`, { maxBytes: 32_000, timeoutMs: 6000 })
      .then((r) => (snapshot.llms = { status: r.status === 200 && !r.contentType.includes('html') ? 200 : r.status === 200 ? 404 : r.status }))
      .catch(() => (snapshot.llms = null)),
  );
  if (o.rdap !== false && o.mode !== 'quick' && !isIp) {
    jobs.push(rdapExpiry(domain).then((d) => (snapshot.domain = { expires: d })).catch(() => (snapshot.domain = { expires: null })));
  }
  if (o.safeBrowsingKey) {
    jobs.push(
      fetch(`https://safebrowsing.googleapis.com/v4/threatMatches:find?key=${encodeURIComponent(o.safeBrowsingKey)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client: { clientId: 'nodaria-pulso', clientVersion: '1.0' },
          threatInfo: { threatTypes: ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE'], platformTypes: ['ANY_PLATFORM'], threatEntryTypes: ['URL'], threatEntries: [{ url: finalUrl }] },
        }),
        signal: AbortSignal.timeout(8000),
      })
        .then((r) => r.json() as Promise<{ matches?: { threatType: string }[] }>)
        .then((j) => (snapshot.safeBrowsing = { listed: Boolean(j.matches?.length), threats: [...new Set((j.matches ?? []).map((m) => m.threatType))] }))
        .catch(() => unchecked.push({ what: 'Listas negras de Google', why: 'Safe Browsing no respondió' })),
    );
  } else unchecked.push({ what: 'Listas negras de Google', why: 'Falta la clave de Safe Browsing en la configuración' });
  await Promise.all(jobs);
  if (snapshot.domain && !snapshot.domain.expires) unchecked.push({ what: 'Caducidad del dominio', why: `El registro de .${domain.split('.').pop()} no la publica (se puede indicar a mano)` });

  // ---------- sitemap ----------
  const sitemapUrls: string[] = [];
  {
    const declared = (snapshot.robots?.body.match(/^\s*sitemap:\s*(\S+)/gim) ?? []).map((l) => l.replace(/^\s*sitemap:\s*/i, '').trim());
    const candidates = [...declared, `${origin}/sitemap.xml`, `${origin}/sitemap_index.xml`, `${origin}/wp-sitemap.xml`];
    for (const c of [...new Set(candidates)].slice(0, 4)) {
      try {
        const r = await f(c, { maxBytes: 2_000_000, timeoutMs: 8000 });
        const xml = r.body.toString('utf8');
        if (r.status !== 200 || !/<(urlset|sitemapindex)/i.test(xml)) continue;
        const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1].replace(/&amp;/g, '&'));
        if (/<sitemapindex/i.test(xml)) {
          for (const child of locs.slice(0, 3)) {
            const cr = await f(child, { maxBytes: 2_000_000, timeoutMs: 8000 }).catch(() => null);
            if (cr?.status === 200) sitemapUrls.push(...[...cr.body.toString('utf8').matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1].replace(/&amp;/g, '&')));
          }
        } else sitemapUrls.push(...locs);
        snapshot.sitemap = { url: c, count: sitemapUrls.length };
        break;
      } catch {
        /* siguiente candidato */
      }
    }
  }

  // ---------- ficheros sensibles (solo con autorización) ----------
  if (o.authorized && o.mode === 'full') {
    snapshot.exposed = await pool(EXPOSED, 4, async ([path, sig]) => {
      try {
        const r = await f(`${origin}${path}`, { maxBytes: 4096, timeoutMs: 6000, follow: false });
        return { path, found: r.status === 200 && sig(r.body, r.contentType) };
      } catch {
        return { path, found: false };
      }
    });
  } else unchecked.push({ what: 'Ficheros sensibles a la vista', why: o.authorized ? 'Solo en el análisis completo' : 'Falta la autorización del cliente para comprobaciones de seguridad' });

  // ---------- rastreo de páginas ----------
  const maxPages = o.maxPages ?? (o.mode === 'full' ? 25 : o.mode === 'standard' ? 12 : 1);
  const crawled = new Set([finalUrl.replace(/\/$/, '')]);
  if (maxPages > 1) {
    const sameHost = (x: string) => {
      try {
        return new URL(x).host === new URL(finalUrl).host;
      } catch {
        return false;
      }
    };
    const fromHome = snapshot.pages[0].links.filter((l) => l.internal).map((l) => l.href);
    const product = sitemapUrls.filter((x) => /\/(producto|product|p|tienda|shop|articulo)\//i.test(x)).slice(0, 4);
    const queue = [...new Set([...product, ...fromHome, ...sitemapUrls])]
      .filter((x) => sameHost(x) && !SKIP_EXT.test(x) && !SKIP_PATH.test(x))
      .map((x) => x.replace(/\/$/, ''))
      .filter((x) => !crawled.has(x))
      .slice(0, maxPages - 1);
    const results = await pool(queue, 4, async (url) => {
      if (left() < 8000) return null;
      try {
        const r = await f(url, { maxBytes: 1_200_000, timeoutMs: 10_000 });
        crawled.add(url);
        if (r.status >= 400 || !r.contentType.includes('html')) return { url, status: r.status, page: null as ParsedPage | null };
        return { url, status: r.status, page: parsePage(r.body.toString('utf8'), r.url) };
      } catch {
        return { url, status: null, page: null };
      }
    });
    for (const r of results) if (r?.page) snapshot.pages.push(r.page);
    snapshot.links = results.filter((r): r is NonNullable<typeof r> => Boolean(r)).map((r) => ({ url: r.url, status: r.status, from: finalUrl }));
  }

  // ---------- enlaces rotos (además de las páginas ya abiertas) ----------
  if (o.mode !== 'quick' && left() > 10_000) {
    const known = new Set((snapshot.links ?? []).map((l) => l.url));
    const internal = [...new Set(snapshot.pages.flatMap((p) => p.links.filter((l) => l.internal).map((l) => l.href.replace(/\/$/, ''))))].filter((x) => !crawled.has(x) && !known.has(x) && !SKIP_PATH.test(x)).slice(0, 40);
    const external = [...new Set(snapshot.pages.flatMap((p) => p.links.filter((l) => !l.internal).map((l) => l.href)))].slice(0, 15);
    const check = async (url: string, isExternal: boolean) => {
      if (left() < 4000) return null;
      try {
        let r = await f(url, { method: 'HEAD', timeoutMs: 7000 });
        if (r.status === 405 || r.status === 501) r = await f(url, { maxBytes: 1024, timeoutMs: 7000 });
        // Muchas webs ajenas rechazan a los robots (403/429): no se cuenta como enlace roto.
        const status = isExternal && (r.status === 403 || r.status === 429 || r.status === 999) ? 200 : r.status;
        return { url, status, from: finalUrl };
      } catch (err) {
        return isExternal && (err as Error).message === 'Dirección interna bloqueada' ? null : { url, status: null, from: finalUrl };
      }
    };
    const checked = [...(await pool(internal, 6, (x) => check(x, false))), ...(await pool(external, 4, (x) => check(x, true)))].filter((x): x is NonNullable<typeof x> => Boolean(x));
    snapshot.links = [...(snapshot.links ?? []), ...checked];
  }

  // ---------- peso de imágenes y caché de ficheros ----------
  const imgUrls = [...new Set(snapshot.pages.slice(0, 2).flatMap((p) => p.imgs.map((i) => i.src)).filter((x) => /^https?:/.test(x)))].slice(0, o.mode === 'quick' ? 8 : 15);
  snapshot.images = await pool(imgUrls, 5, async (url) => {
    if (left() < 3000) return { url, bytes: null };
    try {
      const h = await f(url, { method: 'HEAD', timeoutMs: 6000 });
      const len = Number(h.headers['content-length']);
      if (len > 0) return { url, bytes: len };
      const g = await f(url, { maxBytes: 4_000_000, timeoutMs: 8000 });
      return { url, bytes: g.bytes };
    } catch {
      return { url, bytes: null };
    }
  });
  const assetUrls = [...snapshot.pages[0].styles, ...snapshot.pages[0].scripts].filter((x) => /^https?:/.test(x)).slice(0, 8);
  snapshot.assets = await pool(assetUrls, 4, async (url) => {
    try {
      const r = await f(url, { method: 'HEAD', timeoutMs: 6000 });
      return { url, cache: r.headers['cache-control'] ?? null, encoding: r.headers['content-encoding'] ?? null };
    } catch {
      return { url, cache: null, encoding: null };
    }
  });

  // ---------- PageSpeed (Google) ----------
  if (o.pagespeed?.enabled && o.mode !== 'quick' && !isIp && left() > 20_000) {
    try {
      const q = new URLSearchParams({ url: finalUrl, strategy: 'mobile', category: 'performance' });
      if (o.pagespeed.key) q.set('key', o.pagespeed.key);
      const r = await fetch(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${q}`, { signal: AbortSignal.timeout(Math.min(left() - 5000, 60_000)) });
      if (r.ok) {
        const j = (await r.json()) as { lighthouseResult?: { categories?: { performance?: { score?: number } }; audits?: Record<string, { numericValue?: number }> } };
        const lh = j.lighthouseResult;
        const score = lh?.categories?.performance?.score;
        if (typeof score === 'number') {
          snapshot.pagespeed = {
            score: Math.round(score * 100),
            lcpMs: lh?.audits?.['largest-contentful-paint']?.numericValue ?? null,
            cls: lh?.audits?.['cumulative-layout-shift']?.numericValue ?? null,
            tbtMs: lh?.audits?.['total-blocking-time']?.numericValue ?? null,
          };
        }
      } else unchecked.push({ what: 'Velocidad según Google (PageSpeed)', why: `Google respondió ${r.status}` });
    } catch {
      unchecked.push({ what: 'Velocidad según Google (PageSpeed)', why: 'Google tardó demasiado en responder' });
    }
  } else if (o.mode !== 'quick') unchecked.push({ what: 'Velocidad según Google (PageSpeed)', why: isIp ? 'La web se vigila por IP' : o.pagespeed?.enabled ? 'No dio tiempo' : 'Desactivado en la configuración' });

  return {
    snapshot,
    unchecked,
    metrics: {
      ms: Date.now() - started,
      pages: snapshot.pages.length,
      ttfb_ms: home.ttfbMs,
      html_bytes: home.bytes,
      images_bytes: (snapshot.images ?? []).reduce((a, i) => a + (i.bytes ?? 0), 0),
      links_checked: snapshot.links?.length ?? 0,
      sitemap_urls: sitemapUrls.length,
      pagespeed: snapshot.pagespeed?.score ?? null,
      lcp_ms: snapshot.pagespeed?.lcpMs ?? null,
    },
  };
}
