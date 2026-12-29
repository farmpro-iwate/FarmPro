import crypto from 'node:crypto';
import { readJson, writeJson } from './jsonStore';
import { runtimeRoot, strictRead, withdrawalCompletions } from './accountLifecycle';

export type FarmProPlanId = 'free' | 'standard' | 'pro';

export type FarmProUser = {
  id: string;
  farmId: string;
  farmName: string;
  name: string;
  email: string;
  passwordSalt: string;
  passwordHash: string;
  role: 'owner' | 'member';
  active: boolean;
  plan?: FarmProPlanId;
};

export type AuthUser = Omit<FarmProUser, 'passwordSalt' | 'passwordHash' | 'plan'> & {
  plan: FarmProPlanId;
};

export type CreateUserInput = {
  farmId: string;
  farmName: string;
  name: string;
  email: string;
  password: string;
  role?: 'owner' | 'member';
  plan?: FarmProPlanId;
};

export type CreateVerifiedUserInput = Omit<CreateUserInput, 'password'> & {
  passwordSalt: string;
  passwordHash: string;
};

type TokenPayload = {
  userId: string;
  farmId: string;
  expiresAt: number;
  sessionId?: string; // absent only on previously issued compatible tokens
};

const USERS_FILE = 'users.json';
const TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7;
const DEFAULT_EMAIL = 'demo@farmpro.local';
const DEFAULT_PASSWORD = 'password';
const VALID_PLANS: FarmProPlanId[] = ['free', 'standard', 'pro'];

function isProduction() {
  return process.env.NODE_ENV === 'production';
}

function secret() {
  const configured = process.env.FARMPRO_AUTH_SECRET?.trim();
  if (configured) return configured;
  if (isProduction()) throw new Error('FARMPRO_AUTH_SECRET_REQUIRED');
  return 'farmpro-development-secret-change-me';
}

export function createPasswordHash(password: string) {
  if (password.length < 8) throw new Error('PASSWORD_TOO_SHORT');
  const passwordSalt = crypto.randomBytes(16).toString('hex');
  const passwordHash = crypto.scryptSync(password, passwordSalt, 64).toString('hex');
  return { passwordSalt, passwordHash };
}

function hashPassword(password: string, salt: string) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function normalizePlan(plan: FarmProUser['plan']): FarmProPlanId {
  return plan && VALID_PLANS.includes(plan) ? plan : 'free';
}

function safeUser(user: FarmProUser): AuthUser {
  const { passwordSalt: _passwordSalt, passwordHash: _passwordHash, plan, lineSubject: _lineSubject, lineSignupNonce: _lineSignupNonce, ...result } = user as FarmProUser & { lineSubject?: string; lineSignupNonce?: string };
  return { ...result, plan: normalizePlan(plan) };
}

function normalizeFarmId(farmId: string) {
  const normalized = farmId.trim();
  if (!/^[a-zA-Z0-9_-]+$/.test(normalized)) throw new Error('INVALID_FARM_ID');
  return normalized;
}

function normalizeEmail(email: string) {
  const normalized = email.trim().toLowerCase();
  if (!normalized || !normalized.includes('@')) throw new Error('INVALID_EMAIL');
  return normalized;
}

function assertPlan(plan: string): FarmProPlanId {
  if (!VALID_PLANS.includes(plan as FarmProPlanId)) throw new Error('INVALID_PLAN');
  return plan as FarmProPlanId;
}

async function ensureDefaultUser() {
  const users = await readJson<FarmProUser[]>(USERS_FILE, []);
  if (users.length > 0) return users;
  if (isProduction()) throw new Error('PRODUCTION_USER_REQUIRED');

  const salt = crypto.randomBytes(16).toString('hex');
  const defaultUser: FarmProUser = {
    id: crypto.randomUUID(),
    farmId: 'farm-demo',
    farmName: 'FarmPro試用農場',
    name: '試用利用者',
    email: DEFAULT_EMAIL,
    passwordSalt: salt,
    passwordHash: hashPassword(DEFAULT_PASSWORD, salt),
    role: 'owner',
    active: true,
    plan: 'free'
  };
  await writeJson(USERS_FILE, [defaultUser]);
  return [defaultUser];
}

export async function listUsersForOperator() {
  const users = await ensureDefaultUser();
  return users.map(safeUser).sort((a, b) => a.farmName.localeCompare(b.farmName, 'ja'));
}

export async function emailExists(emailInput: string) {
  const users = await readJson<FarmProUser[]>(USERS_FILE, []);
  const email = normalizeEmail(emailInput);
  return users.some((item) => (typeof item.email === 'string' ? item.email.toLowerCase() : '') === email);
}

export async function createVerifiedUser(input: CreateVerifiedUserInput) {
  const users = await readJson<FarmProUser[]>(USERS_FILE, []);
  const email = normalizeEmail(input.email);
  const farmId = normalizeFarmId(input.farmId);
  const farmName = input.farmName.trim();
  const name = input.name.trim();

  if (!farmName || !name) throw new Error('REQUIRED_USER_FIELDS');
  if (users.some((item) => (typeof item.email === 'string' ? item.email.toLowerCase() : '') === email)) throw new Error('EMAIL_ALREADY_EXISTS');

  const user: FarmProUser = {
    id: crypto.randomUUID(),
    farmId,
    farmName,
    name,
    email,
    passwordSalt: input.passwordSalt,
    passwordHash: input.passwordHash,
    role: input.role || 'owner',
    active: true,
    plan: input.plan && VALID_PLANS.includes(input.plan) ? input.plan : 'free'
  };

  await writeJson(USERS_FILE, [...users, user]);
  return safeUser(user);
}

export async function createUser(input: CreateUserInput) {
  const credentials = createPasswordHash(input.password);
  return createVerifiedUser({ ...input, ...credentials });
}

export async function updateUserProfileById(userIdInput: string, input: { farmName: string; name: string }) {
  const users = await ensureDefaultUser();
  const userId = userIdInput.trim();
  const farmName = input.farmName.trim();
  const name = input.name.trim();
  if (!farmName || !name) throw new Error('REQUIRED_USER_FIELDS');

  const index = users.findIndex((item) => item.id === userId);
  if (index < 0) throw new Error('USER_NOT_FOUND');

  const updatedUser: FarmProUser = { ...users[index], farmName, name };
  const updatedUsers = [...users];
  updatedUsers[index] = updatedUser;
  await writeJson(USERS_FILE, updatedUsers);
  return safeUser(updatedUser);
}

export async function updateUserEmailById(userIdInput: string, emailInput: string) {
  const users = await ensureDefaultUser();
  const userId = userIdInput.trim();
  const email = normalizeEmail(emailInput);
  const index = users.findIndex((item) => item.id === userId);
  if (index < 0) throw new Error('USER_NOT_FOUND');
  if (users.some((item) => item.id !== userId && (typeof item.email === 'string' ? item.email.toLowerCase() : '') === email)) throw new Error('EMAIL_ALREADY_EXISTS');

  const updatedUser: FarmProUser = { ...users[index], email };
  const updatedUsers = [...users];
  updatedUsers[index] = updatedUser;
  await writeJson(USERS_FILE, updatedUsers);
  return safeUser(updatedUser);
}

export async function updateUserPasswordById(userIdInput: string, password: string) {
  const users = await ensureDefaultUser();
  const userId = userIdInput.trim();
  const index = users.findIndex((item) => item.id === userId);
  if (index < 0) throw new Error('USER_NOT_FOUND');
  const { passwordSalt, passwordHash } = createPasswordHash(password);

  const updatedUser: FarmProUser = { ...users[index], passwordSalt, passwordHash };
  const updatedUsers = [...users];
  updatedUsers[index] = updatedUser;
  await writeJson(USERS_FILE, updatedUsers);
  return safeUser(updatedUser);
}

// LINE accounts require a separate, verified billing identity. Until that flow
// is implemented, they must not enter the legacy email-based payment path.
export function canStartLegacyPaidPlan(user: { email?: unknown; loginMethod?: unknown }): boolean {
  return user.loginMethod !== 'line' && typeof user.email === 'string' && user.email.trim().length > 0;
}

type PlanUpdateOptions = { requireLegacyBillingEmail?: boolean };

export async function updateUserPlan(emailInput: string, planInput: string, options: PlanUpdateOptions = {}) {
  const users = await ensureDefaultUser();
  const email = normalizeEmail(emailInput);
  const plan = assertPlan(planInput.trim().toLowerCase());
  const index = users.findIndex((item) => (typeof item.email === 'string' ? item.email.toLowerCase() : '') === email);
  if (index < 0) throw new Error('USER_NOT_FOUND');

  if (options.requireLegacyBillingEmail && !canStartLegacyPaidPlan(users[index])) throw new Error('BILLING_EMAIL_REQUIRED');
  const updatedUser: FarmProUser = { ...users[index], plan };
  const updatedUsers = [...users];
  updatedUsers[index] = updatedUser;
  await writeJson(USERS_FILE, updatedUsers, {observePlanChangeFor:updatedUser.id});
  if(plan==='free'&&process.env.FARMPRO_QR_STRIPE_LIVE_ENABLED==='true'){
    // The base plan change must not fail because Stripe's separate QR API
    // is temporarily unavailable. A persisted-ledger scan retries the stop.
    void import('./qrStripeCardTest').then(m=>m.reconcileQrCardFreePlan(updatedUser.farmId))
      .catch(()=>console.error('FarmPro QR: renewal stop retry required'));
  }
  return safeUser(updatedUser);
}

export async function updateUserPlanById(userIdInput: string, planInput: string, options: PlanUpdateOptions = {}) {
  const users = await ensureDefaultUser();
  const userId = userIdInput.trim();
  const plan = assertPlan(planInput.trim().toLowerCase());
  const index = users.findIndex((item) => item.id === userId);
  if (index < 0) throw new Error('USER_NOT_FOUND');
  if (options.requireLegacyBillingEmail && !canStartLegacyPaidPlan(users[index])) throw new Error('BILLING_EMAIL_REQUIRED');

  const updatedUser: FarmProUser = { ...users[index], plan };
  const updatedUsers = [...users];
  updatedUsers[index] = updatedUser;
  await writeJson(USERS_FILE, updatedUsers, {observePlanChangeFor:updatedUser.id});
  if(plan==='free'&&process.env.FARMPRO_QR_STRIPE_LIVE_ENABLED==='true'){
    // The base plan change must not fail because Stripe's separate QR API
    // is temporarily unavailable. A persisted-ledger scan retries the stop.
    void import('./qrStripeCardTest').then(m=>m.reconcileQrCardFreePlan(updatedUser.farmId))
      .catch(()=>console.error('FarmPro QR: renewal stop retry required'));
  }
  return safeUser(updatedUser);
}

export async function updateUserActiveById(userIdInput: string, active: boolean) {
  const users = await ensureDefaultUser();
  const userId = userIdInput.trim();
  const index = users.findIndex((item) => item.id === userId);
  if (index < 0) throw new Error('USER_NOT_FOUND');

  const updatedUser: FarmProUser = { ...users[index], active };
  const updatedUsers = [...users];
  updatedUsers[index] = updatedUser;
  await writeJson(USERS_FILE, updatedUsers);
  return safeUser(updatedUser);
}

export async function resetPassword(emailInput: string, password: string) {
  const users = await ensureDefaultUser();
  const email = normalizeEmail(emailInput);
  const { passwordSalt, passwordHash } = createPasswordHash(password);

  const index = users.findIndex((item) => (typeof item.email === 'string' ? item.email.toLowerCase() : '') === email);
  if (index < 0) throw new Error('USER_NOT_FOUND');

  const updatedUser: FarmProUser = {
    ...users[index],
    passwordSalt,
    passwordHash
  };

  const updatedUsers = [...users];
  updatedUsers[index] = updatedUser;
  await writeJson(USERS_FILE, updatedUsers);
  return safeUser(updatedUser);
}

export async function authenticate(email: string, password: string) {
  const users = await ensureDefaultUser();
  const normalizedEmail = email.trim().toLowerCase();
  const user = users.find((item) => item.active && (typeof item.email === 'string' ? item.email.toLowerCase() : '') === normalizedEmail);
  if (!user || typeof user.passwordSalt !== 'string' || typeof user.passwordHash !== 'string') return null;

  const actual = Buffer.from(hashPassword(password, user.passwordSalt), 'hex');
  const expected = Buffer.from(user.passwordHash, 'hex');
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;

  return safeUser(user);
}

export function createToken(user: AuthUser) {
  const payload: TokenPayload = {
    userId: user.id,
    farmId: user.farmId,
    sessionId: crypto.randomBytes(32).toString('hex'),
    expiresAt: Date.now() + TOKEN_TTL_MS
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto.createHmac('sha256', secret()).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
}

export async function verifyToken(token: string, options: { readOnly?: boolean } = {}) {
  const [encoded, signature] = token.split('.');
  if (!encoded || !signature) return null;

  const expected = crypto.createHmac('sha256', secret()).update(encoded).digest('base64url');
  const actual = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (actual.length !== expectedBuffer.length || !crypto.timingSafeEqual(actual, expectedBuffer)) return null;

  let payload: TokenPayload;
  try {
    payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as TokenPayload;
  } catch {
    return null;
  }

  if (!payload.userId || !payload.farmId || payload.expiresAt < Date.now()) return null;
  if (options.readOnly) {
    if (!Number.isFinite(payload.expiresAt) || payload.expiresAt <= Date.now()) return null;
    // Migration inspection must not seed an absent authentication store or demo account.
    const root = runtimeRoot();
    const users: unknown = await strictRead(root, USERS_FILE, true);
    if (users === undefined) return null;
    if (!Array.isArray(users)) throw new Error('AUTH_STORE_UNAVAILABLE');
    const closed = await withdrawalCompletions(root);
    if (closed.some(row => row.userId === payload.userId || row.farmId === payload.farmId)) return null;
    const matches = users.filter(item => item && item.id === payload.userId && item.farmId === payload.farmId);
    const user = matches.length === 1 ? matches[0] as FarmProUser : undefined;
    return user?.active === true && ['owner', 'member'].includes(user.role) ? safeUser(user) : null;
  }
  const users = await ensureDefaultUser();
  const user = users.find((item) => item.id === payload.userId && item.farmId === payload.farmId && item.active);
  return user ? safeUser(user) : null;
}


/**
 * Read-only identity lookup for a future LINE login handoff.
 * This does not create accounts, change credentials, or issue tokens.
 * The current production schema remains email/password only.
 */
export async function findActiveUserById(userId: string): Promise<AuthUser | null> {
  if (!userId || typeof userId !== 'string') return null;
  const users = await ensureDefaultUser();
  const user = users.find(item => item.id === userId && item.active === true);
  return user ? safeUser(user) : null;
}
