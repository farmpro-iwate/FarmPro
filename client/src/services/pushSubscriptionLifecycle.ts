// No authClient imports: session cleanup can safely call these helpers.
const CONTROL_CACHE = 'farmpro-push-control-v1';
const CONTROL_PATH = '/__farmpro_push_enabled__';
const LOCK_NAME = 'farmpro-device-push-subscription';
let queue: Promise<unknown> = Promise.resolve();

export async function withDevicePushLock<T>(task: () => Promise<T>): Promise<T> {
  // Serialize across windows where Web Locks is available, and at least
  // within a window on older browsers.
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return await navigator.locks.request(LOCK_NAME, task);
  }
  const result = queue.then(task, task);
  queue = result.catch(() => undefined);
  return result;
}

export function validDevicePushBinding(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

export async function readDevicePushBinding(): Promise<string | null> {
  try {
    if (typeof caches === 'undefined') return null;
    const control = await (await caches.open(CONTROL_CACHE)).match(CONTROL_PATH);
    const binding = control?.headers.get('X-FarmPro-Push-Binding');
    return control?.headers.get('X-FarmPro-Push') === 'on' && validDevicePushBinding(binding)
      ? binding : null;
  } catch { return null; }
}

export async function readDevicePushEnabled(): Promise<boolean> {
  return Boolean(await readDevicePushBinding());
}

export async function writeDevicePushEnabled(enabled: boolean, binding?: string): Promise<boolean> {
  try {
    if (typeof caches === 'undefined' || (enabled && !validDevicePushBinding(binding))) return false;
    // SW and window share a durable account/registration-bound gate. Missing
    // or unreadable binding is disabled, including pre-upgrade subscriptions.
    const headers = new Headers({ 'X-FarmPro-Push': enabled ? 'on' : 'off' });
    if (enabled && binding) headers.set('X-FarmPro-Push-Binding', binding);
    const cache = await caches.open(CONTROL_CACHE);
    await cache.put(CONTROL_PATH, new Response(null, { headers }));
    if (!enabled) {
      for (const key of ['/__farmpro_push_daily__', '/__farmpro_push_receipt_result__']) {
        try { await cache.delete(key); } catch { /* gate is already off */ }
      }
    }
    return true;
  } catch { return false; }
}

export function devicePushSupported(): boolean {
  return typeof window !== 'undefined' && typeof navigator !== 'undefined' &&
    'Notification' in window && 'PushManager' in window && 'serviceWorker' in navigator;
}

export async function pushRegistration(): Promise<ServiceWorkerRegistration | undefined> {
  if (!devicePushSupported()) return undefined;
  // Do not wait indefinitely on serviceWorker.ready if install failed.
  const registration = await navigator.serviceWorker.getRegistration();
  return registration?.active ? registration : undefined;
}

export type DevicePushStopResult = { stopped: boolean; browserStopped: boolean; serverStopped: boolean };

async function removeServerSubscription(token: string | null, endpoint: string): Promise<boolean> {
  if (!token) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch('/api/push-notifications/unsubscribe', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ endpoint }), keepalive: true, signal: controller.signal,
    });
    return response.ok && (await response.json())?.unsubscribed === true;
  } catch { return false; }
  finally { clearTimeout(timer); }
}

// Caller owns the lock. Capture the old token before clearing the session.
// A server failure must never prevent the browser unsubscribe attempt.
export async function stopDevicePushWithinLock(token: string | null): Promise<DevicePushStopResult> {
  await writeDevicePushEnabled(false);
  try {
    if (!devicePushSupported()) return { stopped: true, browserStopped: true, serverStopped: false };
    // A waiting/new worker may still share the PushManager; do not require active.
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) return { stopped: true, browserStopped: true, serverStopped: false };
    const subscription = await registration.pushManager.getSubscription();
    if (!subscription) return { stopped: true, browserStopped: true, serverStopped: false };
    // Close any already displayed FarmPro notifications on this device.
    try { for (const notification of await registration.getNotifications()) notification.close(); } catch { /* optional */ }
    const [browserStopped, serverStopped] = await Promise.all([
      subscription.unsubscribe().catch(() => false),
      removeServerSubscription(token, subscription.endpoint),
    ]);
    return { stopped: browserStopped || serverStopped, browserStopped, serverStopped };
  } catch { return { stopped: false, browserStopped: false, serverStopped: false }; }
}

export function stopDevicePushSubscription(token: string | null): Promise<DevicePushStopResult> {
  return withDevicePushLock(() => stopDevicePushWithinLock(token))
    .catch(() => ({ stopped: false, browserStopped: false, serverStopped: false }));
}
