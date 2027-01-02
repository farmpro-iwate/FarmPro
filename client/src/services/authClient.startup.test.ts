import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAuthToken, getStoredAuthUser, refreshAuthUser } from './authClient';

const fixture = { id: 'test-owner', farmId: 'test-farm', farmName: 'fixture', name: 'test', role: 'owner', active: true, plan: 'standard' };
const token = 'test-session-token';

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('farmpro.authToken', token);
  localStorage.setItem('farmpro.authUser', JSON.stringify(fixture));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('startup session verification', () => {
  it('aborts a stalled request and retains the cached session for local access', async () => {
    vi.useFakeTimers();
    const request = vi.fn((_url: string, init: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      }));
    vi.stubGlobal('fetch', request);
    const result = refreshAuthUser();
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(result).resolves.toEqual(fixture);
    expect(request.mock.calls[0][1].signal?.aborted).toBe(true);
    expect(getAuthToken()).toBe(token);
    expect(getStoredAuthUser()).toEqual(fixture);
  });

  it('still clears an explicitly rejected session', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 401 })));
    await expect(refreshAuthUser()).resolves.toBeNull();
    expect(getAuthToken()).toBeNull();
    expect(getStoredAuthUser()).toBeNull();
  });

  it('still applies a timely successful session response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ user: { ...fixture, name: 'updated' } }))));
    await expect(refreshAuthUser()).resolves.toMatchObject({ name: 'updated' });
    expect(getAuthToken()).toBe(token);
  });
});
