import type { FarmProPlanId } from '../plans/policy';
import { stopDevicePushSubscription } from './pushSubscriptionLifecycle';
import { clearInvalidLegacyDbClaim } from '../storage/legacyDbOwnership';

export type AuthUser = {
  id: string;
  farmId: string;
  farmName: string;
  name: string;
  email?: string;
  loginMethod?: 'line' | 'email';
  role: 'owner' | 'member';
  active: boolean;
  plan: FarmProPlanId;
};

type AuthResponse = {
  token: string;
  user: AuthUser;
};

type MeResponse = {
  user: AuthUser;
};

type RegistrationStartResponse = {
  email: string;
  verificationRequired: true;
};

const AUTH_TOKEN_KEY = 'farmpro.authToken';
const AUTH_USER_KEY = 'farmpro.authUser';
const LAST_AUTH_FARM_ID_KEY = 'farmpro.lastAuthFarmId';

function normalizeAuthUser(user: Partial<AuthUser>): AuthUser {
  return {
    ...user,
    plan: user.plan === 'standard' || user.plan === 'pro' ? user.plan : 'free',
  } as AuthUser;
}

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const body = await response.json() as { message?: string };
    return body.message || `認証に失敗しました（${response.status}）`;
  } catch {
    return `認証に失敗しました（${response.status}）`;
  }
}

export function readStoredAuthUserRaw(): AuthUser | null {
  const raw = window.localStorage.getItem(AUTH_USER_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AuthUser>;
    if (!parsed || typeof parsed !== 'object') return null;
    return normalizeAuthUser(parsed);
  } catch {
    return null;
  }
}

function rememberCurrentFarmBeforeSwitch(): void {
  const currentFarmId = String(readStoredAuthUserRaw()?.farmId || '').trim();
  if (!currentFarmId) return;
  window.localStorage.setItem(LAST_AUTH_FARM_ID_KEY, currentFarmId);
}

function storeAuth(result: AuthResponse): AuthUser {
  const user = normalizeAuthUser(result.user);
  const previous = readStoredAuthUserRaw();
  const previousToken = getAuthToken();
  // Direct sign-in must not inherit another account's endpoint.
  if (!previousToken || !previous || previous.id !== user.id || previous.farmId !== user.farmId)
    void stopDevicePushSubscription(previousToken);
  rememberCurrentFarmBeforeSwitch();
  clearInvalidLegacyDbClaim();
  window.localStorage.setItem(AUTH_TOKEN_KEY, result.token);
  window.localStorage.setItem(AUTH_USER_KEY, JSON.stringify(user));
  window.localStorage.setItem(LAST_AUTH_FARM_ID_KEY, user.farmId);
  return user;
}

function storeUser(userInput: Partial<AuthUser>): AuthUser {
  const user = normalizeAuthUser(userInput);
  const previous = readStoredAuthUserRaw();
  if (previous && previous.plan !== 'free' && user.plan === 'free')
    void stopDevicePushSubscription(getAuthToken());
  window.localStorage.setItem(AUTH_USER_KEY, JSON.stringify(user));
  if (user.farmId) window.localStorage.setItem(LAST_AUTH_FARM_ID_KEY, user.farmId);
  return user;
}

export async function startFreeRegistration(input: {
  farmName: string;
  name: string;
  email: string;
  password: string;
}): Promise<RegistrationStartResponse> {
  const response = await fetch('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      farmName: input.farmName.trim(),
      name: input.name.trim(),
      email: input.email.trim(),
      password: input.password,
    }),
  });

  if (!response.ok) throw new Error(await readErrorMessage(response));
  return response.json() as Promise<RegistrationStartResponse>;
}

export async function verifyFreeRegistration(email: string, code: string): Promise<AuthUser> {
  const response = await fetch('/api/auth/register/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim(), code: code.trim() }),
  });

  if (!response.ok) throw new Error(await readErrorMessage(response));
  return storeAuth(await response.json() as AuthResponse);
}

export async function finishLineLogin(): Promise<AuthUser> {
  if (hasAuthToken() || getStoredAuthUser()) throw new Error('既にログインしています。先にログアウトしてください。');
  const response = await fetch('/api/auth/line/finish', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
  });
  if (!response.ok) throw new Error(await readErrorMessage(response));
  const result = await response.json() as AuthResponse;
  if (hasAuthToken() || getStoredAuthUser()) throw new Error('別のログイン状態を検出しました。ログアウトしてやり直してください。');
  return storeAuth(result);
}

export async function login(email: string, password: string): Promise<AuthUser> {
  const response = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim(), password }),
  });

  if (!response.ok) throw new Error(await readErrorMessage(response));
  return storeAuth(await response.json() as AuthResponse);
}

export async function startPasswordReset(email: string): Promise<RegistrationStartResponse> {
  const response = await fetch('/api/auth/password-reset/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim() }),
  });

  if (!response.ok) throw new Error(await readErrorMessage(response));
  return response.json() as Promise<RegistrationStartResponse>;
}

export async function verifyPasswordReset(email: string, code: string, newPassword: string): Promise<void> {
  const response = await fetch('/api/auth/password-reset/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim(), code: code.trim(), newPassword }),
  });

  if (!response.ok) throw new Error(await readErrorMessage(response));
}

export async function updateAccountProfile(input: { farmName: string; name: string }): Promise<AuthUser> {
  const token = getAuthToken();
  if (!token) throw new Error('ログインが必要です');

  const response = await fetch('/api/auth/me', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ farmName: input.farmName.trim(), name: input.name.trim() }),
  });

  if (!response.ok) throw new Error(await readErrorMessage(response));
  const result = await response.json() as MeResponse;
  return storeUser(result.user);
}

export async function startEmailChange(email: string, currentPassword: string): Promise<RegistrationStartResponse> {
  const token = getAuthToken();
  if (!token) throw new Error('ログインが必要です');

  const response = await fetch('/api/auth/email-change/start', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ email: email.trim(), currentPassword }),
  });

  if (!response.ok) throw new Error(await readErrorMessage(response));
  return response.json() as Promise<RegistrationStartResponse>;
}

export async function verifyEmailChange(code: string): Promise<AuthUser> {
  const token = getAuthToken();
  if (!token) throw new Error('ログインが必要です');

  const response = await fetch('/api/auth/email-change/verify', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ code: code.trim() }),
  });

  if (!response.ok) throw new Error(await readErrorMessage(response));
  const result = await response.json() as MeResponse;
  return storeUser(result.user);
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  const token = getAuthToken();
  if (!token) throw new Error('ログインが必要です');

  const response = await fetch('/api/auth/password-change', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ currentPassword, newPassword }),
  });

  if (!response.ok) throw new Error(await readErrorMessage(response));
}

function clearLocalAuthSession(): void {
  rememberCurrentFarmBeforeSwitch();
  window.localStorage.removeItem(AUTH_TOKEN_KEY);
  window.localStorage.removeItem(AUTH_USER_KEY);
}

export function clearAuthSession(): void {
  void stopDevicePushSubscription(getAuthToken());
  clearLocalAuthSession();
}

/** Capture the old token before local logout; never revoke a newer login. */
async function stopLineBillingForLogout(token: string|null, user: AuthUser|null): Promise<boolean> {
  if (!token || user?.loginMethod !== 'line' || user.role !== 'owner') return true;
  try {
    const availability = await fetch('/api/auth/line/billing/availability', {
      cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(5000),
    });
    if (!availability.ok) return false;
    const result = await availability.json() as {available?:boolean};
    if (result.available === false) return true;
    if (result.available !== true) return false;
    const response = await fetch('/api/auth/line/billing/logout', {
      method:'POST', cache:'no-store', credentials:'same-origin', keepalive:true,
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:'{}',
      signal:AbortSignal.timeout(5000),
    });
    // A revoked or expired token cannot continue this flow.
    return response.status===401 || (response.ok && (await response.json()).revoked===true);
  } catch { return false; }
}

// Clear authentication immediately, but report whether revocations were
// confirmed. Offline logout still preserves local data.
export async function logout(): Promise<boolean> {
  const token=getAuthToken();
  const stopping = stopDevicePushSubscription(token);
  const billing = stopLineBillingForLogout(token,getStoredAuthUser());
  clearLocalAuthSession();
  const [push,billingStopped]=await Promise.all([stopping,billing]);
  return push.stopped && billingStopped;
}

export function getAuthToken(): string | null {
  const token = window.localStorage.getItem(AUTH_TOKEN_KEY)?.trim() ?? '';
  return token || null;
}

export function getStoredAuthUser(): AuthUser | null {
  const raw = window.localStorage.getItem(AUTH_USER_KEY);
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as Partial<AuthUser>;
    if (!parsed || typeof parsed !== 'object') return null;
    return normalizeAuthUser(parsed);
  } catch {
    window.localStorage.removeItem(AUTH_USER_KEY);
    return null;
  }
}

export function hasAuthToken(): boolean {
  return Boolean(getAuthToken());
}

export async function refreshAuthUser(): Promise<AuthUser | null> {
  const token = getAuthToken();
  if (!token) return null;

  try {
    const response = await fetch('/api/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    });

    // An old response must never clear or reassign a newer login.
    if (getAuthToken() !== token) return getStoredAuthUser();
    if (response.status === 401) {
      clearAuthSession();
      return null;
    }

    if (!response.ok) return getStoredAuthUser();

    const result = await response.json() as MeResponse;
    if (getAuthToken() !== token) return getStoredAuthUser();
    return storeUser(result.user);
  } catch {
    return getStoredAuthUser();
  }
}

/** Verify the cached contract on an explicit sync retry. Never clear a session,
 * change farms or replace concurrent profile edits on a failed/stale reply. */
export async function refreshAuthUserForSync(signal?: AbortSignal): Promise<AuthUser> {
  const token = getAuthToken();
  const before = getStoredAuthUser();
  if (!token || !before?.id || !before.farmId) throw new Error('ログイン情報を確認できません。');
  const response = await fetch('/api/auth/me', {
    method: 'GET', cache: 'no-store', signal,
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error(response.status === 401 || response.status === 403
    ? 'ログイン・契約情報を確認できません。端末のデータは保持しています。'
    : '契約情報の通信に失敗しました。端末のデータは保持しています。');
  const result = await response.json() as MeResponse;
  const current = getStoredAuthUser();
  if (signal?.aborted || getAuthToken() !== token || current?.id !== before.id || current.farmId !== before.farmId ||
      result?.user?.id !== before.id || result.user.farmId !== before.farmId ||
      !['free','standard','pro'].includes(result.user.plan) || result.user.active !== true) {
    throw new Error('ログインまたは農場の情報が変わったため、契約確認を中止しました。');
  }
  return storeUser({ ...current, plan: result.user.plan });
}


