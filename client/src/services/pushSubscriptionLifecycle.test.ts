import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readDevicePushEnabled, stopDevicePushSubscription, withDevicePushLock, writeDevicePushEnabled } from './pushSubscriptionLifecycle';

describe('device push stop', () => {
  let marker: Response | undefined;
  let unsubscribe: ReturnType<typeof vi.fn>;
  let fetchMock: ReturnType<typeof vi.fn>;
  let getSubscription: ReturnType<typeof vi.fn>;
  const endpoint = 'https://example.invalid/device';
  const binding = 'a'.repeat(64);
  const restore: Array<() => void> = [];
  beforeEach(() => {
    marker = undefined;
    unsubscribe = vi.fn().mockResolvedValue(true);
    fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ unsubscribed: true })));
    getSubscription = vi.fn().mockResolvedValue({ endpoint, unsubscribe });
    for (const key of ['Notification','PushManager'] as const) {
      const prop = Object.getOwnPropertyDescriptor(window,key);
      Object.defineProperty(window,key,{configurable:true,value:class {}});
      restore.push(() => { if (prop) Object.defineProperty(window,key,prop); else Reflect.deleteProperty(window,key); });
    }
    vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => ({ pushManager: { getSubscription }, getNotifications: async () => [] }) } });
    vi.stubGlobal('caches', { open: async () => ({ match: async () => marker, put: async (_k: string, value: Response) => { marker = value; } }) });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => { vi.unstubAllGlobals(); restore.splice(0).forEach(fn => fn()); });
  it('fails closed for an absent or malformed registration binding', async () => {
    expect(await writeDevicePushEnabled(true)).toBe(false);
    expect(await writeDevicePushEnabled(true, 'wrong')).toBe(false);
    expect(await readDevicePushEnabled()).toBe(false);
    expect(await writeDevicePushEnabled(true, binding)).toBe(true);
    expect(await readDevicePushEnabled()).toBe(true);
  });
  it('disables marker first, removes exactly this endpoint with old token', async () => {
    await writeDevicePushEnabled(true, binding);
    unsubscribe.mockImplementation(async () => {
      expect(await readDevicePushEnabled()).toBe(false); return true;
    });
    expect(await stopDevicePushSubscription('old-token')).toEqual({ stopped: true, browserStopped: true, serverStopped: true });
    expect(fetchMock).toHaveBeenCalledWith('/api/push-notifications/unsubscribe', expect.objectContaining({
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer old-token' },
      body: JSON.stringify({ endpoint }),
    }));
    expect(await readDevicePushEnabled()).toBe(false);
  });
  it('offline still attempts browser unsubscribe and disables display gate', async () => {
    fetchMock.mockRejectedValue(Error('offline'));
    expect(await stopDevicePushSubscription('old-token')).toEqual({ stopped: true, browserStopped: true, serverStopped: false });
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(await readDevicePushEnabled()).toBe(false);
  });
  it('does not claim stop confirmed if both revocations fail', async () => {
    fetchMock.mockRejectedValue(Error('offline'));
    unsubscribe.mockRejectedValue(Error('browser failure'));
    expect((await stopDevicePushSubscription('old-token')).stopped).toBe(false);
    expect(await readDevicePushEnabled()).toBe(false);
  });
  it('no subscription does not make a network request', async () => {
    getSubscription.mockResolvedValue(null);
    expect((await stopDevicePushSubscription('old-token')).stopped).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('subscription operations run in order even on browsers without Web Locks', async () => {
    const order: string[] = [];
    const a = withDevicePushLock(async () => { order.push('first'); await Promise.resolve(); order.push('last'); });
    const b = withDevicePushLock(async () => { order.push('second'); });
    await Promise.all([a,b]);
    expect(order).toEqual(['first','last','second']);
  });
});
