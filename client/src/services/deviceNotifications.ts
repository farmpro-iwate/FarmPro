import { getAuthToken, getStoredAuthUser } from './authClient';
import {
  devicePushSupported, pushRegistration, readDevicePushEnabled, writeDevicePushEnabled,
  readDevicePushBinding, validDevicePushBinding,
  stopDevicePushSubscription, stopDevicePushWithinLock, withDevicePushLock,
} from './pushSubscriptionLifecycle';
export type DevicePushState = 'active' | 'inactive' | 'unknown';

export type FarmProDeviceNotificationStatus = 'unsupported' | NotificationPermission;

const NOTIFIED_KEY_PREFIX = 'farmpro-device-notified:';

function paidPushAllowed() {
  if (typeof window === 'undefined') return false;
  const plan = getStoredAuthUser()?.plan;
  return plan === 'standard' || plan === 'pro';
}

function urlBase64ToUint8Array(value: string) {
  const padding = '='.repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  return Uint8Array.from([...raw].map((char) => char.charCodeAt(0)));
}

function authHeaders(token = getAuthToken()) {
  if (!token) throw new Error('ログインが必要です');
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
}

async function pushFetch(path: string, init: RequestInit) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try { return await fetch(path, { ...init, signal: controller.signal }); }
  finally { clearTimeout(timer); }
}

export function getDeviceNotificationStatus(): FarmProDeviceNotificationStatus {
  if (!devicePushSupported()) return 'unsupported';
  return Notification.permission;
}

export async function getDevicePushState(): Promise<DevicePushState> {
  if (!paidPushAllowed() || getDeviceNotificationStatus() !== 'granted') return 'inactive';
  const token = getAuthToken();
  if (!token) return 'inactive';
  return withDevicePushLock<DevicePushState>(async () => {
    if (getAuthToken() !== token) return 'inactive';
    try {
      const binding = await readDevicePushBinding();
      if (!binding) return 'inactive';
      const registration = await pushRegistration();
      const subscription = await registration?.pushManager.getSubscription();
      if (!subscription) return 'inactive';
      const response = await pushFetch('/api/push-notifications/status', {
        method: 'POST', cache: 'no-store', headers: authHeaders(token),
        body: JSON.stringify({ endpoint: subscription.endpoint }),
      });
      if (getAuthToken() !== token) return 'inactive';
      if (!response.ok) return 'unknown';
      const result = await response.json();
      return result?.subscribed === true && result.deliveryBinding === binding ? 'active' : 'inactive';
    } catch { return 'unknown'; }
  }).catch(() => 'unknown' as const);
}

export function stopDeviceNotifications() {
  return stopDevicePushSubscription(getAuthToken());
}

export async function registerServerPushSubscription() {
  const token = getAuthToken();
  if (!token || !paidPushAllowed() || getDeviceNotificationStatus() !== 'granted') return false;
  return withDevicePushLock(async () => {
    if (getAuthToken() !== token || !paidPushAllowed()) return false;
    const registration = await pushRegistration();
    if (!registration) return false;
    const keyResponse = await pushFetch('/api/push-notifications/vapid-public-key', {
      headers: authHeaders(token), cache: 'no-store',
    });
    if (!keyResponse.ok) throw new Error('プッシュ通知の公開鍵を取得できませんでした');
    const { publicKey } = await keyResponse.json() as { publicKey?: string };
    if (!publicKey) throw new Error('プッシュ通知の公開鍵がありません');
    if (getAuthToken() !== token) return false;
    const key = urlBase64ToUint8Array(publicKey);
    let subscription = await registration.pushManager.getSubscription();
    const previousKey = subscription?.options?.applicationServerKey;
    if (subscription && previousKey) {
      const previous = new Uint8Array(previousKey);
      if (previous.length !== key.length || !previous.every((byte, i) => byte === key[i])) {
        // Isolated service restarts and planned VAPID rotation invalidate
        // an old key. Never send its old endpoint using the new key.
        await stopDevicePushWithinLock(token);
        subscription = await registration.pushManager.getSubscription();
        if (subscription) throw new Error('古い通知登録を解除できません。端末設定を確認してください。');
      }
    }
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true, applicationServerKey: key,
      });
    }
    if (getAuthToken() !== token || !paidPushAllowed()) {
      await stopDevicePushWithinLock(token);
      return false;
    }
    let binding: string;
    try {
      const response = await pushFetch('/api/push-notifications/subscribe', {
        method: 'POST', headers: authHeaders(token), body: JSON.stringify({ ...subscription.toJSON(), registrationVersion: 2 }),
      });
      if (!response.ok) throw new Error('プッシュ通知の端末登録に失敗しました');
      const result = await response.json();
      if (result?.subscribed !== true || !validDevicePushBinding(result.deliveryBinding))
        throw new Error('プッシュ通知の端末照合に失敗しました');
      binding = result.deliveryBinding;
    } catch {
      // A failed response may have been committed on the server.
      await stopDevicePushWithinLock(token);
      throw new Error('プッシュ通知の端末登録を確認できませんでした。再登録してください。');
    }
    if (getAuthToken() !== token || !paidPushAllowed() || !await writeDevicePushEnabled(true, binding)) {
      await stopDevicePushWithinLock(token);
      return false;
    }
    return true;
  });
}

export async function sendServerPushTest(delaySeconds = 0) {
  const token = getAuthToken();
  if (!token || !paidPushAllowed()) throw new Error('端末への自動通知はStandard・Proプランで利用できます');
  return withDevicePushLock(async () => {
    if (getAuthToken() !== token || !await readDevicePushEnabled())
      throw new Error('この端末のプッシュ通知登録がありません');
    const registration = await pushRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    if (!subscription || getAuthToken() !== token) throw new Error('この端末のプッシュ通知登録がありません');
    const response = await pushFetch('/api/push-notifications/test', {
      method: 'POST', headers: authHeaders(token),
      body: JSON.stringify({ delaySeconds, endpoint: subscription.endpoint }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({})) as { message?: string };
      throw new Error(body.message || 'テスト通知の送信に失敗しました');
    }
    return response.json() as Promise<{ sent?: number; scheduled?: boolean; delaySeconds?: number }>;
  });
}

export async function requestDeviceNotificationPermission(): Promise<FarmProDeviceNotificationStatus> {
  if (!devicePushSupported()) return 'unsupported';
  if (!paidPushAllowed()) return Notification.permission;
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission;
  if (!await registerServerPushSubscription()) throw new Error('サーバープッシュ通知を登録できません。アプリを開き直して再試行してください。');
  await showDeviceNotification('FarmProの通知を許可しました', {
    body: '重要なアラートを端末通知で確認できます。',
    url: '/alerts', tag: 'farmpro-notification-enabled',
  });
  return permission;
}

export async function showDeviceNotification(
  title: string,
  options: { body: string; url?: string; tag?: string },
) {
  const token = getAuthToken();
  if (!token || !paidPushAllowed() || getDeviceNotificationStatus() !== 'granted') return false;
  return withDevicePushLock(async () => {
    if (getAuthToken() !== token || !paidPushAllowed() || !await readDevicePushEnabled()) return false;
    const registration = await pushRegistration();
    if (!registration || getAuthToken() !== token) return false;
    await registration.showNotification(title, {
      body: options.body,
      icon: '/farmpro-apple-touch-icon.png',
      badge: '/farmpro-apple-touch-icon.png',
      tag: options.tag,
      data: { url: options.url || '/alerts' },
    });
    return true;
  });
}

export async function notifyFarmAlertOncePerDay(input: {
  id: string;
  title: string;
  body: string;
  url?: string;
}) {
  if (!paidPushAllowed() || getDeviceNotificationStatus() !== 'granted') return false;

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const farmId = getStoredAuthUser()?.farmId;
  if (!farmId) return false;
  const key = `${NOTIFIED_KEY_PREFIX}${farmId}:${today}:${input.id}`;
  if (localStorage.getItem(key)) return false;

  const shown = await showDeviceNotification(input.title, {
    body: input.body,
    url: input.url || '/alerts',
    tag: `farmpro-alert-${input.id}`,
  });

  if (shown) localStorage.setItem(key, '1');
  return shown;
}

