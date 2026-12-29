const CACHE_NAME = 'farmpro-app-v5';
const PUSH_CONTROL_CACHE = 'farmpro-push-control-v1';
const PUSH_CONTROL_PATH = '/__farmpro_push_enabled__';
const APP_SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/farmpro-icon-v2.svg',
  '/farmpro-apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME && key !== PUSH_CONTROL_CACHE)
          .map((key) => caches.delete(key)),
      ),
    ),
  );
  self.clients.claim();
});

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { body: event.data ? event.data.text() : '' };
  }

  const title = payload.title || 'FarmPro';
  const options = {
    body: payload.body || '確認が必要なアラートがあります。',
    icon: '/farmpro-apple-touch-icon.png',
    badge: '/farmpro-apple-touch-icon.png',
    tag: payload.tag || 'farmpro-push',
    data: { url: payload.url || '/alerts' },
  };

  event.waitUntil((async () => {
    const report = async (status) => {
      // The receipt contains no alert details, endpoint, account or farm ID.
      if (typeof payload.receiptToken !== 'string' || !/^[a-f0-9]{64}$/.test(payload.receiptToken)) return;
      try {
        // Do not delay the visible notification; report only after the decision.
        await fetch('/api/push-delivery-receipt', {
          method: 'POST', credentials: 'omit',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: payload.receiptToken, status }),
        });
      } catch { /* An unreachable receipt endpoint must not break notifications. */ }
    };
    // Offline logout/explicit stop disables the visible FarmPro message even
    // if the push provider has a queued delivery. Never show farm details
    // for missing, invalid or unreadable opt-in state.
    try {
      const control = await (await caches.open(PUSH_CONTROL_CACHE)).match(PUSH_CONTROL_PATH);
      const binding = control?.headers.get('X-FarmPro-Push-Binding');
      // Explicit stop and missing opt-in remain silent, including diagnostics.
      if (control?.headers.get('X-FarmPro-Push') !== 'on') return;
      if (typeof binding !== 'string' || !/^[a-f0-9]{64}$/.test(binding) ||
          payload.deliveryBinding !== binding) { await report('binding_mismatch'); return; }
    } catch { await report('control_unavailable'); return; }
    // Provider TTL is the primary expiry; also reject delayed daily alerts
    // at display time. Legacy/test payloads do not contain expiresAt.
    if (payload.expiresAt !== undefined &&
        (!Number.isFinite(payload.expiresAt) || Date.now() >= payload.expiresAt)) { await report('expired'); return; }
    try {
      await self.registration.showNotification(title, options);
    } catch {
      await report('show_failed'); return;
    }
    await report('shown');
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification?.data?.url || '/alerts';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.navigate(targetUrl);
          return client.focus();
        }
      }
      return self.clients.openWindow(targetUrl);
    }),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith('/api/')) {
    event.respondWith(fetch(request));
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy));
          return response;
        })
        .catch(() => caches.match('/index.html')),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);

      return cached || network;
    }),
  );
});


