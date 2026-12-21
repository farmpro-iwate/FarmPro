import { getAuthToken, getStoredAuthUser } from './authClient';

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

function authHeaders() {
  const token = getAuthToken();
  if (!token) throw new Error('ログインが必要です');
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
}

export function getDeviceNotificationStatus(): FarmProDeviceNotificationStatus {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission;
}

export async function registerServerPushSubscription() {
  if (!paidPushAllowed()) return false;
  if (typeof window === 'undefined') return false;
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return false;
  if (Notification.permission !== 'granted') return false;

  const keyResponse = await fetch('/api/push-notifications/vapid-public-key', {
    headers: authHeaders(),
    cache: 'no-store',
  });
  if (!keyResponse.ok) throw new Error('プッシュ通知の公開鍵を取得できませんでした');
  const { publicKey } = await keyResponse.json() as { publicKey?: string };
  if (!publicKey) throw new Error('プッシュ通知の公開鍵がありません');

  const registration = await navigator.serviceWorker.ready;
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
  }

  const response = await fetch('/api/push-notifications/subscribe', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(subscription.toJSON()),
  });
  if (!response.ok) throw new Error('プッシュ通知の端末登録に失敗しました');
  return true;
}

export async function sendServerPushTest(delaySeconds = 0) {
  if (!paidPushAllowed()) throw new Error('端末への自動通知はStandard・Proプランで利用できます');
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) throw new Error('この端末のプッシュ通知登録がありません');
  const response = await fetch('/api/push-notifications/test', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ delaySeconds, endpoint: subscription.endpoint }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { message?: string };
    throw new Error(body.message || 'テスト通知の送信に失敗しました');
  }
  return response.json() as Promise<{ sent?: number; scheduled?: boolean; delaySeconds?: number }>;
}

export async function requestDeviceNotificationPermission(): Promise<FarmProDeviceNotificationStatus> {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';

  if (!paidPushAllowed()) return Notification.permission;
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission;

  await showDeviceNotification('FarmProの通知を許可しました', {
    body: '重要なアラートを端末通知で確認できます。',
    url: '/alerts',
    tag: 'farmpro-notification-enabled',
  });

  if (!await registerServerPushSubscription()) throw new Error('この環境ではサーバープッシュ通知を登録できません。');

  return permission;
}

export async function showDeviceNotification(
  title: string,
  options: { body: string; url?: string; tag?: string },
) {
  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  if (Notification.permission !== 'granted') return false;

  if ('serviceWorker' in navigator) {
    const registration = await navigator.serviceWorker.ready;
    await registration.showNotification(title, {
      body: options.body,
      icon: '/farmpro-apple-touch-icon.png',
      badge: '/farmpro-apple-touch-icon.png',
      tag: options.tag,
      data: { url: options.url || '/alerts' },
    });
    return true;
  }

  new Notification(title, { body: options.body });
  return true;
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
