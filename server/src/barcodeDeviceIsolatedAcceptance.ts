import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

// Acceptance-only entrypoint. Never use this branch as a production release.
const acceptanceOrigin = 'https://farmpro-feed-barcode-test-20261222.onrender.com';
const acceptanceRoot = '/tmp/farmpro-feed-barcode-20261222';
function assertBarcodeDeviceIsolation() {
  if (process.env.FARMPRO_BARCODE_DEVICE_ACCEPTANCE !== 'true' ||
      process.env.RENDER_EXTERNAL_URL !== acceptanceOrigin ||
      process.env.FARMPRO_ALLOWED_ORIGIN !== acceptanceOrigin ||
      process.env.FARMPRO_DATA_DIR !== acceptanceRoot ||
      process.env.RENDER_GIT_BRANCH !== 'agent/feed-barcode-device-isolated-20261222' ||
      process.env.NODE_ENV !== 'production' ||
      Object.keys(process.env).some(k => /^(STRIPE_|FARMPRO_STRIPE_|FARMPRO_QR_|FARMPRO_BANK_|FARMPRO_OPERATOR_|RESEND_|OPENAI_|LINE_LOGIN_|FARMPRO_LINE_|DATABASE_URL$|VAPID_|FARMPRO_PUSH_|SMTP_|SENDGRID_|MAILGUN_)/.test(k) && !!process.env[k])) {
    throw new Error('BARCODE_DEVICE_ISOLATION_REQUIRED');
  }
}

assertBarcodeDeviceIsolation();
const password = process.env.BARCODE_DEVICE_PASSWORD;
if (!password || password.length < 20) throw new Error('BARCODE_DEVICE_FIXTURE_PASSWORD_REQUIRED');
process.env.FARMPRO_AUTH_SECRET = crypto.randomBytes(48).toString('hex');

const {createUser, authenticate} = await import('./authStore');
const {syncMasterRecord, listSyncedMasterRecords} = await import('./masterRecordSyncStore');
const {runWithFarm} = await import('./farmContext');
const fixture = {farmId:'farm-barcode-device-test',farmName:'バーコード試験農場（架空）',name:'バーコード試験',email:'barcode-test@example.invalid',role:'owner' as const,plan:'standard' as const};
let users: unknown;
try { users = JSON.parse(await fs.readFile(path.join(acceptanceRoot,'users.json'),'utf8')); }
catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
if (users !== undefined && (!Array.isArray(users) || users.length !== 1 ||
  !users.some(u => u.email === fixture.email && u.farmId === fixture.farmId && u.role === fixture.role && u.plan === fixture.plan && u.active === true))) {
  throw new Error('BARCODE_DEVICE_FIXTURE_MISMATCH');
}
if (users === undefined) await createUser({...fixture,password});
if (!await authenticate(fixture.email,password)) throw new Error('BARCODE_DEVICE_FIXTURE_AUTH');
if (users === undefined) {
  await runWithFarm(fixture.farmId, async () => {
    await syncMasterRecord('fixture-feed-unassigned',{id:'fixture-feed-unassigned',category:'feed',name:'試験飼料（JAN未登録）',code:'TEST-FEED-001',active:true});
    await syncMasterRecord('fixture-feed-assigned',{id:'fixture-feed-assigned',category:'feed',name:'試験飼料（JAN登録済み）',barcode:'00000017',active:true});
  });
}
// Seven dedicated synthetic masters permit a physical 6+1 print check.
await runWithFarm(fixture.farmId, async () => {
  const existing = await listSyncedMasterRecords();
  for (let i = 1; i <= 7; i++) {
    const suffix = String(i).padStart(2, '0');
    const id = 'fixture-feed-batch-print-' + suffix;
    const name = '一覧印刷試験飼料 ' + suffix;
    const rows = existing.filter(row => row.id === id);
    if (rows.length) {
      if (rows.length !== 1 || rows[0].category !== 'feed' || rows[0].name !== name ||
          rows[0].active !== true || rows[0].deletedAt) throw new Error('BATCH_PRINT_FIXTURE_MISMATCH');
      continue;
    }
    const now = new Date().toISOString();
    await syncMasterRecord(id, { id, category: 'feed', name, active: true, createdAt: now, updatedAt: now, cloudUpdatedAt: now }, { createOnly: true });
  }
});
console.log('FEED_QR_BATCH_FIXTURE_READY: seven synthetic print masters');
// Enable QR parsing/label issuance only for this already verified synthetic farm.
process.env.FARMPRO_QR_PILOT_FARM_ID = fixture.farmId;
process.env.FARMPRO_QR_PILOT_UNTIL = new Date(Date.now() + 30*24*60*60*1000).toISOString();
console.log('FEED_QR_DEVICE_FIXTURE_READY: isolated pilot for synthetic farm only');
console.log('BARCODE_DEVICE_SANDBOX_READY: one synthetic Standard farm; no live credentials or external integrations');
await import('./app');
