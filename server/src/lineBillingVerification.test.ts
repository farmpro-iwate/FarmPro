import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createToken, createVerifiedUser, updateUserEmailById, emailExists, type AuthUser } from './authStore';
import { createLineLoginChallenge, makeLineAuthorizationUrl, exchangeAndVerifyLineCode } from './lineLoginOAuth';
import { beginLineBillingReauthentication as begin, completeLineBillingReauthentication as complete,
  issueLineBillingEmailCode as issue, confirmLineBillingEmail as confirm, revokeLineBillingSession as revoke } from './lineBillingVerification';

const config = { clientId: 'test-channel', clientSecret: 'not-real', redirectUri: 'https://isolated.example/api/auth/line/billing/callback' };
const users = [
  { id: 'line-a', farmId: 'farm-a', name: 'A', farmName: 'A', active: true, role: 'owner', loginMethod: 'line', lineSubject: 'subject-a', plan: 'free' },
  { id: 'line-b', farmId: 'farm-b', name: 'B', farmName: 'B', active: true, role: 'owner', loginMethod: 'line', lineSubject: 'subject-b', plan: 'free' },
  { id: 'email-c', farmId: 'farm-c', name: 'C', farmName: 'C', active: true, role: 'owner', email: 'existing@example.test', passwordSalt: 'test', passwordHash: 'test', plan: 'standard' },
];
const tokenFor = (user = users[0]) => createToken(user as unknown as AuthUser);
const secret = () => crypto.randomBytes(32).toString('hex');
const stateOf = (url: string) => new URL(url).searchParams.get('state')!;
const FILE = 'line-billing-verification.json';

async function isolated(run: (root: string, provider: { subject: string; stale: boolean; missing: boolean; invalid: boolean; future: boolean; calls: number; params: URLSearchParams[] }) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-line-billing-'));
  const prior = { dir: process.env.FARMPRO_DATA_DIR, secret: process.env.FARMPRO_AUTH_SECRET };
  const originalFetch = globalThis.fetch;
  const provider = { subject: 'subject-a', stale: false, missing: false, invalid: false, future: false, calls: 0, params: [] as URLSearchParams[] };
  let nonce = '';
  globalThis.fetch = (async (url, init) => {
    const params = new URLSearchParams(init?.body as URLSearchParams); provider.params.push(params);
    if (String(url).endsWith('/token')) {
      provider.calls++;
      return Response.json({ id_token: 'mock-verified-id-token' });
    }
    assert.ok(String(url).endsWith('/verify'));
    nonce = params.get('nonce')!;
    return Response.json({ sub: provider.subject, iss: 'https://access.line.me', aud: config.clientId,
      exp: Math.floor(Date.now()/1000)+120, nonce,
      ...(provider.missing ? {} : { auth_time: provider.invalid ? 'invalid' : Math.floor(Date.now()/1000) - (provider.stale ? 120 : 0) + (provider.future ? 120 : 0) }) });
  }) as typeof fetch;
  process.env.FARMPRO_DATA_DIR = root;
  process.env.FARMPRO_AUTH_SECRET = 'isolated-test-secret-only';
  try {
    await fs.writeFile(path.join(root, 'users.json'), JSON.stringify(users));
    await run(root, provider);
  } finally {
    globalThis.fetch = originalFetch;
    if (prior.dir === undefined) delete process.env.FARMPRO_DATA_DIR; else process.env.FARMPRO_DATA_DIR = prior.dir;
    if (prior.secret === undefined) delete process.env.FARMPRO_AUTH_SECRET; else process.env.FARMPRO_AUTH_SECRET = prior.secret;
    await fs.rm(root, { recursive: true, force: true });
  }
}
async function proof(token: string) {
  const c = await begin(config, token);
  await complete(config, stateOf(c.authorizationUrl), c.browserSecret, 'mock-code');
  return c;
}

test('fresh LINE OAuth + PKCE, exact bearer and browser binding, one-time email proof; no credential changes', async () => isolated(async (root, provider) => {
  const token = tokenFor();
  await new Promise(resolve => setTimeout(resolve, 5));
  const secondToken = tokenFor();
  assert.notEqual(token, secondToken);
  const c = await begin(config, token), u = new URL(c.authorizationUrl);
  assert.equal(u.searchParams.get('prompt'), 'login');
  assert.equal(u.searchParams.get('max_age'), '1');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('scope'), 'openid profile');
  const state = stateOf(c.authorizationUrl);
  await assert.rejects(complete(config, state, secret(), 'mock-code'), /BILLING_REAUTH_INVALID/);
  assert.equal(provider.calls, 0);
  await complete(config, state, c.browserSecret, 'mock-code');
  const verifier = provider.params[0].get('code_verifier')!;
  assert.equal(u.searchParams.get('code_challenge'), crypto.createHash('sha256').update(verifier).digest('base64url'));
  await assert.rejects(complete(config, state, c.browserSecret, 'mock-code'), /BILLING_REAUTH_INVALID/);
  await assert.rejects(issue(secondToken, c.browserSecret, 'bill@example.test'), /BILLING_REAUTH_REQUIRED/);
  await assert.rejects(issue(tokenFor(users[1]), c.browserSecret, 'bill@example.test'), /BILLING_REAUTH_REQUIRED/);
  await assert.rejects(issue(token, secret(), 'bill@example.test'), /BILLING_REAUTH_REQUIRED/);
  await assert.rejects(issue(token, c.browserSecret, 'existing@example.test'), /BILLING_EMAIL_UNAVAILABLE/);
  const result = await issue(token, c.browserSecret, ' BILL@example.test ');
  assert.equal(result.email, 'bill@example.test');
  assert.match(result.code, /^\d{6}$/);
  await assert.rejects(issue(token, c.browserSecret, 'bill@example.test'), /BILLING_REAUTH_REQUIRED/);
  const pending = JSON.parse(await fs.readFile(path.join(root, FILE), 'utf8'));
  assert.equal(pending.pending[0].code, undefined);
  assert.notEqual(pending.pending[0].mac, result.code);
  assert.equal(pending.pending[0].nonce, undefined);
  assert.equal(pending.pending[0].verifier, undefined);
  assert.equal(pending.pending[0].sessionHash, crypto.createHash('sha256').update(token).digest('hex'));
  await assert.rejects(confirm(secondToken, c.browserSecret, result.code), /BILLING_CODE_UNAVAILABLE/);
  const outcomes = await Promise.allSettled([confirm(token, c.browserSecret, result.code), confirm(token, c.browserSecret, result.code)]);
  assert.equal(outcomes.filter(x => x.status === 'fulfilled').length, 1);
  const ledger = JSON.parse(await fs.readFile(path.join(root, FILE), 'utf8'));
  assert.equal(ledger.pending.length, 0);
  assert.equal(ledger.contacts.length, 1);
  assert.equal(ledger.contacts[0].userId, 'line-a');
  assert.equal(ledger.contacts[0].farmId, 'farm-a');
  assert.equal(ledger.contacts[0].email, result.email);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, 'users.json'), 'utf8')), users);
}));

test('wrong LINE subject and missing, stale, invalid or future auth_time cannot produce a proof', async () => isolated(async (_root, provider) => {
  const token = tokenFor();
  for (const kind of ['subject', 'stale', 'missing', 'invalid', 'future']) {
    provider.subject = kind === 'subject' ? 'subject-b' : 'subject-a';
    provider.stale = kind === 'stale'; provider.missing = kind === 'missing';
    provider.invalid = kind === 'invalid';
    provider.future = kind === 'future';
    const c = await begin(config, token);
    await assert.rejects(complete(config, stateOf(c.authorizationUrl), c.browserSecret, 'mock-code'),
      new RegExp(kind === 'subject' ? 'BILLING_REAUTH_INVALID' : 'LINE_REAUTH_AUTH_TIME_' + kind.toUpperCase()));
    await assert.rejects(issue(token, c.browserSecret, 'bill@example.test'), /BILLING_REAUTH_REQUIRED/);
    await assert.rejects(complete(config, stateOf(c.authorizationUrl), c.browserSecret, 'mock-code'), /BILLING_REAUTH_INVALID/);
  }
}));

test('five wrong email codes exhaust challenge, reauth cannot bypass resend cooldown', async () => isolated(async () => {
  const token = tokenFor(), c = await proof(token), result = await issue(token, c.browserSecret, 'bill@example.test');
  const incorrect = result.code === '000000' ? '000001' : '000000';
  for (let i = 0; i < 5; i++) await assert.rejects(confirm(token, c.browserSecret, incorrect), /BILLING_CODE_INVALID/);
  await assert.rejects(confirm(token, c.browserSecret, result.code), /BILLING_CODE_UNAVAILABLE/);
  const latest = await proof(token);
  await assert.rejects(issue(token, latest.browserSecret, 'another@example.test'), /BILLING_EMAIL_RATE_LIMIT/);
}));

test('legacy email collision introduced after code issue prevents contact commit', async () => isolated(async (root) => {
  const token = tokenFor(), c = await proof(token), result = await issue(token, c.browserSecret, 'bill@example.test');
  const changed = users.map(u => u.id === 'email-c' ? { ...u, email: result.email } : u);
  await fs.writeFile(path.join(root, 'users.json'), JSON.stringify(changed));
  await assert.rejects(confirm(token, c.browserSecret, result.code), /BILLING_EMAIL_UNAVAILABLE/);
  assert.equal(JSON.parse(await fs.readFile(path.join(root, FILE), 'utf8')).contacts.length, 0);
}));

test('withdrawal and stale/expired challenges fail closed; no contact or credentials are recreated', async () => isolated(async (root) => {
  const token = tokenFor(), old = await begin(config, token), current = await begin(config, token);
  await assert.rejects(complete(config, stateOf(old.authorizationUrl), old.browserSecret, 'mock-code'), /BILLING_REAUTH_INVALID/);
  await complete(config, stateOf(current.authorizationUrl), current.browserSecret, 'mock-code');
  const result = await issue(token, current.browserSecret, 'bill@example.test');
  const now = Date.now, original = now();
  try {
    Date.now = () => original + 11 * 60_000;
    await assert.rejects(confirm(token, current.browserSecret, result.code), /BILLING_CODE_UNAVAILABLE/);
  } finally { Date.now = now; }
  await fs.writeFile(path.join(root, 'account-withdrawals.json'), JSON.stringify({ version: 1, operations: [
    { id: 'withdraw-a', userId: 'line-a', farmId: 'farm-a', actorId: 'line-a', status: 'processing', startedAt: new Date().toISOString() }
  ] }));
  await assert.rejects(begin(config, token), /BILLING_SESSION_INVALID/);
  await assert.rejects(confirm(token, current.browserSecret, result.code), /BILLING_SESSION_INVALID/);
  assert.equal(JSON.parse(await fs.readFile(path.join(root, FILE), 'utf8')).contacts.length, 0);
}));

test('corrupt ledger fails closed without resetting existing contacts; email login cannot enter LINE flow', async () => isolated(async (root) => {
  await assert.rejects(begin(config, tokenFor(users[2])), /BILLING_OWNER_UNAVAILABLE/);
  const broken = '{"version":1,"pending":[';
  await fs.writeFile(path.join(root, FILE), broken);
  await assert.rejects(begin(config, tokenFor()), /WITHDRAWAL_STORAGE_UNAVAILABLE/);
  assert.equal(await fs.readFile(path.join(root, FILE), 'utf8'), broken);
}));

test('two farms with pending codes for the same email cannot both commit it', async () => isolated(async (root, provider) => {
  const now = Date.now, original = now();
  const a = tokenFor(users[0]), b = tokenFor(users[1]);
  try {
    const ca = await proof(a);
    const first = await issue(a, ca.browserSecret, 'shared@example.test');
    Date.now = () => original + 61_000;
    provider.subject = 'subject-b';
    const cb = await proof(b);
    const second = await issue(b, cb.browserSecret, 'shared@example.test');
    const results = await Promise.allSettled([
      confirm(a, ca.browserSecret, first.code), confirm(b, cb.browserSecret, second.code)
    ]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    const ledger = JSON.parse(await fs.readFile(path.join(root, FILE), 'utf8'));
    assert.equal(ledger.contacts.length, 1);
    assert.equal(ledger.contacts[0].email, 'shared@example.test');
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, 'users.json'), 'utf8')), users);
  } finally { Date.now = now; }
}));

test('OAuth expiry prevents exchange and proof expiry prevents code issuance', async () => isolated(async (_root, provider) => {
  const token = tokenFor(), original = Date.now, start = original();
  try {
    const expired = await begin(config, token);
    Date.now = () => start + 11 * 60_000;
    await assert.rejects(complete(config, stateOf(expired.authorizationUrl), expired.browserSecret, 'mock-code'), /BILLING_REAUTH_INVALID/);
    assert.equal(provider.calls, 0);
    const c = await proof(token);
    Date.now = () => start + 17 * 60_000;
    await assert.rejects(issue(token, c.browserSecret, 'bill@example.test'), /BILLING_REAUTH_REQUIRED/);
  } finally { Date.now = original; }
}));

test('ordinary LINE login remains unchanged when the new reauthentication options are absent', async () => isolated(async (_root, provider) => {
  provider.missing = true;
  const challenge = createLineLoginChallenge();
  const url = new URL(makeLineAuthorizationUrl(config, challenge));
  assert.equal(url.searchParams.has('prompt'), false);
  assert.equal(url.searchParams.has('max_age'), false);
  assert.equal(url.searchParams.has('code_challenge'), false);
  assert.equal((await exchangeAndVerifyLineCode(config, 'mock-code', challenge.nonce)).subject, 'subject-a');
  assert.equal(provider.params[0].has('code_verifier'), false);
}));


test('verified LINE billing contact cannot become a legacy login email in another farm', async () => isolated(async (root) => {
  const token = tokenFor(), c = await proof(token), result = await issue(token, c.browserSecret, 'bill@example.test');
  await confirm(token, c.browserSecret, result.code);
  const before = await fs.readFile(path.join(root, 'users.json'), 'utf8');
  await assert.rejects(createVerifiedUser({farmId:'farm-new', farmName:'New', name:'New', email:' BILL@example.test ',
    passwordSalt:'test', passwordHash:'test'}), /EMAIL_ALREADY_EXISTS/);
  await assert.rejects(updateUserEmailById('email-c', result.email), /EMAIL_ALREADY_EXISTS/);
  assert.equal(await fs.readFile(path.join(root, 'users.json'), 'utf8'), before);
  assert.equal(await emailExists(result.email), false, 'billing address must never become a password-reset identity');
}));

test('legacy email change and LINE confirmation racing for one address cannot both commit', async () => isolated(async (root) => {
  const token = tokenFor(), c = await proof(token), result = await issue(token, c.browserSecret, 'race@example.test');
  const outcomes = await Promise.allSettled([updateUserEmailById('email-c', result.email), confirm(token, c.browserSecret, result.code)]);
  assert.equal(outcomes.filter(x => x.status === 'fulfilled').length, 1);
  const saved = JSON.parse(await fs.readFile(path.join(root, 'users.json'), 'utf8'));
  const ledger = JSON.parse(await fs.readFile(path.join(root, FILE), 'utf8'));
  assert.equal(saved.filter((u: { email?: string }) => u.email === result.email).length +
    ledger.contacts.filter((v: { email: string }) => v.email === result.email).length, 1);
}));

test('same-millisecond sessions are unique and billing revocation affects only the exact session', async () => isolated(async (root, provider) => {
 const originalNow=Date.now;const instant=originalNow();let first:string,second:string;
 Date.now=()=>instant;
 try {first=tokenFor();second=tokenFor();} finally {Date.now=originalNow;}
 assert.notEqual(first!,second!);
 const c=await begin(config,first!);
 await revoke(first!);await revoke(first!);
 await assert.rejects(complete(config,stateOf(c.authorizationUrl),c.browserSecret,'mock-code'),/BILLING_REAUTH_INVALID/);
 assert.equal(provider.calls,0);
 await assert.rejects(begin(config,first!),/BILLING_SESSION_REVOKED/);
 const newer=await proof(second!);
 const result=await issue(second!,newer.browserSecret,'session@example.test');
 await confirm(second!,newer.browserSecret,result.code);
 const s=JSON.parse(await fs.readFile(path.join(root,FILE),'utf8'));
 assert.equal(s.revokedSessions.length,1);assert.equal(s.contacts.length,1);
}));
test('revocation consumes proof and issued code and prevents re-entry with the old bearer',async()=>isolated(async(root)=>{
 const a=tokenFor(),c=await proof(a);
 await revoke(a);await assert.rejects(issue(a,c.browserSecret,'x@example.test'),/BILLING_SESSION_REVOKED/);
 const b=tokenFor(),d=await proof(b),result=await issue(b,d.browserSecret,'x@example.test');
 await revoke(b);await assert.rejects(confirm(b,d.browserSecret,result.code),/BILLING_SESSION_REVOKED/);
 await assert.rejects(begin(config,b),/BILLING_SESSION_REVOKED/);
 const s=JSON.parse(await fs.readFile(path.join(root,FILE),'utf8'));
 assert.equal(s.pending.length,0);assert.equal(s.contacts.length,0);assert.equal(s.revokedSessions.length,2);
}));
test('old signed tokens remain normal login credentials but cannot start billing reauthentication',async()=>isolated(async()=>{
 const encoded=Buffer.from(JSON.stringify({userId:users[0].id,farmId:users[0].farmId,expiresAt:Date.now()+60000})).toString('base64url');
 const sig=crypto.createHmac('sha256',process.env.FARMPRO_AUTH_SECRET!).update(encoded).digest('base64url');
 const token=encoded+'.'+sig;
 assert.ok(await (await import('./authStore')).verifyToken(token,{readOnly:true}));
 await assert.rejects(begin(config,token),/BILLING_SESSION_INVALID/);
}));

test('logout during the OAuth exchange cannot restore a revoked proof',async()=>isolated(async(root)=>{
 const token=tokenFor(),c=await begin(config,token),original=globalThis.fetch;
 let arrived!:()=>void,release!:()=>void;
 const started=new Promise<void>(r=>arrived=r),resume=new Promise<void>(r=>release=r);
 globalThis.fetch=(async(url,init)=>{
  if(String(url).endsWith('/token')){arrived();await resume;}
  return original(url,init);
 }) as typeof fetch;
 const completing=complete(config,stateOf(c.authorizationUrl),c.browserSecret,'mock-code');
 const checked=assert.rejects(completing,/BILLING_REAUTH_INVALID/);
 await started;try{await revoke(token);}finally{release();}
 await checked;
 const s=JSON.parse(await fs.readFile(path.join(root,FILE),'utf8'));
 assert.equal(s.pending.length,0);assert.equal(s.contacts.length,0);assert.equal(s.revokedSessions.length,1);
}));


test('test payment is bound to verified bearer plus browser, expires, and cannot change plan or method',async()=>isolated(async(root)=>{
 const {reserveLineTestPayment:reserve}=await import('./lineBillingVerification');
 const token=tokenFor(),second=tokenFor(),c=await proof(token);
 const choice={method:'card',plan:'standard'} as const;
 await assert.rejects(reserve(token,c.browserSecret,choice),/BILLING_REAUTH_REQUIRED/);
 const issued=await issue(token,c.browserSecret,'bill@example.test');
 await confirm(token,c.browserSecret,issued.code);
 await assert.rejects(reserve(second,c.browserSecret,choice),/BILLING_REAUTH_REQUIRED/);
 await assert.rejects(reserve(token,secret(),choice),/BILLING_REAUTH_REQUIRED/);
 const a=await reserve(token,c.browserSecret,choice),b=await reserve(token,c.browserSecret,choice);
 assert.deepEqual(a,b);assert.equal(a.email,'bill@example.test');
 await assert.rejects(reserve(token,c.browserSecret,{method:'bank',plan:'standard'}),/BILLING_PAYMENT_ALREADY_RESERVED/);
 await assert.rejects(reserve(token,c.browserSecret,{method:'card',plan:'pro'}),/BILLING_PAYMENT_ALREADY_RESERVED/);
 const now=Date.now;try{const initial=now();Date.now=()=>initial+16*60_000;await assert.rejects(reserve(token,c.browserSecret,choice),/BILLING_REAUTH_REQUIRED/);}finally{Date.now=now;}
 await revoke(token);await assert.rejects(reserve(token,c.browserSecret,choice),/BILLING_SESSION_REVOKED/);
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(root,'users.json'),'utf8')),users);
}));
