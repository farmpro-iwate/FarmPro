import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

// Acceptance-only entrypoint. Never use this branch as a production release.
const origin = 'https://farmpro-push-device-test-20261221.onrender.com';
const root = '/tmp/farmpro-push-device-20261221';
if (process.env.RENDER_EXTERNAL_URL !== origin ||
    process.env.FARMPRO_ALLOWED_ORIGIN !== origin ||
    process.env.FARMPRO_DATA_DIR !== root ||
    process.env.NODE_ENV !== 'production' ||
    process.env.FARMPRO_PUSH_DEVICE_ACCEPTANCE !== 'true' ||
    Object.keys(process.env).some(k =>
      /^(STRIPE_|FARMPRO_STRIPE_|FARMPRO_QR_|FARMPRO_BANK_|FARMPRO_OPERATOR_|RESEND_|OPENAI_|LINE_LOGIN_|FARMPRO_LINE_|DATABASE_URL$)/.test(k) && !!process.env[k]))
  throw new Error('PUSH_DEVICE_ISOLATION_REQUIRED');
const fixtures = [
  { farmId: 'farm-device-iphone-test', farmName: 'iPhone通知試験農場（架空）', name: 'iPhone試験', email: 'push-iphone@example.invalid', role: 'owner' as const, plan: 'standard' as const, count: 1 },
  { farmId: 'farm-device-android-test', farmName: 'Android通知試験農場（架空）', name: 'Android試験', email: 'push-android@example.invalid', role: 'owner' as const, plan: 'pro' as const, count: 2 },
];
const passwords = [process.env.PUSH_DEVICE_IPHONE_PASSWORD, process.env.PUSH_DEVICE_ANDROID_PASSWORD];
if (passwords.some(v => !v || v.length < 20) || passwords[0] === passwords[1])
  throw new Error('PUSH_DEVICE_FIXTURE_PASSWORD_REQUIRED');
process.env.FARMPRO_AUTH_SECRET = process.env.FARMPRO_AUTH_SECRET || crypto.randomBytes(48).toString('hex');
const { createUser, authenticate } = await import('./authStore');
const { syncSchedule } = await import('./scheduleSyncStore');
const { runWithFarm } = await import('./farmContext');
const { jstPushDate, collectFarmAlerts } = await import('./automaticPushAlerts');
let users: unknown;
try { users = JSON.parse(await fs.readFile(path.join(root, 'users.json'), 'utf8')); }
catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
if (users !== undefined && (!Array.isArray(users) || users.length !== fixtures.length ||
  !fixtures.every(f => (users as any[]).some(u => u.email === f.email && u.farmId === f.farmId && u.role === f.role && u.plan === f.plan && u.active === true))))
  throw new Error('PUSH_DEVICE_FIXTURE_MISMATCH');
for (let i = 0; i < fixtures.length; i++) {
  const f = fixtures[i];
  if (users === undefined) await createUser({ ...f, password: passwords[i]! });
  if (!await authenticate(f.email, passwords[i]!)) throw new Error('PUSH_DEVICE_FIXTURE_AUTH');
  if (users === undefined) {
    await runWithFarm(f.farmId, async () => {
      for (let j = 1; j <= f.count; j++) {
        const id = 'schedule:' + (9000 + j);
        await syncSchedule(id, { id, title: '通知試験の架空予定 ' + j, scheduleType: 'その他',
          dueDate: jstPushDate().date, status: '未完了', note: '実データではありません' });
      }
    });
  }
  const count = (await runWithFarm(f.farmId, () => collectFarmAlerts(jstPushDate().date))).length;
  console.log('PUSH_DEVICE_FIXTURE:', f.plan, 'expected=' + f.count, 'count=' + count);
  if (count !== f.count) throw Error('PUSH_DEVICE_FIXTURE_ALERT_COUNT');
}
console.log('PUSH_DEVICE_SANDBOX_READY: 2 synthetic farms; no live billing credentials; expected schedules 1 and 2');
await import('./app');

// Acceptance-only observability. No endpoints, keys, tokens, identifiers, or
// notification content enter Render logs. Report aggregate status on changes.
let previousDiagnostic = '';
const diagnosticTimer = setInterval(async () => {
  try {
    const data = JSON.parse(await fs.readFile(path.join(root, 'push-daily-attempts.json'), 'utf8'));
    const providers: Record<string, number> = Object.create(null);
    const workers: Record<string, number> = Object.create(null);
    for (const row of Object.values(data.outcomes || {}) as Array<{ status?: string; worker?: {status?: string} }>) {
      const provider = ['reserved','provider_accepted','expired_subscription','rate_limited','provider_rejected','unknown'].includes(row.status || '') ? row.status! : 'unknown';
      const worker = ['shown','expired','binding_mismatch','control_unavailable','show_failed'].includes(row.worker?.status || '') ? row.worker!.status! : 'not_reported';
      providers[provider] = (providers[provider] || 0) + 1;
      workers[worker] = (workers[worker] || 0) + 1;
    }
    if (typeof data.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data.date)) return;
    const diagnostic = JSON.stringify({ date: data.date, providers, workers });
    if (diagnostic !== previousDiagnostic) {
      previousDiagnostic = diagnostic;
      console.log('PUSH_DEVICE_DIAGNOSTIC:', diagnostic);
    }
  } catch { /* No daily attempt yet; never log raw file or error details. */ }
}, 10000);
diagnosticTimer.unref();
