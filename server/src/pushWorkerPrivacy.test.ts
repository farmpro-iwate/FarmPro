import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runInNewContext } from 'node:vm';

test('service worker does not display farm notifications when opt-in is absent or disabled, and preserves stop state on activation', async () => {
  const src = fs.readFileSync(new URL('../../client/public/sw.js', import.meta.url), 'utf8');
  const events = new Map<string, (event: any) => void>();
  const displayed: string[] = [];
  const deleted: string[] = [];
  let marker: 'on' | 'off' | undefined;
  const binding = 'a'.repeat(64);
  let storedBinding: string | undefined;
  let fail = false;
  runInNewContext(src, {
    self: {
      addEventListener: (name: string, callback: (event: any) => void) => events.set(name, callback),
      clients: { claim() {} },
      registration: { showNotification: async (title: string) => { displayed.push(title); } },
    },
    caches: {
      open: async () => ({
        match: async () => { if (fail) throw Error('cache unavailable'); return marker ? { headers: { get: (key: string) => key === 'X-FarmPro-Push' ? marker : storedBinding } } : undefined; },
      }),
      keys: async () => ['farmpro-app-v5', 'farmpro-push-control-v1', 'old-cache'],
      delete: async (key: string) => { deleted.push(key); },
    },
  });
  async function push(deliveryBinding = binding, expiresAt?: number) {
    let work: Promise<unknown> | undefined;
    events.get('push')!({ data: { json: () => ({ title: 'FarmPro アラート 2件', deliveryBinding, expiresAt }) }, waitUntil: (p: Promise<unknown>) => { work = p; } });
    await work;
  }
  await push();
  marker = 'off'; await push();
  fail = true; await push();
  assert.deepEqual(displayed, []);
  fail = false; marker = 'on'; await push();
  storedBinding = binding;
  await push('b'.repeat(64)); // queued message from another registration
  assert.deepEqual(displayed, []);
  await push(binding, Date.now() - 1000);
  await push(binding, NaN);
  assert.deepEqual(displayed, []);
  await push(binding, Date.now() + 60000);
  await push(); // legacy/test without expiration still follows the binding
  assert.deepEqual(displayed, ['FarmPro アラート 2件', 'FarmPro アラート 2件']);
  let activation: Promise<unknown> | undefined;
  events.get('activate')!({ waitUntil: (p: Promise<unknown>) => { activation = p; } });
  await activation;
  assert.deepEqual(deleted, ['old-cache']);
});

test('App startup never renews or re-enables a notification subscription implicitly', () => {
  const source = fs.readFileSync(new URL('../../client/src/main.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /registerServerPushSubscription|ensureServerPushSubscription|requestDeviceNotificationPermission/);
  assert.match(source, /await registerServiceWorker\(\)/);
});


test('daily push diagnostics distinguish app display from expiry, binding and display failure without leaking content', async () => {
  const src = fs.readFileSync(new URL('../../client/public/sw.js', import.meta.url), 'utf8');
  const events = new Map<string, (event: any) => void>();
  const reports: Array<{ token: string; status: string }> = [];
  const displayed: string[] = [];
  const binding = 'a'.repeat(64), receiptToken = 'b'.repeat(64);
  let marker = 'on', failCache = false, failShow = false, failNetwork = false;
  runInNewContext(src, {
    self: {
      addEventListener: (name: string, callback: (event: any) => void) => events.set(name, callback),
      registration: { showNotification: async (title: string) => { if (failShow) throw Error('show'); displayed.push(title); } },
    },
    caches: { open: async () => ({ match: async () => {
      if (failCache) throw Error('cache');
      return { headers: { get: (key: string) => key === 'X-FarmPro-Push' ? marker : binding } };
    } }) },
    fetch: async (url: string, options: any) => {
      assert.equal(url, '/api/push-delivery-receipt');
      assert.equal(options.credentials, 'omit');
      if (failNetwork) throw Error('offline');
      const report = JSON.parse(options.body);
      assert.deepEqual(Object.keys(report).sort(), ['status', 'token']);
      reports.push(report);
    },
  });
  async function push(changes: object = {}) {
    let work: Promise<unknown> | undefined;
    events.get('push')!({ data: { json: () => ({
      title: 'FarmPro アラート 1件', body: 'fixture', deliveryBinding: binding,
      receiptToken, expiresAt: Date.now() + 60000, ...changes,
    }) }, waitUntil: (p: Promise<unknown>) => { work = p; } });
    await work;
  }
  await push();
  await push({ expiresAt: Date.now() - 1 });
  await push({ deliveryBinding: 'c'.repeat(64) });
  failShow = true; await push(); failShow = false;
  failCache = true; await push(); failCache = false;
  marker = 'off'; await push(); marker = 'on';
  await push({ receiptToken: undefined });
  failNetwork = true; await push();
  assert.deepEqual(reports.map(r => r.status), ['shown', 'expired', 'binding_mismatch', 'show_failed', 'control_unavailable']);
  assert(reports.every(r => r.token === receiptToken));
  assert.equal(displayed.length, 3);
});
