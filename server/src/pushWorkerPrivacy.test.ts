import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runInNewContext } from 'node:vm';

const src = fs.readFileSync(new URL('../../client/public/sw.js', import.meta.url), 'utf8');
const binding = 'a'.repeat(64), token = 'b'.repeat(64);
const expiry = Date.now() + 60000;
function fixture() {
  const events = new Map<string, (event: any) => void>();
  const displayed: string[] = [], deleted: string[] = [], reports: any[] = [];
  const stored = new Map<string, Response>();
  const state = { marker: 'on' as string | undefined, binding, cacheFail: false, showFail: false,
    networkFailures: 0, status: 204, stopOnNetwork: false, installFail: false, skipped: false, claimed: false };
  const cache = {
    match: async (key: string) => {
      if (state.cacheFail) throw Error('cache');
      if (key !== '/__farmpro_push_enabled__') return stored.get(key);
      return state.marker ? new Response(null, { headers: { 'X-FarmPro-Push': state.marker, 'X-FarmPro-Push-Binding': state.binding } }) : undefined;
    },
    put: async (key: string, response: Response) => { stored.set(key, response); },
    addAll: async () => { if (state.installFail) throw Error('install'); },
  };
  function boot() {
    runInNewContext(src, {
      self: {
        addEventListener: (name: string, callback: (event: any) => void) => events.set(name, callback),
        clients: { claim: async () => { state.claimed = true; } },
        skipWaiting: async () => { state.skipped = true; },
        registration: { showNotification: async (title: string) => {
          if (state.showFail) throw Error('show'); displayed.push(title);
        } },
      },
      caches: { open: async () => cache,
        keys: async () => ['farmpro-app-v5', 'farmpro-app-v6', 'farmpro-push-control-v1', 'unrelated'],
        delete: async (key: string) => { deleted.push(key); } },
      Request: class {}, Response, AbortController, setTimeout, clearTimeout,
      fetch: async (url: string, opts: any) => {
        assert.equal(url, '/api/push-delivery-receipt');
        assert.equal(opts.credentials, 'omit');
        assert.equal(opts.cache, 'no-store');
        const record = JSON.parse(opts.body);
        assert.deepEqual(Object.keys(record).sort(), ['status', 'token']);
        reports.push(record);
        if (state.stopOnNetwork) state.marker = 'off';
        if (state.networkFailures-- > 0) throw Error('offline');
        return { ok: state.status === 204, status: state.status };
      },
    });
  }
  boot();
  function fire(name: string, args = {}) {
    let work: Promise<unknown> | undefined;
    events.get(name)!({ ...args, waitUntil: (p: Promise<unknown>) => { work = p; } });
    return work!;
  }
  const push = (changes = {}) => fire('push', { data: { json: () => ({
    title: 'fixture', body: 'private fixture', deliveryBinding: binding, receiptToken: token, expiresAt: expiry, ...changes,
  }) } });
  async function health() {
    let value: any;
    await fire('message', { data: { type: 'FARMPRO_PUSH_WORKER_HEALTH' }, ports: [{ postMessage: (v: any) => { value = v; } }] });
    return JSON.parse(JSON.stringify(value));
  }
  return { state, displayed, reports, deleted, push, fire, health, boot, stored };
}
test('activation waits for installation and claims clients; only old app caches removed', async () => {
  const f = fixture();
  f.state.installFail = true;
  await assert.rejects(f.fire('install'));
  assert.equal(f.state.skipped, false);
  f.state.installFail = false;
  await f.fire('install');
  assert.equal(f.state.skipped, true);
  await f.fire('activate');
  assert.equal(f.state.claimed, true);
  assert.deepEqual(f.deleted, ['farmpro-app-v5']);
});
test('stopped, missing, malformed, wrong binding or inaccessible control stays silent', async () => {
  const f = fixture();
  f.state.marker = 'off'; await f.push();
  assert.equal((await f.health()).control, 'stopped');
  f.state.marker = undefined; await f.push();
  assert.equal((await f.health()).control, 'missing');
  f.state.marker = 'on'; f.state.binding = 'bad'; await f.push();
  assert.equal((await f.health()).control, 'invalid');
  f.state.binding = 'c'.repeat(64); await f.push();
  f.state.cacheFail = true; await f.push();
  assert.equal((await f.health()).control, 'unavailable');
  assert.deepEqual(f.displayed, []);
  assert.deepEqual(f.reports, []);
});
test('duplicate daily push never redisplays, including concurrent events and worker restart', async () => {
  const f = fixture();
  await Promise.all([f.push(), f.push()]);
  f.boot(); await f.push();
  assert.deepEqual(f.displayed, ['fixture']);
  assert(f.reports.every(r => r.status === 'shown' && r.token === token));
  assert.equal(JSON.stringify([...f.stored.values()].map(r => [...r.headers])).includes(token), false);
  assert.equal((await f.health()).protocol, 3);
  assert.equal((await f.health()).receipt, 'http_accepted');
});
test('expiration and show failure are distinct; legacy/test still works; no raw data in receipts', async () => {
  const f = fixture();
  await f.push({ expiresAt: Date.now() - 1 });
  await f.push({ expiresAt: NaN });
  f.state.showFail = true; await f.push(); f.state.showFail = false;
  await f.push({ expiresAt: undefined, receiptToken: undefined });
  assert.deepEqual(f.reports.map(r => r.status), ['expired', 'expired', 'show_failed']);
  assert.deepEqual(f.displayed, ['fixture']);
});
test('transient receipt retry does not redisplay; persistent failure visible locally only', async () => {
  const f = fixture();
  f.state.networkFailures = 1; await f.push();
  assert.equal(f.displayed.length, 1);
  assert.equal(f.reports.length, 2);
  assert.equal((await f.health()).receipt, 'http_accepted');
  f.state.status = 503; await f.push();
  assert.equal(f.displayed.length, 1);
  assert.equal(f.reports.length, 4);
  assert.equal((await f.health()).receipt, 'communication_failed');
  f.boot(); // Sleeping/terminated workers must still explain a receipt failure today.
  assert.equal((await f.health()).receipt, 'communication_failed');
  f.state.marker = 'off'; await f.push();
  assert.equal(f.reports.length, 4);
  assert.equal((await f.health()).receipt, 'unknown');
});
test('stop during failed receipt prevents retry; client errors do not retry', async () => {
  const f = fixture();
  f.state.stopOnNetwork = true; f.state.networkFailures = 1;
  await f.push();
  assert.equal(f.reports.length, 1);
  f.state.marker = 'on'; f.state.stopOnNetwork = false; f.state.status = 400;
  await f.push();
  assert.equal(f.reports.length, 2);
  assert.equal(f.displayed.length, 1);
});
test('App startup never renews or re-enables a notification subscription implicitly', () => {
  const source = fs.readFileSync(new URL('../../client/src/main.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /registerServerPushSubscription|ensureServerPushSubscription|requestDeviceNotificationPermission/);
  assert.match(source, /await registerServiceWorker\(\)/);
  assert.match(source, /updateViaCache: 'none'/);
});
