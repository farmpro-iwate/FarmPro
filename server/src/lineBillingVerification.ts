import crypto from 'node:crypto';
import { atomicWrite, lifecycleLock, safeId, strictRead, withdrawalCompletions } from './accountLifecycle';
import { verifyToken } from './authStore';
import { createLineLoginChallenge, exchangeAndVerifyLineCode, makeLineAuthorizationUrl, type LineLoginConfig } from './lineLoginOAuth';

// Isolated server-side foundation only. Do not mount or use to authorize payments
// until legacy email registration/change collision handling and HTTP/session
// isolation acceptance tests are complete. This file never mutates users.json.
const FILE = 'line-billing-verification.json';
const OAUTH_TTL = 10 * 60_000;
const PROOF_TTL = 5 * 60_000;
const PAYMENT_GRANT_TTL = 15 * 60_000;
const CODE_TTL = 10 * 60_000;
const RATE_WINDOW = 60 * 60_000;
const MAX_ATTEMPTS = 5;
const MAX_PER_HOUR = 5;
const LIMIT = 10_000;
const hash = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const random = () => crypto.randomBytes(32).toString('hex');
const hex = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
const ms = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) > 0;
const equal = (a: string, b: string) => hex(a) && hex(b) &&
  crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
type Owner = { userId: string; farmId: string; subjectHash: string };
type Base = Owner & { sessionHash: string; browserHash: string; stateHash: string; expiresAt: number };
type OAuth = Base & { phase: 'oauth' | 'exchanging'; nonce: string; verifier: string; startedAt: number };
type Proof = Base & { phase: 'proof' };
type Email = Base & { phase: 'email'; email: string; salt: string; mac: string; attempts: number };
type Pending = OAuth | Proof | Email;
export type LineTestPaymentChoice = { method:'card'|'bank'; plan:'standard'|'pro' };
export type LineTestPaymentIntent = LineTestPaymentChoice & { id:string; email:string };
type Contact = Owner & { email: string; verifiedAt: number; grant?: { sessionHash:string; browserHash:string; expiresAt:number; intent?: LineTestPaymentIntent } };
type Send = { userId: string; addressHash: string; at: number };
type Revoked = { sessionHash: string; expiresAt: number };
type Store = { version: 1; pending: Pending[]; contacts: Contact[]; sends: Send[]; revokedSessions: Revoked[] };

function emailAddress(value: unknown) {
  if (typeof value !== 'string') throw new Error('BILLING_EMAIL_INVALID');
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(email) ||
      email.split('@')[0].length > 64 || email.startsWith('.') || email.split('@')[0].endsWith('.') || email.includes('..')) {
    throw new Error('BILLING_EMAIL_INVALID');
  }
  return email;
}
const validEmail = (s: unknown) => { try { return emailAddress(s) === s; } catch { return false; } };
const validOwner = (o: Owner) => o && safeId(o.userId) && safeId(o.farmId) && hex(o.subjectHash);
function parse(value: unknown): Store {
  if (value === undefined) return { version: 1, pending: [], contacts: [], sends: [], revokedSessions: [] };
  const previous = value as Store;
  // Old ledgers never had revocations. Do not accept a corrupt present field.
  const s = previous && !Object.prototype.hasOwnProperty.call(previous, 'revokedSessions') ? { ...previous, revokedSessions: [] } : previous;
  if (!s || s.version !== 1 || !Array.isArray(s.pending) || !Array.isArray(s.contacts) || !Array.isArray(s.sends) || !Array.isArray(s.revokedSessions) ||
      [s.pending, s.contacts, s.sends, s.revokedSessions].some(a => a.length > LIMIT)) throw new Error('BILLING_STORE_INVALID');
  const owners = new Set<string>(), states = new Set<string>(), contactOwners = new Set<string>(), addresses = new Set<string>();
  for (const p of s.pending) {
    if (!validOwner(p) || !hex(p.sessionHash) || !hex(p.browserHash) || !hex(p.stateHash) || !ms(p.expiresAt) ||
        owners.has(p.userId) || states.has(p.stateHash)) throw new Error('BILLING_STORE_INVALID');
    if (p.phase === 'oauth' || p.phase === 'exchanging') {
      if (!hex(p.nonce) || !hex(p.verifier) || !ms(p.startedAt) || p.expiresAt !== p.startedAt + OAUTH_TTL) throw new Error('BILLING_STORE_INVALID');
    } else if (p.phase === 'email') {
      if (!validEmail(p.email) || !hex(p.salt) || !hex(p.mac) || !Number.isInteger(p.attempts) || p.attempts < 0 || p.attempts >= MAX_ATTEMPTS) throw new Error('BILLING_STORE_INVALID');
    } else if (p.phase !== 'proof') throw new Error('BILLING_STORE_INVALID');
    owners.add(p.userId); states.add(p.stateHash);
  }
  for (const c of s.contacts) {
    if (!validOwner(c) || !validEmail(c.email) || !ms(c.verifiedAt) || contactOwners.has(c.userId) || addresses.has(c.email)) throw new Error('BILLING_STORE_INVALID');
    if (c.grant !== undefined) {
      const g=c.grant;
      if(!g||!hex(g.sessionHash)||!hex(g.browserHash)||!ms(g.expiresAt)||
        (g.intent!==undefined&&(!g.intent||!hex(g.intent.id)||g.intent.email!==c.email||
          !['card','bank'].includes(g.intent.method)||!['standard','pro'].includes(g.intent.plan)))) throw new Error('BILLING_STORE_INVALID');
    }
    contactOwners.add(c.userId); addresses.add(c.email);
  }
  for (const row of s.sends) {
    if (!row || !safeId(row.userId) || !hex(row.addressHash) || !ms(row.at)) throw new Error('BILLING_STORE_INVALID');
  }
  const revoked = new Set<string>();
  for (const row of s.revokedSessions) {
    if (!row || !hex(row.sessionHash) || !ms(row.expiresAt) || revoked.has(row.sessionHash)) throw new Error('BILLING_STORE_INVALID');
    revoked.add(row.sessionHash);
  }
  if (s.pending.some(p => revoked.has(p.sessionHash))) throw new Error('BILLING_STORE_INVALID');
  return s;
}
async function load(root: string) { return parse(await strictRead(root, FILE, true)); }
/** Called only inside the users.json lifecycle lock, before a new or changed
 * login email is committed. Pending codes do not reserve another person's
 * address; only a verified contact is exclusive. Never use this in login or
 * password reset lookup. */
export async function assertLegacyLoginEmailsAvailable(root: string, emails: string[]) {
  if (!emails.length) return;
  const s = await load(root);
  const candidates = new Set(emails.map(email => email.trim().toLowerCase()));
  if (s.contacts.some(contact => candidates.has(contact.email))) throw new Error('EMAIL_ALREADY_EXISTS');
}
async function save(root: string, s: Store) { await atomicWrite(root, FILE, parse(s)); }
function prune(s: Store, now: number) {
  s.pending = s.pending.filter(p => p.expiresAt > now);
  s.sends = s.sends.filter(p => p.at > now - RATE_WINDOW);
  s.revokedSessions = s.revokedSessions.filter(p => p.expiresAt > now);
}
function sameOwner(a: Owner, b: Owner) {
  return a.userId === b.userId && a.farmId === b.farmId && equal(a.subjectHash, b.subjectHash);
}
async function ownerAt(root: string, userId: string, farmId: string): Promise<Owner> {
  const users: unknown = await strictRead(root, 'users.json');
  if (!Array.isArray(users) || (await withdrawalCompletions(root)).some(w => w.userId === userId || w.farmId === farmId)) {
    throw new Error('BILLING_OWNER_UNAVAILABLE');
  }
  const matches = users.filter(u => u?.id === userId);
  const u = matches[0];
  if (matches.length !== 1 || u.farmId !== farmId || u.active !== true || u.role !== 'owner' ||
      u.loginMethod !== 'line' || typeof u.lineSubject !== 'string' || !/^[a-zA-Z0-9_-]{1,255}$/.test(u.lineSubject) ||
      users.filter(v => v?.lineSubject === u.lineSubject).length !== 1 || u.email || u.passwordHash || u.passwordSalt) {
    throw new Error('BILLING_OWNER_UNAVAILABLE');
  }
  const bindings = await strictRead(root, 'line-identity-bindings.json', true);
  if (bindings !== undefined && (bindings?.version !== 1 || !Array.isArray(bindings.bindings) ||
      bindings.bindings.some((b: {userId?: string; subject?: string}) => !b || b.userId === userId || b.subject === u.lineSubject))) {
    throw new Error('BILLING_OWNER_UNAVAILABLE');
  }
  return { userId, farmId, subjectHash: hash(u.lineSubject) };
}
async function authenticatedOwner(root: string, token: string) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) throw new Error('BILLING_SESSION_INVALID');
  const user = await verifyToken(token, { readOnly: true });
  if (!user) throw new Error('BILLING_SESSION_INVALID');
  // The payload is read only after signature/owner verification. Require a
  // newly issued unique session for billing; older tokens still log in normally.
  const payload = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8'));
  if (!hex(payload.sessionId) || !ms(payload.expiresAt) || payload.expiresAt <= Date.now())
    throw new Error('BILLING_SESSION_INVALID');
  return { owner: await ownerAt(root, user.id, user.farmId), expiresAt: payload.expiresAt as number };
}
function assertSessionUsable(s: Store, token: string) {
  if (s.revokedSessions.some(p => equal(p.sessionHash, hash(token)))) throw new Error('BILLING_SESSION_REVOKED');
}
/** For the future authenticated logout endpoint. Invalidates billing authority
 * only, atomically with proof removal. Does not change ordinary login behavior. */
export async function revokeLineBillingSession(token: string) {
  return lifecycleLock(async root => {
    const { expiresAt } = await authenticatedOwner(root, token);
    const s = await load(root); prune(s, Date.now());
    const sessionHash = hash(token);
    if (!s.revokedSessions.some(p => equal(p.sessionHash, sessionHash))) s.revokedSessions.push({ sessionHash, expiresAt });
    s.pending = s.pending.filter(p => !equal(p.sessionHash, sessionHash));
    for (const c of s.contacts) if(c.grant&&equal(c.grant.sessionHash,sessionHash))delete c.grant;
    await save(root, s);
  });
}
function bound(p: Pending, owner: Owner, token: string, browserSecret: string) {
  return hex(browserSecret) && sameOwner(p, owner) && equal(p.sessionHash, hash(token)) &&
    equal(p.browserHash, hash(browserSecret));
}
function base(p: Pending): Base {
  const { userId, farmId, subjectHash, sessionHash, browserHash, stateHash, expiresAt } = p;
  return { userId, farmId, subjectHash, sessionHash, browserHash, stateHash, expiresAt };
}
async function assertAddressAvailable(root: string, s: Store, owner: Owner, email: string) {
  const users: unknown = await strictRead(root, 'users.json');
  if (!Array.isArray(users) || users.some(u => typeof u?.email === 'string' && u.email.trim().toLowerCase() === email) ||
      s.contacts.some(c => c.email === email && !sameOwner(c, owner))) throw new Error('BILLING_EMAIL_UNAVAILABLE');
}
function codeMac(code: string, salt: string, stateHash: string) {
  // Unlike a bare hash of six digits, the server secret prevents offline guessing.
  const secret = process.env.FARMPRO_AUTH_SECRET?.trim();
  if (!secret) throw new Error('BILLING_SECRET_REQUIRED');
  return crypto.createHmac('sha256', secret).update('line-billing-code-v1\0' + stateHash + '\0' + salt + '\0' + code).digest('hex');
}

/** Server-only result: set browserSecret in a Secure HttpOnly cookie, never expose it to JS. */
export async function beginLineBillingReauthentication(config: LineLoginConfig, token: string) {
  return lifecycleLock(async root => {
    const { owner } = await authenticatedOwner(root, token);
    const now = Date.now(), browserSecret = random(), verifier = random();
    const challenge = createLineLoginChallenge();
    const authorizationUrl = makeLineAuthorizationUrl(config, challenge, { codeVerifier: verifier });
    const s = await load(root); prune(s, now); assertSessionUsable(s, token);
    s.pending = s.pending.filter(p => p.userId !== owner.userId);
    s.pending.push({ ...owner, phase: 'oauth', sessionHash: hash(token), browserHash: hash(browserSecret),
      stateHash: hash(challenge.state), nonce: challenge.nonce, verifier, startedAt: now, expiresAt: now + OAUTH_TTL });
    await save(root, s);
    return { authorizationUrl, browserSecret };
  });
}

/** Exchange only once, then recheck current owner/withdrawals after the network request. */
export async function completeLineBillingReauthentication(config: LineLoginConfig, state: string, browserSecret: string, code: string) {
  if (!hex(state) || !hex(browserSecret) || !code) throw new Error('BILLING_REAUTH_INVALID');
  const staged = await lifecycleLock(async root => {
    const s = await load(root); prune(s, Date.now());
    const p = s.pending.find(v => v.stateHash === hash(state));
    if (!p || p.phase !== 'oauth' || !equal(p.browserHash, hash(browserSecret))) throw new Error('BILLING_REAUTH_INVALID');
    if (!sameOwner(p, await ownerAt(root, p.userId, p.farmId))) throw new Error('BILLING_OWNER_UNAVAILABLE');
    p.phase = 'exchanging'; await save(root, s); return p;
  });
  const verified = await exchangeAndVerifyLineCode(config, code, staged.nonce, { codeVerifier: staged.verifier, startedAt: staged.startedAt });
  await lifecycleLock(async root => {
    const now = Date.now(), s = await load(root); prune(s, now);
    const p = s.pending.find(v => v.stateHash === staged.stateHash);
    if (!p || p.phase !== 'exchanging' || !equal(p.subjectHash, hash(verified.subject)) ||
        !sameOwner(p, await ownerAt(root, p.userId, p.farmId))) throw new Error('BILLING_REAUTH_INVALID');
    s.pending = s.pending.map(v => v === p ? { ...base(p), phase: 'proof', expiresAt: now + PROOF_TTL } : v);
    await save(root, s);
  });
}

/** Consumes proof once. Return code ONLY to a server-side mail adapter, never to an HTTP response. */
export async function issueLineBillingEmailCode(token: string, browserSecret: string, address: string) {
  const email = emailAddress(address);
  return lifecycleLock(async root => {
    const now = Date.now(), { owner } = await authenticatedOwner(root, token), s = await load(root); prune(s, now); assertSessionUsable(s, token);
    const p = s.pending.find(v => v.userId === owner.userId);
    if (!p || p.phase !== 'proof' || !bound(p, owner, token, browserSecret)) throw new Error('BILLING_REAUTH_REQUIRED');
    await assertAddressAvailable(root, s, owner, email);
    const addressHash = hash(email);
    const own = s.sends.filter(v => v.userId === owner.userId), to = s.sends.filter(v => v.addressHash === addressHash);
    if (own.length >= MAX_PER_HOUR || to.length >= MAX_PER_HOUR ||
        [...own, ...to].some(v => v.at > now - 60_000)) throw new Error('BILLING_EMAIL_RATE_LIMIT');
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0'), salt = random();
    s.pending = s.pending.map(v => v === p ? { ...base(p), phase: 'email', email, salt,
      mac: codeMac(code, salt, p.stateHash), attempts: 0, expiresAt: now + CODE_TTL } : v);
    s.sends.push({ userId: owner.userId, addressHash, at: now });
    await save(root, s);
    return { email, code };
  });
}

/** Atomic consume + contact commit. No login credential/plan/contract writes or payment authorization. */
export async function confirmLineBillingEmail(token: string, browserSecret: string, code: string) {
  return lifecycleLock(async root => {
    const now = Date.now(), { owner } = await authenticatedOwner(root, token), s = await load(root); prune(s, now); assertSessionUsable(s, token);
    const p = s.pending.find(v => v.userId === owner.userId);
    if (!p || p.phase !== 'email' || !bound(p, owner, token, browserSecret)) throw new Error('BILLING_CODE_UNAVAILABLE');
    if (!/^\d{6}$/.test(code) || !equal(p.mac, codeMac(code, p.salt, p.stateHash))) {
      if (++p.attempts >= MAX_ATTEMPTS) s.pending = s.pending.filter(v => v !== p);
      await save(root, s);
      throw new Error('BILLING_CODE_INVALID');
    }
    await assertAddressAvailable(root, s, owner, p.email);
    const contact:Contact = { ...owner, email: p.email, verifiedAt: now,
      grant:{sessionHash:hash(token),browserHash:hash(browserSecret),expiresAt:now+PAYMENT_GRANT_TTL} };
    s.contacts = [...s.contacts.filter(v => v.userId !== owner.userId), contact];
    s.pending = s.pending.filter(v => v !== p);
    await save(root, s);
    return { email: contact.email, verifiedAt: contact.verifiedAt };
  });
}



/** Reserve one isolated test payment intent. No login, plan or contract is written.
 * The same verified browser/session can safely retry the same choice; another
 * session, browser, plan or method cannot reuse it. */
export async function reserveLineTestPayment(token:string,browserSecret:string,choice:LineTestPaymentChoice):Promise<LineTestPaymentIntent>{
  if(!hex(browserSecret)||!['card','bank'].includes(choice.method)||!['standard','pro'].includes(choice.plan))
    throw Error('BILLING_PAYMENT_INVALID');
  return lifecycleLock(async root=>{
    const now=Date.now(),{owner}=await authenticatedOwner(root,token),s=await load(root);
    prune(s,now);assertSessionUsable(s,token);
    const contact=s.contacts.find(c=>sameOwner(c,owner)),g=contact?.grant;
    if(!contact||!g||g.expiresAt<=now||!equal(g.sessionHash,hash(token))||!equal(g.browserHash,hash(browserSecret)))
      throw Error('BILLING_REAUTH_REQUIRED');
    await assertAddressAvailable(root,s,owner,contact.email);
    if(g.intent){
      if(g.intent.method!==choice.method||g.intent.plan!==choice.plan)throw Error('BILLING_PAYMENT_ALREADY_RESERVED');
      return {...g.intent};
    }
    g.intent={id:random(),email:contact.email,method:choice.method,plan:choice.plan};
    await save(root,s);return {...g.intent};
  });
}


export async function readReservedLineTestPayment(token:string,browserSecret:string):Promise<LineTestPaymentIntent>{
  return lifecycleLock(async root=>{
    const now=Date.now(),{owner}=await authenticatedOwner(root,token),s=await load(root);
    prune(s,now); assertSessionUsable(s,token);
    const c=s.contacts.find(v=>sameOwner(v,owner)),g=c?.grant;
    if(!c||!g||!g.intent||g.expiresAt<=now||!hex(browserSecret)||!equal(g.sessionHash,hash(token))||!equal(g.browserHash,hash(browserSecret)))
      throw Error('BILLING_REAUTH_REQUIRED');
    await assertAddressAvailable(root,s,owner,c.email);return {...g.intent};
  });
}
