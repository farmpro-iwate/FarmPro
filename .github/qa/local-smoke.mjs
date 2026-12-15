// Start both FarmPro services using disposable, localhost-only test resources.
// Run from repository root with: node .github/qa/local-smoke.mjs
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const qaData = await mkdtemp(path.join(os.tmpdir(), 'farmpro-pr1128-'));
const processes = [];
const logs = [];
const port = '43128';
const clientPort = '43129';
const safeEnv = {
  PATH: process.env.PATH || '',
  HOME: process.env.HOME || os.tmpdir(),
  USERPROFILE: process.env.USERPROFILE || '',
  SystemRoot: process.env.SystemRoot || '',
  TEMP: process.env.TEMP || os.tmpdir(),
  TMP: process.env.TMP || os.tmpdir(),
  NODE_ENV: 'development',
  FARMPRO_QA_PREVIEW: 'true',
  VITE_FARMPRO_QA_PREVIEW: 'true',
  FARMPRO_DATA_DIR: qaData,
  FARMPRO_AUTH_SECRET: 'test-only-local-smoke-secret-not-for-production',
  PORT: port,
};
const platformBin = process.platform === 'win32' ? '.cmd' : '';
function start(relDir, bin, args, env) {
  const executable = path.join(root, relDir, 'node_modules', '.bin', bin + platformBin);
  const child = spawn(executable, args, {
    cwd: path.join(root, relDir),
    env: { ...safeEnv, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', buf => logs.push(String(buf)));
  child.stderr.on('data', buf => logs.push(String(buf)));
  processes.push(child);
  return child;
}
async function waitFor(url, name, child) {
  for (let attempt = 0; attempt < 90; attempt++) {
    if (child.exitCode !== null) throw new Error(name + ' exited early. ' + logs.slice(-10).join('').slice(-2000));
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1200) });
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 350));
  }
  throw new Error(name + ' did not start. ' + logs.slice(-10).join('').slice(-2000));
}
function assert(condition, message) { if (!condition) throw new Error(message); }
async function request(url, options, status) {
  const response = await fetch(url, { signal: AbortSignal.timeout(4500), ...options });
  assert(response.status === status, url + ': expected ' + status + ', received ' + response.status);
  return response;
}
const api = 'http://127.0.0.1:' + port;
const web = 'http://127.0.0.1:' + clientPort;
try {
  const backend = start('server', 'tsx', ['src/app.ts'], {});
  await waitFor(api + '/api/health', 'QA backend', backend);
  const health = await (await request(api + '/api/health', {}, 200)).json();
  assert(health.status === 'ok', 'backend health check failed');
  await request(api + '/api/stripe/webhook', { method: 'POST', body: '{}' }, 403);
  await request(api + '/api/billing/portal', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, 403);
  await request(api + '/api/bank-transfer-applications', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"plan":"standard"}' }, 403);
  await request(api + '/api/bank-transfer-applications/test/activate', { method: 'POST', body: '{}' }, 403);
  const login = await (await request(api + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'demo@farmpro.local', password: 'password' }),
  }, 200)).json();
  assert(login.user?.plan === 'free', 'expected test-only Free login');
  assert(login.user?.farmId === 'farm-demo', 'unexpected test farm ID');
  assert(typeof login.token === 'string' && login.token.length > 10, 'missing local test token');
  await request(api + '/api/auth/me', { headers: { Authorization: 'Bearer ' + login.token } }, 200);
  const frontend = start('client', 'vite', ['--host', '127.0.0.1', '--port', clientPort, '--strictPort'], {});
  await waitFor(web, 'QA frontend', frontend);
  const html = await (await request(web, {}, 200)).text();
  assert(html.includes('<div id="root"'), 'frontend document not loaded');
  const proxy = await (await request(web + '/api/health', {}, 200)).json();
  assert(proxy.status === 'ok', 'local Vite API proxy not connected to isolated backend');
  console.log('PASS: isolated Free login, local frontend/API proxy, health and four payment-write blocks');
  console.log('PASS: disposable server data path; no Render, Stripe, email or production credentials');
} catch (error) {
  console.error('Local smoke FAILED:', error);
  console.error(logs.slice(-15).join('').slice(-3000));
  process.exitCode = 1;
} finally {
  for (const child of processes.reverse()) {
    child.kill('SIGTERM');
  }
  await new Promise(resolve => setTimeout(resolve, 300));
  await rm(qaData, { recursive: true, force: true });
}
