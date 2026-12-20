import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

// This startup entrypoint exists on a dedicated disposable sandbox branch only.
// Hard-fail before importing app code if any production or shared storage is used.
const origin = 'https://farmpro-qr-stripe-test-20261220.onrender.com';
const dataDir = '/tmp/farmpro-qr-stripe-isolated-20261220';
const farmId = 'farm-qr-stripe-sandbox-20261220';
const email = 'qr-sandbox@example.com';
if (process.env.RENDER_EXTERNAL_URL !== origin ||
  process.env.NODE_ENV !== 'production' ||
  process.env.FARMPRO_DATA_DIR !== dataDir ||
  process.env.FARMPRO_ALLOWED_ORIGIN !== origin ||
  process.env.FARMPRO_QR_STRIPE_TEST_FARM_ID !== farmId ||
  process.env.FARMPRO_QR_STRIPE_TEST_RETURN_ORIGIN !== origin ||
  process.env.FARMPRO_QR_ADDON_ACCESS_ENABLED === 'true' ||
  process.env.FARMPRO_QR_BANK_APPLICATION_ENABLED === 'true' ||
  process.env.STRIPE_SECRET_KEY || process.env.STRIPE_WEBHOOK_SECRET ||
  process.env.FARMPRO_QR_LEGACY_PROMOTION_REPAIR ||
  process.env.FARMPRO_LINE_SIGNUP_PRODUCTION === 'true' ||
  process.env.FARMPRO_LINE_FULL_APP_PREVIEW === 'true') {
  throw Error('QR_SANDBOX_ISOLATION_REQUIRED');
}
if (process.env.FARMPRO_QR_STRIPE_TEST_ENABLED === 'true' &&
    !process.env.FARMPRO_QR_STRIPE_TEST_KEY?.startsWith('sk_test_')) throw Error('QR_SANDBOX_TEST_KEY_REQUIRED');
const password = process.env.FARMPRO_QR_TEST_FIXTURE_PASSWORD || crypto.randomBytes(32).toString('hex');
if (password.length < 16) throw Error('QR_SANDBOX_FIXTURE_PASSWORD_TOO_SHORT');
process.env.FARMPRO_AUTH_SECRET ||= crypto.randomBytes(48).toString('hex');
const { createUser, updateUserPasswordById } = await import('./authStore');
const { runWithFarm } = await import('./farmContext');
const { QR_CONTRACT_FILE, readQrLedger } = await import('./qrContractLedger');
const { writeJson } = await import('./jsonStore');
const { loadCanceledQrSandboxFixture } = await import('./qrStripeSandboxRestore');
const { processQrCardTestEvent } = await import('./qrStripeCardTest');
const restoreId=process.env.FARMPRO_QR_SANDBOX_RESTORE_SUBSCRIPTION;
const restore=restoreId && await runWithFarm(farmId,readQrLedger)===undefined
  ? await loadCanceledQrSandboxFixture(restoreId) : null;
let users: unknown;
try { users = JSON.parse(await fs.readFile(path.join(dataDir,'users.json'),'utf8')); }
catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
if (users === undefined) {
  await createUser({farmId, farmName:'QR決済試験農場（架空）', name:'試験利用者', email, password, role:'owner', plan:'standard'});
  if(restore){
    // Only the just-created fictitious fixture is rebound, never existing users.
    const created=JSON.parse(await fs.readFile(path.join(dataDir,'users.json'),'utf8'));
    if(!Array.isArray(created)||created.length!==1||created[0]?.farmId!==farmId||created[0]?.email!==email||
       created[0]?.role!=='owner'||created[0]?.plan!=='standard')throw Error('QR_SANDBOX_FIXTURE_MISMATCH');
    await writeJson('users.json',[{...created[0],id:restore.userId}]);
  }
} else {
  if (!Array.isArray(users) || users.length !== 1 || users[0]?.farmId !== farmId ||
      users[0]?.email !== email || users[0]?.role !== 'owner' || users[0]?.plan !== 'standard') throw Error('QR_SANDBOX_FIXTURE_MISMATCH');
  if(restore&&users[0].id!==restore.userId)throw Error('QR_SANDBOX_RESTORE_FIXTURE_MISMATCH');
  if (process.env.FARMPRO_QR_TEST_FIXTURE_PASSWORD) await updateUserPasswordById(users[0].id,password);
}
if(restore){
  await runWithFarm(farmId,()=>writeJson(QR_CONTRACT_FILE,restore.ledger));
  const result=await processQrCardTestEvent(restore.event);
  if(result!=='applied')throw Error('QR_SANDBOX_RESTORE_FAILED');
  console.log('QR sandbox: verified canceled Stripe attempt restored; access remains disabled');
}
await import('./app');
