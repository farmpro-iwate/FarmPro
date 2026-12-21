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
  async function push(deliveryBinding = binding) {
    let work: Promise<unknown> | undefined;
    events.get('push')!({ data: { json: () => ({ title: 'FarmPro アラート 2件', deliveryBinding }) }, waitUntil: (p: Promise<unknown>) => { work = p; } });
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
  await push();
  assert.deepEqual(displayed, ['FarmPro アラート 2件']);
  let activation: Promise<unknown> | undefined;
  events.get('activate')!({ waitUntil: (p: Promise<unknown>) => { activation = p; } });
  await activation;
  assert.deepEqual(deleted, ['old-cache']);
});
