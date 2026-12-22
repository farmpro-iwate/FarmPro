import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerServerPushSubscription } from './deviceNotifications';
import * as lifecycle from './pushSubscriptionLifecycle';

const endpoint = 'https://fcm.googleapis.com/fcm/send/fixture-device';
const binding = 'a'.repeat(64);
const json = { endpoint, expirationTime: null, keys: { p256dh: 'fixture', auth: 'fixture' } };

vi.mock('./authClient', () => ({
  getAuthToken: () => 'fixture-token',
  getStoredAuthUser: () => ({ plan: 'standard' }),
}));
vi.mock('./pushSubscriptionLifecycle', () => ({
  devicePushSupported: () => true,
  pushRegistration: vi.fn(),
  writeDevicePushEnabled: vi.fn(),
  validDevicePushBinding: (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value),
  readDevicePushEnabled: vi.fn(),
  readDevicePushBinding: vi.fn(),
  stopDevicePushSubscription: vi.fn(),
  stopDevicePushWithinLock: vi.fn(),
  withDevicePushLock: async (callback: () => Promise<unknown>) => callback(),
}));

describe('current device opt-in protocol', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('Notification', { permission: 'granted' });
    vi.mocked(lifecycle.pushRegistration).mockResolvedValue({
      pushManager: { getSubscription: async () => ({ endpoint, toJSON: () => json }) },
    } as unknown as ServiceWorkerRegistration);
    vi.mocked(lifecycle.writeDevicePushEnabled).mockResolvedValue(true);
    fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ publicKey: 'AQ' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ subscribed: true, deliveryBinding: binding })));
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());
  it('submits the current protocol only on explicit registration and saves the returned binding', async () => {
    expect(await registerServerPushSubscription()).toBe(true);
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/push-notifications/subscribe', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ ...json, registrationVersion: 2 }),
    }));
    expect(lifecycle.writeDevicePushEnabled).toHaveBeenCalledWith(true, binding);
  });
  it('fails closed and attempts revocation if the server does not confirm registration', async () => {
    fetchMock.mockReset().mockResolvedValueOnce(new Response(JSON.stringify({ publicKey: 'AQ' })))
      .mockResolvedValueOnce(new Response('{}', { status: 409 }));
    await expect(registerServerPushSubscription()).rejects.toThrow('再登録してください');
    expect(lifecycle.writeDevicePushEnabled).not.toHaveBeenCalledWith(true, expect.anything());
    expect(lifecycle.stopDevicePushWithinLock).toHaveBeenCalledWith('fixture-token');
  });
});
