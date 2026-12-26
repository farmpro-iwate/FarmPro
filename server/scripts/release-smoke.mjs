import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { isolatedEnvironment } from './run-tests.mjs';
import { seedBrowserFixture, runBrowserSyncSmoke } from './browser-sync-smoke.mjs';
import { seedFeedQrDeniedFixture, runFeedQrBrowserSmoke } from './feed-qr-browser-smoke.mjs';
import { runFeedBarcodeBrowserSmoke } from './feed-barcode-browser-smoke.mjs';
import { runUsageAnalyticsBrowserSmoke } from './usage-analytics-browser-smoke.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const sandbox = mkdtempSync(join(tmpdir(), 'farmpro-release-smoke-'));
let child;
try {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
  const origin = `http://127.0.0.1:${port}`;
  const env = { ...isolatedEnvironment(process.env, sandbox),
    NODE_ENV: 'production', PORT: String(port), FARMPRO_ALLOWED_ORIGIN: origin,
    FARMPRO_AUTH_SECRET: randomBytes(32).toString('hex'),
    FARMPRO_QR_PILOT_FARM_ID: 'browser-sync-fixture', FARMPRO_QR_PILOT_UNTIL: new Date(Date.now()+3600_000).toISOString(),
    FARMPRO_QR_ADDON_ACCESS_ENABLED: 'true', FARMPRO_QR_BANK_APPLICATION_ENABLED: 'true',
    FARMPRO_QR_STRIPE_LIVE_ENABLED: 'false', FARMPRO_QR_STRIPE_LIVE_CHECKOUT_ENABLED: 'false',
  };
  const account = seedBrowserFixture(sandbox);
  const deniedAccount = seedFeedQrDeniedFixture(sandbox);
  child = spawn(process.execPath, ['--import', 'tsx', 'src/app.ts'], { cwd: root, env, stdio: 'inherit' });
  let childError;
  child.once('error', error => { childError = error; });
  const request = (path, init) => fetch(origin + path, { ...init, signal: AbortSignal.timeout(3000), redirect: 'manual' });
  let health;
  for (let attempt = 0; attempt < 45; attempt++) {
    if (childError) throw childError;
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('Server exited during startup');
    try {
      const result = await request('/api/health');
      if (result.ok) { health = await result.json(); break; }
    } catch {}
    await delay(1000);
  }
  assert.equal(health?.status, 'ok', 'health must be ready');
  const page = await request('/');
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /<div id="root"><\/div>/, 'built SPA must be served');
  const asset = html.match(/<script[^>]+src="([^"]+\.js)"[^>]*>/);
  assert.ok(asset, 'built JS asset must be present');
  const jsUrl = new URL(asset[1], origin);
  assert.equal(jsUrl.origin, origin);
  const js = await request(jsUrl.pathname);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type') ?? '', /javascript/);
  for (const path of ['/api/cattle', '/api/calves', '/api/billing/qr-contract',
    '/api/feed-qr/labels', '/api/qr-management/access', '/api/billing/qr-bank/operator/availability', '/api/operator/access']) {
    assert.equal((await request(path)).status, 401, path + ' must require authentication');
  }
  const webhook = await request('/api/stripe/qr-live-webhook', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(webhook.status, 503, 'QR live webhook must be disabled without live configuration');
  assert.equal((await request('/api/health')).status, 200);
  console.log('FarmPro isolated production startup, assets, auth and payment-off smoke checks passed');
  await runBrowserSyncSmoke({ origin, sandbox, account, playwrightModule: process.env.FARMPRO_PLAYWRIGHT_MODULE });
  await runFeedBarcodeBrowserSmoke({ origin, sandbox, account, playwrightModule: process.env.FARMPRO_PLAYWRIGHT_MODULE });
  await runFeedQrBrowserSmoke({ origin, sandbox, account, deniedAccount, playwrightModule: process.env.FARMPRO_PLAYWRIGHT_MODULE });
  await runUsageAnalyticsBrowserSmoke({playwrightModule:process.env.FARMPRO_PLAYWRIGHT_MODULE});
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    const closed = new Promise(resolve => child.once('close', resolve));
    child.kill('SIGTERM');
    await Promise.race([closed, delay(3000)]);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await closed;
    }
  }
  rmSync(sandbox, { recursive: true, force: true });
}

