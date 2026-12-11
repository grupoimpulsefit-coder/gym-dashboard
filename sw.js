// Service worker mínimo para la app móvil (/movil).
// Cachea SOLO la carcasa (página, manifest, iconos). Nunca cachea Supabase ni otras páginas.
const VERSION = 'impulse-movil-2026-12-11a';
// Caché aparte (no se borra al cambiar VERSION): guarda la solicitud de anulación que se tocó en una notificación
const PENDIENTE = 'impulse-pendiente';
const SHELL = ['/movil', '/manifest.json', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png', '/icons/favicon-64.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== PENDIENTE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;                 // Supabase, CDNs: directo a red
  if (e.request.method !== 'GET') return;
  const isShell = SHELL.includes(url.pathname);
  if (!isShell && e.request.mode !== 'navigate') return;             // otros recursos: red normal
  if (e.request.mode === 'navigate' && !/^\/movil(\.html)?$/.test(url.pathname)) return;   // solo la app móvil; /caja, /gastos, etc. van directo a red
  // Red primero (para tener siempre la versión nueva); si no hay red, cae al caché de la carcasa.
  e.respondWith(
    fetch(e.request).then((res) => { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); return res; })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('/movil')))
  );
});

// Notificaciones push de Chloe (Edge Function asistente): { title, body, tag, url }
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Chloe', {
    body: d.body || '', tag: d.tag, renotify: !!d.tag,
    icon: '/icons/icon-192.png', badge: '/icons/favicon-64.png', data: { url: d.url || '/movil' },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/movil', self.location.origin);
  const tab = url.searchParams.get('asistente');
  const anular = url.searchParams.get('anular');   // solicitud de anulación de factura (anulaciones.sql)
  // En iPhone el mensaje a la app que está en segundo plano se pierde: por eso la solicitud también
  // se guarda aquí y movil.html la abre al volver a la pantalla (ver tomarAnulacionGuardada).
  const guardar = anular
    ? caches.open(PENDIENTE).then((c) => c.put('/__anular-pendiente', new Response(JSON.stringify({ id: anular, t: Date.now() })))).catch(() => {})
    : Promise.resolve();
  e.waitUntil(guardar.then(() => self.clients.matchAll({ type: 'window', includeUncontrolled: true })).then((ws) => {
    const w = ws.find((c) => new URL(c.url).pathname.startsWith('/movil'));
    if (w) {   // app abierta: abrir ahí el panel de Chloe o la factura a aprobar
      if (tab) w.postMessage({ tipo: 'abrir-asistente', tab });
      if (anular) w.postMessage({ tipo: 'abrir-anulacion', id: anular });
      return w.focus().catch(() => {});
    }
    return self.clients.openWindow(url.href);
  }));
});
