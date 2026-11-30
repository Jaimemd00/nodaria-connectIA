/* Service worker de Connect IA: app instalable, arranque rápido y notificaciones push.
   No guarda datos de la API: solo la "carcasa" (HTML, JS, CSS, fuentes). */
const CACHE = 'connect-shell-v1';

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/', '/manifest.webmanifest', '/icon.svg'])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/v1/')) return;
  if (e.request.mode === 'navigate') {
    // Páginas: primero la red (siempre la última versión); sin conexión, la copia guardada.
    e.respondWith(
      fetch(e.request)
        .then((r) => {
          const copy = r.clone();
          caches.open(CACHE).then((c) => c.put('/', copy));
          return r;
        })
        .catch(() => caches.match('/')),
    );
    return;
  }
  if (url.pathname.startsWith('/assets/') || url.pathname.endsWith('.woff2') || url.pathname.endsWith('.svg') || url.pathname.endsWith('.png')) {
    // Ficheros con huella en el nombre: la copia guardada vale para siempre.
    e.respondWith(
      caches.match(e.request).then(
        (hit) =>
          hit ||
          fetch(e.request).then((r) => {
            if (r.ok) {
              const copy = r.clone();
              caches.open(CACHE).then((c) => c.put(e.request, copy));
            }
            return r;
          }),
      ),
    );
  }
});

self.addEventListener('push', (e) => {
  let p = {};
  try {
    p = e.data ? e.data.json() : {};
  } catch {
    p = { title: 'Connect IA', body: e.data ? e.data.text() : '' };
  }
  e.waitUntil(
    self.registration.showNotification(p.title || 'Connect IA', {
      body: p.body || '',
      icon: '/icon-192.png',
      badge: '/badge-72.png',
      tag: p.tag,
      renotify: Boolean(p.tag),
      data: { url: p.url || '/', ...(p.data || {}) },
      actions: p.actions || [],
      requireInteraction: Boolean(p.actions && p.actions.length),
    }),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const data = e.notification.data || {};
  // Botones de aprobación (F5): la decisión viaja con un enlace firmado de un solo uso.
  if (e.action && data.decide && data.decide[e.action]) {
    e.waitUntil(
      fetch(data.decide[e.action], { method: 'POST' }).then((r) =>
        self.registration.showNotification(r.ok ? (e.action === 'approve' ? 'Aprobado' : 'Denegado') : 'No se pudo registrar la decisión', {
          body: r.ok ? data.summary || '' : 'Ábrelo en Connect IA para decidir.',
          icon: '/icon-192.png',
          tag: e.notification.tag,
        }),
      ),
    );
    return;
  }
  const target = data.url || '/';
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (new URL(c.url).origin === location.origin) {
          c.focus();
          return c.navigate(target);
        }
      }
      return self.clients.openWindow(target);
    }),
  );
});
