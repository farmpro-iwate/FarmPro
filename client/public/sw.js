const CACHE_NAME = 'farmpro-app-v6';
const PUSH_WORKER_PROTOCOL = 3;
const PUSH_DAILY_PATH = '/__farmpro_push_daily__';
const PUSH_RECEIPT_PATH = '/__farmpro_push_receipt_result__';
let pushQueue = Promise.resolve();
let lastReceipt = null;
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
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(APP_SHELL.map(url => new Request(url, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith('farmpro-app-') && key !== CACHE_NAME)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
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

  const work = pushQueue.then(async () => {
    const allowed = async () => {
      try {
        const cache = await caches.open(PUSH_CONTROL_CACHE);
        const control = await cache.match(PUSH_CONTROL_PATH);
        const binding = control?.headers.get('X-FarmPro-Push-Binding');
        if (control?.headers.get('X-FarmPro-Push') !== 'on' ||
            typeof binding !== 'string' || !/^[a-f0-9]{64}$/.test(binding) ||
            payload.deliveryBinding !== binding) return null;
        return cache;
      } catch { return null; }
    };
    const cache = await allowed();
    // Unknown, stopped or a different registration: no notification or receipt.
    if (!cache) return;
    const daily = Number.isFinite(payload.expiresAt);
    const validToken = typeof payload.receiptToken === 'string' && /^[a-f0-9]{64}$/.test(payload.receiptToken);
    const rememberReceipt = async (result) => {
      if (!daily || Date.now() >= payload.expiresAt || !await allowed()) return;
      lastReceipt = { binding: payload.deliveryBinding, result, expiry: payload.expiresAt };
      // A single bounded local status survives worker suspension. No raw
      // receipt token, alert text, endpoint, account ID or background upload.
      try {
        await cache.put(PUSH_RECEIPT_PATH, new Response(null, { headers: {
          'X-FarmPro-Push-Binding': payload.deliveryBinding,
          'X-FarmPro-Daily-Expiry': String(payload.expiresAt),
          'X-FarmPro-Receipt-Result': result,
        } }));
      } catch { /* local diagnostic is best effort */ }
    };
    const report = async (status) => {
      if (!validToken) return;
      // A receipt is not a push. Retry transient failure once, without redisplay,
      // credentials, persistent raw tokens or contacting a stopped registration.
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!await allowed()) return;
        if (daily && Date.now() >= payload.expiresAt && status !== 'expired') return;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3000);
        try {
          const response = await fetch('/api/push-delivery-receipt', {
            method: 'POST', credentials: 'omit', cache: 'no-store',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: payload.receiptToken, status }),
            signal: controller.signal,
          });
          if (response?.ok) { await rememberReceipt('http_accepted'); return; }
          if (response && response.status < 500 && response.status !== 429) break;
        } catch { /* transient failure */ }
        finally { clearTimeout(timer); }
      }
      await rememberReceipt('communication_failed');
    };
    if (payload.expiresAt !== undefined &&
        (!daily || Date.now() >= payload.expiresAt)) { await report('expired'); return; }
    // One daily summary per binding/date, even when the worker restarts.
    // No raw receipt token or alert data is stored; the tag also coalesces
    // notifications in the unlikely crash window between display and cache put.
    if (daily) {
      try {
        const prior = await cache.match(PUSH_DAILY_PATH);
        if (prior?.headers.get('X-FarmPro-Daily-Expiry') === String(payload.expiresAt) &&
            prior.headers.get('X-FarmPro-Push-Binding') === payload.deliveryBinding) {
          await report('shown'); return;
        }
      } catch { /* storage failure cannot block an otherwise permitted display */ }
    }
    if (!await allowed()) return;
    try { await self.registration.showNotification(title, options); }
    catch { await report('show_failed'); return; }
    if (daily && await allowed()) {
      try {
        await cache.put(PUSH_DAILY_PATH, new Response(null, { headers: {
          'X-FarmPro-Daily-Expiry': String(payload.expiresAt),
          'X-FarmPro-Push-Binding': payload.deliveryBinding,
        } }));
      } catch { /* receipt/display remain independent */ }
    }
    await report('shown');
  });
  pushQueue = work.catch(() => {});
  event.waitUntil(pushQueue);
});

self.addEventListener('message', (event) => {
  if (event.data?.type !== 'FARMPRO_PUSH_WORKER_HEALTH' || !event.ports?.[0]) return;
  event.waitUntil((async () => {
    let control = 'unavailable', receipt = 'unknown';
    try {
      const cache = await caches.open(PUSH_CONTROL_CACHE);
      const value = await cache.match(PUSH_CONTROL_PATH);
      const binding = value?.headers.get('X-FarmPro-Push-Binding');
      control = !value ? 'missing' : value.headers.get('X-FarmPro-Push') === 'off' ? 'stopped' :
        value.headers.get('X-FarmPro-Push') === 'on' && /^[a-f0-9]{64}$/.test(binding || '') ? 'enabled' : 'invalid';
      if (control === 'enabled') {
        if (lastReceipt?.binding === binding && Date.now() < lastReceipt.expiry) receipt = lastReceipt.result;
        else {
          const saved = await cache.match(PUSH_RECEIPT_PATH);
          const result = saved?.headers.get('X-FarmPro-Receipt-Result');
          if (saved?.headers.get('X-FarmPro-Push-Binding') === binding &&
              Date.now() < Number(saved?.headers.get('X-FarmPro-Daily-Expiry')) &&
              (result === 'http_accepted' || result === 'communication_failed')) receipt = result;
        }
      }
    } catch { /* local-only status, no network */ }
    event.ports[0].postMessage({ protocol: PUSH_WORKER_PROTOCOL, control, receipt });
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

  if (url.pathname.startsWith('/api/') || url.pathname.endsWith('/sw.js') || request.cache === 'no-store') {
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


