/**
 * Las comprobaciones de Pulso. Funciones puras: reciben lo observado (Snapshot) y devuelven
 * hallazgos explicados para el dueño del negocio (qué pasa, qué riesgo tiene, cómo se arregla).
 */
import type { Finding, Pillar } from '@nodaria/connect-shared';
import type { ParsedPage } from './parse.js';

export interface PageSnap {
  url: string;
  status: number;
  headers: Record<string, string>;
  setCookies: string[];
  ms: number;
  ttfbMs: number;
  bytes: number;
  redirects: string[];
}

export interface Snapshot {
  site: { url: string; host: string; isShop: boolean; authorized: boolean; verifactuReady: boolean | null };
  home: PageSnap | null;
  homeError: string | null;
  pages: ParsedPage[];
  httpRedirect: { to: string | null; error: string | null } | null;
  tls: { authorized: boolean; error: string | null; validTo: string | null; issuer: string | null; protocol: string | null } | null;
  dns: { mx: boolean; spf: string | null; dmarc: string | null; dkimSelectors: string[] } | null;
  domain: { expires: string | null } | null;
  exposed: { path: string; found: boolean }[] | null;
  robots: { status: number; body: string } | null;
  sitemap: { url: string | null; count: number } | null;
  llms: { status: number } | null;
  links: { url: string; status: number | null; from: string }[] | null;
  images: { url: string; bytes: number | null }[] | null;
  assets: { url: string; cache: string | null; encoding: string | null }[] | null;
  pagespeed: { score: number; lcpMs: number | null; cls: number | null; tbtMs: number | null } | null;
  safeBrowsing: { listed: boolean; threats: string[] } | null;
  now?: number;
}

type Add = (f: Omit<Finding, 'pillar'>) => void;
const collector = (pillar: Pillar, out: Finding[]): Add => (f) => out.push({ pillar, ...f });
const kb = (b: number) => (b >= 1_048_576 ? `${(b / 1_048_576).toFixed(1).replace('.', ',')} MB` : `${Math.round(b / 1024)} KB`);
const sec = (ms: number) => `${(ms / 1000).toFixed(1).replace('.', ',')} s`;
const days = (iso: string, now: number) => Math.floor((new Date(iso).getTime() - now) / 86_400_000);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const fecha = (iso: string) => new Date(iso).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });

/** Versiones mínimas que siguen recibiendo correcciones de seguridad (revisar con cada lanzamiento). */
export const CMS_MIN: Record<string, string> = { WordPress: '6.8', PrestaShop: '8.1', Joomla: '5.0', Drupal: '10.4', WooCommerce: '9.0', Magento: '2.4.7' };
export const cmpVersion = (a: string, b: string) => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
};
export function detectCms(hints: string[], html = ''): { name: string; version: string | null } | null {
  for (const h of hints) {
    const m = h.match(/(WordPress|PrestaShop|Joomla!?|Drupal|WooCommerce|Magento)\s*v?([\d.]+)?/i);
    if (m) {
      const canon: Record<string, string> = { wordpress: 'WordPress', prestashop: 'PrestaShop', joomla: 'Joomla', drupal: 'Drupal', woocommerce: 'WooCommerce', magento: 'Magento' };
      const version = m[2]?.replace(/\.$/, '') || null;
      return { name: canon[m[1].replace('!', '').toLowerCase()], version };
    }
  }
  if (/wp-content\//.test(html)) return { name: 'WordPress', version: null };
  return null;
}

const EXPOSED_LABEL: Record<string, string> = {
  '/.env': 'el fichero .env (contraseñas y claves de la web)',
  '/.git/HEAD': 'la carpeta .git (todo el código fuente)',
  '/.git/config': 'la configuración de .git',
  '/wp-config.php.bak': 'una copia de wp-config.php (la contraseña de la base de datos)',
  '/wp-config.php~': 'una copia de wp-config.php',
  '/backup.zip': 'una copia de seguridad (backup.zip)',
  '/backup.sql': 'una copia de la base de datos (backup.sql)',
  '/dump.sql': 'una copia de la base de datos (dump.sql)',
  '/database.sql': 'una copia de la base de datos (database.sql)',
  '/phpinfo.php': 'la página phpinfo (detalles internos del servidor)',
  '/.DS_Store': 'un índice de carpetas (.DS_Store)',
  '/server-status': 'el estado interno de Apache',
};

// =====================================================================
// Seguridad
// =====================================================================
export function securityFindings(s: Snapshot): Finding[] {
  const out: Finding[] = [];
  const add = collector('seguridad', out);
  const now = s.now ?? Date.now();
  const https = s.site.url.startsWith('https://');
  const h = s.home?.headers ?? {};

  // Lista negra
  if (s.safeBrowsing?.listed) {
    add({
      key: 'sec.blacklist',
      severity: 'critica',
      title: 'Google avisa a tus clientes de que tu web es peligrosa',
      risk: 'Chrome y Google muestran una pantalla roja antes de entrar: casi nadie sigue, y las ventas caen a cero.',
      fix: 'Limpiar la web, cerrar el agujero por el que entraron y pedir a Google que la revise.',
      evidence: s.safeBrowsing.threats.join(', ') || null,
      impact: 5,
      effort: 4,
    });
  }

  // Ficheros sensibles a la vista
  for (const e of s.exposed ?? []) {
    if (!e.found) continue;
    add({
      key: `sec.exposed.${e.path.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '')}`,
      severity: 'critica',
      title: `Cualquiera puede descargar ${EXPOSED_LABEL[e.path] ?? e.path}`,
      risk: 'Con ese fichero, un atacante puede entrar en tu base de datos, tu correo o tus pagos.',
      fix: 'Borrarlo del servidor, bloquear ese tipo de ficheros y cambiar todas las contraseñas que contenga.',
      evidence: e.path,
      impact: 5,
      effort: 1,
    });
  }
  if (s.exposed && !s.exposed.some((e) => e.found)) {
    add({ key: 'sec.exposed', severity: 'ok', title: 'No hay ficheros sensibles a la vista', risk: 'Revisadas copias de seguridad, .env, .git y similares.', fix: '—' });
  }

  // Certificado
  if (https) {
    if (!s.tls) {
      // no se pudo conectar: lo cubre el aviso de web caída
    } else if (!s.tls.authorized) {
      add({
        key: 'sec.tls.invalid',
        severity: 'critica',
        title: 'El navegador dice «no seguro» al entrar en tu web',
        risk: 'El certificado no es válido: la mayoría de visitantes se van, y Google la penaliza.',
        fix: 'Instalar bien el certificado (Let’s Encrypt es gratis) y dejar la renovación automática.',
        evidence: s.tls.error,
        impact: 5,
        effort: 2,
      });
    } else if (s.tls.validTo) {
      const d = days(s.tls.validTo, now);
      if (d < 0) {
        add({ key: 'sec.tls.expired', severity: 'critica', title: 'El certificado de seguridad ha caducado', risk: 'El navegador bloquea la entrada con un aviso de peligro.', fix: 'Renovarlo ya y automatizar la renovación.', evidence: `Caducó el ${fecha(s.tls.validTo)}`, impact: 5, effort: 1 });
      } else if (d < 7) {
        add({ key: 'sec.tls.expiring', severity: 'alta', title: `El certificado caduca en ${plural(d, 'día', 'días')}`, risk: 'Si no se renueva a tiempo, la web mostrará «no seguro».', fix: 'Renovarlo y comprobar que la renovación automática funciona.', evidence: fecha(s.tls.validTo), impact: 4, effort: 1 });
      } else if (d < 21) {
        add({ key: 'sec.tls.expiring', severity: 'media', title: `El certificado caduca en ${d} días`, risk: 'Normalmente se renueva solo; conviene confirmarlo.', fix: 'Comprobar la renovación automática (certbot renew --dry-run).', evidence: fecha(s.tls.validTo), impact: 3, effort: 1 });
      } else {
        add({ key: 'sec.tls', severity: 'ok', title: 'Certificado de seguridad válido', risk: `Válido hasta el ${fecha(s.tls.validTo)}${s.tls.issuer ? ` (${s.tls.issuer})` : ''}.`, fix: '—' });
      }
      if (s.tls.protocol && /TLSv1(\.0|\.1)?$/.test(s.tls.protocol)) {
        add({ key: 'sec.tls.protocol', severity: 'media', title: 'El servidor usa un cifrado antiguo', risk: `Usa ${s.tls.protocol}, que los navegadores modernos consideran inseguro.`, fix: 'Activar solo TLS 1.2 y 1.3 en el servidor.', evidence: s.tls.protocol, impact: 3, effort: 1 });
      }
    }
  }

  // HTTPS
  if (!https) {
    add({
      key: 'sec.https.none',
      severity: 'alta',
      title: 'Tu web no usa conexión segura (https)',
      risk: 'Lo que escriben tus clientes (formularios, datos de pedido) viaja sin cifrar y el navegador marca la web como «no segura».',
      fix: 'Instalar un certificado gratuito y redirigir todo a https.',
      impact: 5,
      effort: 2,
    });
  } else if (s.httpRedirect && !s.httpRedirect.error && !(s.httpRedirect.to ?? '').startsWith('https://')) {
    add({
      key: 'sec.https.redirect',
      severity: 'alta',
      title: 'Si alguien escribe tu web sin «https», entra sin cifrar',
      risk: 'La versión http sigue abierta: los datos pueden viajar sin protección y Google ve dos webs duplicadas.',
      fix: 'Redirigir siempre http a https desde el servidor.',
      evidence: s.httpRedirect.to ? `http → ${s.httpRedirect.to}` : 'http responde sin redirigir',
      impact: 4,
      effort: 1,
    });
  }
  const insecureForms = s.pages.flatMap((p) => p.forms.filter((f) => f.action?.startsWith('http://') && (f.hasPassword || f.inputs > 0)).map((f) => f.action!));
  if (insecureForms.length) {
    add({ key: 'sec.https.forms', severity: 'alta', title: 'Hay formularios que envían los datos sin cifrar', risk: 'Lo que escribe el cliente (nombre, teléfono, contraseña) se puede leer por el camino.', fix: 'Hacer que todos los formularios envíen a https.', evidence: [...new Set(insecureForms)].slice(0, 3).join(', '), impact: 4, effort: 1 });
  }
  const mixed = [...new Set(s.pages.flatMap((p) => p.mixed))];
  if (mixed.length) {
    const scripts = mixed.filter((m) => /\.js(\?|$)/.test(m));
    add({
      key: 'sec.mixed',
      severity: scripts.length ? 'alta' : 'media',
      title: `${plural(mixed.length, 'recurso se carga', 'recursos se cargan')} sin cifrar dentro de páginas seguras`,
      risk: scripts.length ? 'Un script cargado por http puede ser alterado por el camino y robar datos.' : 'El navegador muestra la web como «no del todo segura» y puede bloquear imágenes.',
      fix: 'Cambiar esas direcciones a https.',
      evidence: mixed.slice(0, 3).join(', '),
      impact: 3,
      effort: 1,
    });
  }

  // CMS y versiones
  const hints = s.pages.flatMap((p) => p.metaVersionHints);
  const cms = detectCms(hints);
  if (cms?.version && CMS_MIN[cms.name] && cmpVersion(cms.version, CMS_MIN[cms.name]) < 0) {
    add({
      key: `sec.cms.${cms.name.toLowerCase()}`,
      severity: 'alta',
      title: `Tu web usa una versión antigua de ${cms.name} (${cms.version})`,
      risk: 'Las versiones antiguas tienen fallos de seguridad públicos que se aprovechan de forma automática.',
      fix: `Hacer copia, actualizar ${cms.name} y sus plugins, y comprobar que todo sigue funcionando.`,
      evidence: `${cms.name} ${cms.version} (mínimo recomendado ${CMS_MIN[cms.name]})`,
      impact: 5,
      effort: 3,
    });
  }
  if (cms?.version) {
    add({ key: 'sec.version.cms', severity: 'leve', title: `La web dice qué versión de ${cms.name} usa`, risk: 'Facilita a un atacante saber qué fallos probar.', fix: 'Ocultar la versión (meta «generator» y parámetros ?ver=).', evidence: `${cms.name} ${cms.version}`, impact: 1, effort: 1 });
  }
  const server = [h['server'], h['x-powered-by']].filter((v) => v && /\d/.test(v));
  if (server.length) {
    add({ key: 'sec.version.server', severity: 'leve', title: 'El servidor anuncia qué programas y versiones usa', risk: 'Da pistas a un atacante sobre qué fallos probar.', fix: 'Ocultar las versiones en la configuración del servidor (server_tokens off, expose_php Off).', evidence: server.join(' · '), impact: 1, effort: 1 });
  }

  // Cabeceras de seguridad
  if (s.home && https) {
    const missing: string[] = [];
    if (!h['strict-transport-security']) missing.push('HSTS');
    const csp = h['content-security-policy'] ?? '';
    if (!h['x-frame-options'] && !/frame-ancestors/.test(csp)) missing.push('protección contra marcos (X-Frame-Options)');
    if (!csp) missing.push('CSP');
    const minor: string[] = [];
    if (!h['x-content-type-options']) minor.push('X-Content-Type-Options');
    if (!h['referrer-policy']) minor.push('Referrer-Policy');
    if (missing.length) {
      add({
        key: 'sec.headers',
        severity: missing.includes('HSTS') || missing.length >= 2 ? 'media' : 'leve',
        title: 'Faltan protecciones básicas del navegador',
        risk: 'Sin ellas es más fácil suplantar tu web, meterla en otra página para engañar o forzar conexiones sin cifrar.',
        fix: 'Añadir las cabeceras de seguridad en el servidor (unos minutos en Nginx o Apache).',
        evidence: `Faltan: ${[...missing, ...minor].join(', ')}`,
        impact: 3,
        effort: 1,
      });
    } else if (minor.length) {
      add({ key: 'sec.headers', severity: 'leve', title: 'Faltan dos protecciones menores del navegador', risk: 'Pequeños refuerzos contra ataques poco comunes.', fix: 'Añadirlas en el servidor.', evidence: `Faltan: ${minor.join(', ')}`, impact: 1, effort: 1 });
    } else {
      add({ key: 'sec.headers', severity: 'ok', title: 'Protecciones del navegador activadas', risk: 'HSTS, CSP y protección contra marcos.', fix: '—' });
    }
  }

  // Cookies del servidor
  if (s.home?.setCookies.length) {
    const weak = s.home.setCookies.filter((c) => {
      const lc = c.toLowerCase();
      const name = c.split('=')[0].trim();
      const session = /sess|phpsessid|wordpress_logged|presta|laravel|connect\.sid|auth|token/i.test(name);
      return (https && !lc.includes('secure')) || (session && !lc.includes('httponly'));
    });
    if (weak.length) {
      add({ key: 'sec.cookies', severity: 'leve', title: `${plural(weak.length, 'cookie no está protegida', 'cookies no están protegidas')} como debería`, risk: 'Una cookie de sesión sin Secure o HttpOnly es más fácil de robar.', fix: 'Marcarlas con Secure, HttpOnly y SameSite en la configuración.', evidence: weak.map((c) => c.split('=')[0]).slice(0, 4).join(', '), impact: 2, effort: 1 });
    }
  }

  // Correo
  if (s.dns) {
    if (!s.dns.mx) {
      add({ key: 'sec.mail.mx', severity: 'ok', title: 'El dominio no recibe correo', risk: 'No usa correo propio, así que no hay suplantación que vigilar en el buzón.', fix: '—' });
    } else {
      const spf = s.dns.spf;
      const dmarc = s.dns.dmarc;
      const issues: string[] = [];
      if (!spf) issues.push('sin SPF');
      else if (/\+all\b/.test(spf)) issues.push('SPF que autoriza a cualquiera (+all)');
      if (!dmarc) issues.push('sin DMARC');
      if (issues.length) {
        add({
          key: 'sec.mail.auth',
          severity: 'alta',
          title: 'Cualquiera puede enviar correos haciéndose pasar por ti',
          risk: 'Tus correos acaban en spam y es fácil engañar a tus clientes con facturas o pedidos falsos en tu nombre.',
          fix: 'Configurar los registros SPF, DKIM y DMARC del dominio.',
          evidence: issues.join(' · '),
          impact: 4,
          effort: 1,
        });
      } else if (dmarc && /p=none/i.test(dmarc)) {
        add({ key: 'sec.mail.dmarc', severity: 'leve', title: 'La protección del correo solo vigila, no bloquea', risk: 'DMARC está en modo «none»: se detectan suplantaciones pero no se frenan.', fix: 'Pasar DMARC a quarantine o reject tras revisar los informes.', evidence: dmarc.slice(0, 80), impact: 2, effort: 1 });
      } else {
        add({ key: 'sec.mail.auth', severity: 'ok', title: 'El correo está protegido contra suplantación', risk: 'SPF y DMARC configurados.', fix: '—' });
      }
      if (!s.dns.dkimSelectors.length && spf && dmarc) {
        add({ key: 'sec.mail.dkim', severity: 'leve', title: 'No encuentro la firma DKIM del correo', risk: 'Sin firma, algunos proveedores tratan tus correos con más desconfianza.', fix: 'Activar DKIM en el proveedor de correo (si ya está, ignora este aviso: usa un selector poco común).', impact: 2, effort: 1 });
      }
    }
  }

  // Dominio
  if (s.domain?.expires) {
    const d = days(s.domain.expires, now);
    if (d < 15) {
      add({ key: 'sec.domain.expiring', severity: d < 0 ? 'critica' : 'alta', title: d < 0 ? 'El dominio ha caducado' : `Tu dominio caduca en ${plural(d, 'día', 'días')}`, risk: 'Si no se renueva, la web y el correo desaparecen, y otro puede quedarse el nombre.', fix: 'Renovarlo y activar la renovación automática en el registrador.', evidence: fecha(s.domain.expires), impact: 5, effort: 1 });
    } else if (d < 45) {
      add({ key: 'sec.domain.expiring', severity: 'media', title: `Tu dominio caduca en ${d} días`, risk: 'Conviene confirmar que se renueva solo.', fix: 'Activar la renovación automática.', evidence: fecha(s.domain.expires), impact: 3, effort: 1 });
    } else {
      add({ key: 'sec.domain', severity: 'ok', title: 'Dominio renovado', risk: `Caduca el ${fecha(s.domain.expires)}.`, fix: '—' });
    }
  }
  return out;
}

// =====================================================================
// Velocidad
// =====================================================================
export function performanceFindings(s: Snapshot): Finding[] {
  const out: Finding[] = [];
  const add = collector('rendimiento', out);
  if (!s.home) return out;
  const home = s.home;
  const page = s.pages[0];

  if (s.pagespeed) {
    const p = s.pagespeed;
    const lcp = p.lcpMs;
    if (p.score < 50 || (lcp && lcp > 4000)) {
      add({ key: 'perf.cwv', severity: 'alta', title: `Tu web tarda ${lcp ? sec(lcp) : 'demasiado'} en enseñarse en el móvil`, risk: 'Lo recomendable es menos de 2,5 s. Por encima, muchos visitantes se van antes de verla y Google la baja.', fix: 'Optimizar imágenes, fuentes y scripts que bloquean la carga.', evidence: `Nota de Google en móvil: ${p.score}/100`, impact: 5, effort: 3 });
    } else if (p.score < 90 || (lcp && lcp > 2500)) {
      add({ key: 'perf.cwv', severity: 'media', title: `Tu web tarda ${lcp ? sec(lcp) : 'algo más de lo recomendable'} en enseñarse en el móvil`, risk: 'Lo recomendable es menos de 2,5 s. Cada segundo de más resta ventas.', fix: 'Afinar imágenes y scripts para bajar del umbral.', evidence: `Nota de Google en móvil: ${p.score}/100`, impact: 3, effort: 2 });
    } else {
      add({ key: 'perf.cwv', severity: 'ok', title: 'Carga rápida en el móvil', risk: `Nota de Google: ${p.score}/100${lcp ? `, contenido visible en ${sec(lcp)}` : ''}.`, fix: '—' });
    }
    if (p.cls !== null && p.cls > 0.25) {
      add({ key: 'perf.cls', severity: 'media', title: 'La página «salta» mientras carga', risk: 'Los botones se mueven y el cliente pulsa donde no quería.', fix: 'Reservar el espacio de imágenes y banners (ancho y alto).', evidence: `CLS ${p.cls.toFixed(2)}`, impact: 3, effort: 2 });
    }
  }

  if (home.ttfbMs > 1500) {
    add({ key: 'perf.ttfb', severity: 'media', title: `El servidor tarda ${sec(home.ttfbMs)} en empezar a responder`, risk: 'Todo lo demás espera a eso. Suele ser un hosting lento o una web sin caché.', fix: 'Activar caché de páginas o mejorar el servidor.', evidence: `${home.ttfbMs} ms`, impact: 4, effort: 3 });
  } else if (home.ttfbMs > 800) {
    add({ key: 'perf.ttfb', severity: 'leve', title: `El servidor tarda ${sec(home.ttfbMs)} en responder`, risk: 'Es mejorable: lo ideal es menos de 0,8 s.', fix: 'Revisar la caché del servidor.', evidence: `${home.ttfbMs} ms`, impact: 2, effort: 2 });
  }

  const enc = (home.headers['content-encoding'] ?? '').toLowerCase();
  if (!/gzip|br|zstd|deflate/.test(enc) && home.bytes > 20_000) {
    add({ key: 'perf.compression', severity: 'media', title: 'La web se envía sin comprimir', risk: `La página pesa ${kb(home.bytes)}; comprimida pesaría unas 4 veces menos.`, fix: 'Activar gzip o Brotli en el servidor (una línea de configuración).', evidence: `${kb(home.bytes)} sin compresión`, impact: 3, effort: 1 });
  }

  const imgs = (s.images ?? []).filter((i) => i.bytes !== null) as { url: string; bytes: number }[];
  const heavy = imgs.filter((i) => i.bytes > 300_000);
  const total = imgs.reduce((a, i) => a + i.bytes, 0);
  if (heavy.length) {
    add({
      key: 'perf.images',
      severity: total > 3_000_000 || heavy.length >= 5 ? 'alta' : 'media',
      title: `${plural(heavy.length, 'imagen pesa', 'imágenes pesan')} demasiado (${kb(heavy.reduce((a, i) => a + i.bytes, 0))})`,
      risk: 'Son lo que más ralentiza la web en el móvil, sobre todo con datos móviles.',
      fix: 'Comprimirlas y pasarlas a WebP o AVIF con el tamaño justo.',
      evidence: heavy.slice(0, 3).map((i) => `${i.url.split('/').pop()?.slice(0, 40)} (${kb(i.bytes)})`).join(', '),
      impact: 4,
      effort: 2,
    });
  }
  if (page) {
    const noDims = page.imgs.filter((i) => !i.hasDims).length;
    if (noDims >= 3) add({ key: 'perf.dims', severity: 'leve', title: `${noDims} imágenes no tienen tamaño reservado`, risk: 'La página se recoloca al cargar.', fix: 'Indicar ancho y alto en cada imagen.', impact: 2, effort: 1 });
    if (page.imgs.length > 8 && !page.imgs.some((i) => i.lazy)) add({ key: 'perf.lazy', severity: 'leve', title: 'Todas las imágenes se cargan de golpe', risk: 'Se descargan también las que el visitante nunca llega a ver.', fix: 'Activar la carga diferida (loading="lazy").', impact: 2, effort: 1 });
    const requests = page.scripts.length + page.styles.length + page.imgs.length;
    if (requests > 90) add({ key: 'perf.weight', severity: 'leve', title: `La portada pide ${requests} ficheros`, risk: 'Muchos plugins o widgets: cada uno suma tiempo.', fix: 'Quitar plugins que no se usan y agrupar ficheros.', impact: 2, effort: 3 });
  }
  const assets = s.assets ?? [];
  const noCache = assets.filter((a) => !a.cache || !/max-age=\d{4,}|immutable/.test(a.cache));
  if (assets.length >= 3 && noCache.length / assets.length > 0.5) {
    add({ key: 'perf.cache', severity: 'leve', title: 'El navegador vuelve a descargar todo en cada visita', risk: 'Los visitantes que repiten cargan la web igual de lento.', fix: 'Configurar la caché de imágenes, estilos y scripts en el servidor.', evidence: `${noCache.length} de ${assets.length} ficheros sin caché larga`, impact: 2, effort: 1 });
  }
  if (!out.some((f) => f.severity !== 'ok') && !s.pagespeed) {
    add({ key: 'perf.basic', severity: 'ok', title: 'Respuesta rápida del servidor', risk: `Responde en ${sec(home.ttfbMs)} y envía la página comprimida.`, fix: '—' });
  }
  return out;
}

// =====================================================================
// SEO
// =====================================================================
export function seoFindings(s: Snapshot): Finding[] {
  const out: Finding[] = [];
  const add = collector('seo', out);
  const home = s.pages[0];
  if (!home) return out;
  const pages = s.pages;

  if (home.robots && /noindex/i.test(home.robots)) {
    add({ key: 'seo.noindex.home', severity: 'critica', title: 'Tu portada le dice a Google que no la muestre', risk: 'Con «noindex» la web desaparece de Google.', fix: 'Quitar la etiqueta noindex (a veces se queda tras el desarrollo).', evidence: `robots: ${home.robots}`, impact: 5, effort: 1 });
  }
  if (s.robots && s.robots.status === 200 && /user-agent:\s*\*[\s\S]*?\ndisallow:\s*\/\s*(\n|$)/i.test(s.robots.body)) {
    add({ key: 'seo.robots.block', severity: 'critica', title: 'El fichero robots.txt bloquea a Google', risk: 'Google no puede leer la web: no aparecerás en las búsquedas.', fix: 'Quitar «Disallow: /» del robots.txt.', impact: 5, effort: 1 });
  } else if (!s.robots || s.robots.status >= 400) {
    add({ key: 'seo.robots', severity: 'leve', title: 'No hay fichero robots.txt', risk: 'Google entra igualmente, pero no sabe dónde está tu mapa de páginas.', fix: 'Crear un robots.txt que apunte al sitemap.', impact: 1, effort: 1 });
  }
  if (!s.sitemap?.url) {
    add({ key: 'seo.sitemap', severity: 'media', title: 'No hay mapa de páginas (sitemap) para Google', risk: 'Google tarda más en descubrir productos y páginas nuevas.', fix: 'Generar un sitemap.xml y enviarlo a Search Console.', impact: 3, effort: 1 });
  }

  if (!home.title) {
    add({ key: 'seo.title.missing', severity: 'alta', title: 'La portada no tiene título para Google', risk: 'Es lo primero que lee Google y lo que se ve en los resultados.', fix: 'Escribir un título con lo que vendes y dónde (p. ej. «Ropa infantil en Écija | Tienda»).', impact: 5, effort: 1 });
  }
  const noTitle = pages.filter((p) => !p.title).length;
  if (noTitle > (home.title ? 0 : 1)) add({ key: 'seo.title.pages', severity: 'media', title: `${plural(noTitle, 'página no tiene', 'páginas no tienen')} título`, risk: 'Google no sabe de qué tratan.', fix: 'Poner un título único en cada página.', impact: 3, effort: 2 });
  const badLen = pages.filter((p) => p.title && (p.title.length > 65 || p.title.length < 15));
  if (badLen.length) add({ key: 'seo.title.length', severity: 'leve', title: `${plural(badLen.length, 'título es', 'títulos son')} demasiado ${badLen[0].title!.length > 65 ? 'largos' : 'cortos'}`, risk: 'Google los corta o no aprovecha el espacio para atraer el clic.', fix: 'Entre 30 y 60 caracteres, con la palabra clave al principio.', evidence: badLen[0].title!.slice(0, 80), impact: 2, effort: 1 });
  const dup = new Map<string, number>();
  for (const p of pages) if (p.title) dup.set(p.title, (dup.get(p.title) ?? 0) + 1);
  const dups = [...dup.entries()].filter(([, n]) => n > 1);
  if (dups.length) add({ key: 'seo.title.dup', severity: 'leve', title: `${plural(dups.reduce((a, [, n]) => a + n, 0), 'página comparte', 'páginas comparten')} el mismo título`, risk: 'Google no distingue cuál enseñar.', fix: 'Un título distinto por página.', evidence: dups[0][0].slice(0, 60), impact: 2, effort: 2 });

  const noDesc = pages.filter((p) => !p.description).length;
  if (noDesc) add({ key: 'seo.description', severity: noDesc === pages.length ? 'media' : 'leve', title: `${plural(noDesc, 'página no tiene', 'páginas no tienen')} descripción`, risk: 'Google se inventa el texto del resultado, y suele atraer menos clics.', fix: 'Escribir una descripción de 120–155 caracteres que invite a entrar.', impact: 3, effort: 2 });

  const noH1 = pages.filter((p) => p.h1.length === 0).length;
  if (noH1) add({ key: 'seo.h1', severity: home.h1.length === 0 ? 'media' : 'leve', title: `${plural(noH1, 'página no tiene', 'páginas no tienen')} encabezado principal (H1)`, risk: 'Google entiende peor de qué trata la página.', fix: 'Un único H1 por página con el tema principal.', impact: 2, effort: 1 });
  const manyH1 = pages.filter((p) => p.h1.length > 1).length;
  if (manyH1) add({ key: 'seo.h1.many', severity: 'leve', title: `${plural(manyH1, 'página tiene', 'páginas tienen')} varios encabezados principales`, risk: 'Diluye el tema de la página.', fix: 'Dejar un solo H1.', impact: 1, effort: 1 });

  const imgs = pages.flatMap((p) => p.imgs);
  const noAlt = imgs.filter((i) => i.alt === null || i.alt === '').length;
  if (imgs.length && noAlt) {
    add({ key: 'seo.alt', severity: noAlt / imgs.length > 0.3 ? 'media' : 'leve', title: `${plural(noAlt, 'imagen no tiene', 'imágenes no tienen')} texto alternativo`, risk: 'Google Imágenes no sabe qué muestran, y las personas ciegas tampoco.', fix: 'Describir cada imagen en una frase («Vestido de niña azul con lazo»).', evidence: `${noAlt} de ${imgs.length}`, impact: 3, effort: 2 });
  }

  const broken = (s.links ?? []).filter((l) => l.status === null || l.status >= 400);
  if (broken.length) {
    add({ key: 'seo.broken', severity: broken.length >= 5 ? 'alta' : 'media', title: `${plural(broken.length, 'enlace lleva', 'enlaces llevan')} a páginas que no existen`, risk: 'El cliente se encuentra un error y Google lo interpreta como una web descuidada.', fix: 'Corregir o quitar esos enlaces, o redirigir las páginas antiguas.', evidence: broken.slice(0, 3).map((b) => `${b.url} (${b.status ?? 'sin respuesta'})`).join(', '), impact: 3, effort: 2 });
  } else if (s.links?.length) {
    add({ key: 'seo.broken', severity: 'ok', title: 'Sin enlaces rotos', risk: `Revisados ${s.links.length} enlaces.`, fix: '—' });
  }

  if (home.canonical) {
    try {
      if (new URL(home.canonical).host.replace(/^www\./, '') !== s.site.host.replace(/^www\./, '')) {
        add({ key: 'seo.canonical', severity: 'media', title: 'La portada dice que la página «buena» está en otro dominio', risk: 'Google puede dar el mérito a otra web.', fix: 'Corregir la etiqueta canonical.', evidence: home.canonical, impact: 4, effort: 1 });
      }
    } catch {
      /* canonical no válido: se ignora */
    }
  }

  const types = new Set(pages.flatMap((p) => p.jsonldTypes));
  if (s.site.isShop) {
    const productPages = pages.filter((p) => p.productOffers > 0).length;
    if (!types.has('Product')) add({ key: 'seo.schema.product', severity: 'media', title: 'Tus productos no salen con precio y estrellas en Google', risk: 'Los resultados con precio, stock y valoraciones atraen muchos más clics.', fix: 'Añadir datos estructurados de producto (Product con precio y disponibilidad).', impact: 4, effort: 2 });
    else if (productPages) add({ key: 'seo.schema.product', severity: 'ok', title: 'Los productos llevan datos estructurados', risk: `${productPages} páginas con precio y disponibilidad para Google.`, fix: '—' });
  }
  if (!types.size) add({ key: 'seo.schema', severity: 'media', title: 'Google no tiene datos estructurados de tu negocio', risk: 'Sin ellos no salen horario, dirección, valoraciones ni precios en los resultados.', fix: 'Añadir datos de negocio local y, si vendes, de producto.', impact: 3, effort: 2 });

  if (!home.lang) add({ key: 'seo.lang', severity: 'leve', title: 'La web no indica en qué idioma está', risk: 'Google y los lectores de pantalla tienen que adivinarlo.', fix: 'Añadir lang="es" a la página.', impact: 1, effort: 1 });
  if (!home.viewport) add({ key: 'seo.viewport', severity: 'alta', title: 'La web no está preparada para el móvil', risk: 'Se ve en miniatura en el teléfono y Google la penaliza.', fix: 'Añadir la etiqueta viewport y revisar el diseño adaptable.', impact: 5, effort: 2 });
  if (!home.og.title || !home.og.image) add({ key: 'seo.og', severity: 'leve', title: 'Al compartir la web en WhatsApp o redes no sale bien', risk: 'Sin imagen ni título preparados, el enlace atrae menos.', fix: 'Añadir las etiquetas Open Graph (título, descripción e imagen).', impact: 2, effort: 1 });
  if (home.words < 150) add({ key: 'seo.content', severity: 'leve', title: 'La portada tiene muy poco texto', risk: `Solo ${home.words} palabras: Google tiene poco para saber qué ofreces y dónde.`, fix: 'Añadir un texto breve con lo que vendes, para quién y en qué zona.', impact: 3, effort: 2 });

  if (!out.some((f) => f.severity !== 'ok')) add({ key: 'seo.base', severity: 'ok', title: 'Lo básico para Google está bien', risk: 'Títulos, descripciones, encabezados y sitemap en orden.', fix: '—' });
  return out;
}

// =====================================================================
// Cumplimiento legal
// =====================================================================
export function complianceFindings(s: Snapshot): Finding[] {
  const out: Finding[] = [];
  const add = collector('cumplimiento', out);
  const home = s.pages[0];
  if (!home) return out;
  const pages = s.pages;
  const trackers = [...new Set(pages.flatMap((p) => p.trackersBeforeConsent))];
  const trackingCookies = (s.home?.setCookies ?? []).map((c) => c.split('=')[0].trim()).filter((n) => /^(_ga|_gid|_fbp|_fbc|_hj|_tt_|_clck|_uet)/.test(n));
  const banner = pages.map((p) => p.cookieBanner).find(Boolean) ?? null;
  const legal = pages.reduce(
    (acc, p) => ({
      aviso: acc.aviso || p.legal.aviso,
      privacidad: acc.privacidad || p.legal.privacidad,
      cookies: acc.cookies || p.legal.cookies,
      accesibilidad: acc.accesibilidad || p.legal.accesibilidad,
      condiciones: acc.condiciones || p.legal.condiciones,
    }),
    { aviso: false, privacidad: false, cookies: false, accesibilidad: false, condiciones: false },
  );

  if (trackingCookies.length) {
    add({ key: 'legal.consent.cookies', severity: 'alta', title: 'Se instalan cookies de seguimiento antes de pedir permiso', risk: 'La AEPD sanciona instalar cookies de analítica o publicidad sin consentimiento previo.', fix: 'Que el gestor de cookies bloquee esas cookies hasta que el visitante acepte.', evidence: trackingCookies.join(', '), impact: 4, effort: 2 });
  }
  if (trackers.length && !banner) {
    add({ key: 'legal.consent', severity: 'alta', title: `Usas ${trackers.join(', ')} sin pedir permiso de cookies`, risk: 'La AEPD exige un aviso que permita aceptar o rechazar antes de medir o hacer publicidad. Las multas a pymes suelen ir de miles de euros.', fix: 'Instalar un gestor de consentimiento que bloquee el seguimiento hasta que el visitante acepte.', impact: 4, effort: 2 });
  } else if (trackers.length && banner) {
    add({ key: 'legal.consent.scripts', severity: 'media', title: `${trackers.join(', ')} parece cargarse aunque el visitante no haya aceptado`, risk: 'Tienes aviso de cookies, pero el código de seguimiento está en la página sin bloquear.', fix: 'Configurar el gestor para que bloquee esos scripts hasta aceptar.', evidence: `Gestor: ${banner}`, impact: 3, effort: 2 });
  } else if (banner) {
    add({ key: 'legal.consent', severity: 'ok', title: 'Aviso de cookies presente', risk: `Gestor detectado: ${banner}.`, fix: '—' });
  }

  if (!legal.aviso) add({ key: 'legal.texts.aviso', severity: 'alta', title: 'No encuentro el aviso legal', risk: 'La LSSI obliga a mostrar quién está detrás de la web (nombre, NIF, dirección). Sanción posible y menos confianza.', fix: 'Publicar el aviso legal y enlazarlo en el pie de todas las páginas.', impact: 3, effort: 1 });
  if (!legal.privacidad) add({ key: 'legal.texts.privacidad', severity: 'alta', title: 'No encuentro la política de privacidad', risk: home.forms.length || pages.some((p) => p.forms.length) ? 'Tienes formularios que recogen datos: el RGPD exige informar de qué haces con ellos.' : 'El RGPD exige informar de qué datos se tratan y para qué.', fix: 'Publicar la política de privacidad y enlazarla en el pie y junto a los formularios.', impact: 3, effort: 1 });
  if ((banner || trackers.length || trackingCookies.length) && !legal.cookies) add({ key: 'legal.texts.cookies', severity: 'media', title: 'No encuentro la política de cookies', risk: 'Si usas cookies, debes explicar cuáles y para qué.', fix: 'Publicar la política de cookies y enlazarla desde el aviso.', impact: 2, effort: 1 });
  if (s.site.isShop && !legal.condiciones) add({ key: 'legal.texts.condiciones', severity: 'media', title: 'No encuentro las condiciones de venta', risk: 'Una tienda debe informar de envíos, devoluciones y derecho de desistimiento (14 días).', fix: 'Publicar las condiciones de compra y enlazarlas en el pie y en el carrito.', impact: 3, effort: 1 });
  if (legal.aviso && legal.privacidad && (legal.cookies || !(banner || trackers.length))) add({ key: 'legal.texts', severity: 'ok', title: 'Textos legales publicados', risk: 'Aviso legal, privacidad y cookies enlazados.', fix: '—' });

  // Accesibilidad básica (lo que se puede comprobar sin ver la página)
  const unlabeled = pages.reduce((a, p) => a + p.forms.reduce((b, f) => b + f.unlabeled, 0), 0);
  const empty = pages.reduce((a, p) => a + p.emptyLinks + p.emptyButtons, 0);
  const imgs = pages.flatMap((p) => p.imgs);
  const noAlt = imgs.filter((i) => i.alt === null).length;
  const a11y: string[] = [];
  if (unlabeled) a11y.push(`${unlabeled} campos de formulario sin etiqueta`);
  if (empty) a11y.push(`${empty} botones o enlaces sin texto`);
  if (noAlt) a11y.push(`${noAlt} imágenes sin descripción`);
  if (!home.lang) a11y.push('idioma sin indicar');
  if (a11y.length) {
    add({ key: 'legal.a11y', severity: unlabeled || empty > 3 ? 'media' : 'leve', title: 'Hay barreras para personas con discapacidad', risk: 'Un lector de pantalla no puede usar bien la web. Desde junio de 2025 la Ley 11/2023 lo exige a muchas tiendas online.', fix: 'Etiquetar campos y botones, describir imágenes y revisar el contraste.', evidence: a11y.join(' · '), impact: 3, effort: 3 });
  }
  if (s.site.isShop && !legal.accesibilidad) {
    add({ key: 'legal.a11y_statement', severity: 'media', title: 'Falta la declaración de accesibilidad', risk: 'La Ley 11/2023 pide a las tiendas online (salvo microempresas) publicar cómo de accesible es su web.', fix: 'Publicar la declaración tras revisar la accesibilidad.', impact: 2, effort: 1 });
  }

  // Verifactu: no se ve desde fuera, lo marca Nodaria tras revisar
  const v = s.site.verifactuReady;
  if (v === true) add({ key: 'legal.verifactu', severity: 'ok', title: 'Facturación preparada para Verifactu', risk: 'Revisado por Nodaria.', fix: '—' });
  else add({ key: 'legal.verifactu', severity: v === false ? 'media' : 'leve', title: v === false ? 'Tu facturación no está preparada para Verifactu' : 'Falta revisar si tu facturación está lista para Verifactu', risk: 'La facturación verificable está prevista para 2027 (confirmar la fecha vigente). Un programa no adaptado obligará a cambiar a última hora.', fix: 'Revisar el programa de facturación y, si hace falta, migrar a uno adaptado.', impact: 3, effort: 3 });
  return out;
}

// =====================================================================
// Preparada para los asistentes de IA (sin preguntar a los asistentes)
// =====================================================================
export function aiReadinessFindings(s: Snapshot): Finding[] {
  const out: Finding[] = [];
  const add = collector('ia', out);
  const home = s.pages[0];
  if (!home) return out;
  const types = new Set(s.pages.flatMap((p) => p.jsonldTypes));
  const local = [...types].some((t) => /LocalBusiness|Store|ClothingStore|Organization|Restaurant|ProfessionalService/.test(t));
  if (!local) add({ key: 'ia.schema', severity: 'media', title: 'Los asistentes de IA no tienen tu ficha de negocio', risk: 'ChatGPT o Gemini recomiendan negocios que «entienden»: nombre, zona, horario y qué venden, en un formato que leen.', fix: 'Añadir los datos de negocio local (LocalBusiness) con dirección, horario y teléfono.', impact: 4, effort: 1 });
  if (!s.llms || s.llms.status >= 400) add({ key: 'ia.llms', severity: 'leve', title: 'No hay guía para asistentes de IA (llms.txt)', risk: 'Es un formato nuevo con el que los asistentes leen rápido qué ofreces. Aún es opcional, pero es barato tenerlo.', fix: 'Publicar un llms.txt con lo esencial (Connect IA genera un borrador).', impact: 2, effort: 1 });
  else add({ key: 'ia.llms', severity: 'ok', title: 'Tiene guía para asistentes de IA (llms.txt)', risk: 'Los asistentes pueden leer lo esencial de la web.', fix: '—' });
  if (s.site.isShop && !s.pages.some((p) => p.productOffers > 0)) add({ key: 'ia.product', severity: 'media', title: 'Un asistente no puede saber tus precios ni si tienes stock', risk: 'Cuando alguien pide a la IA «dónde comprar X», se recomiendan tiendas cuyos productos puede leer.', fix: 'Publicar los productos con precio y disponibilidad en formato estructurado.', impact: 4, effort: 2 });
  return out;
}

/** Todo lo que se puede decidir solo con la web. La operación y la visibilidad en IA se suman aparte. */
export function analyzeSnapshot(s: Snapshot): Finding[] {
  if (!s.home) return [];
  return [...securityFindings(s), ...performanceFindings(s), ...seoFindings(s), ...complianceFindings(s), ...aiReadinessFindings(s)];
}
