import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readCloudAnimalIdentitySnapshot } from './cloudAnimalIdentitySnapshot';

const captured = {
  farmId: 'fixture-farm',
  userId: 'fixture-user',
  token: 'fixture-token',
  cloudEnabled: true,
  planId: 'pro',
};
vi.mock('./animalRecordSyncSafety', () => ({
  // Return a fresh snapshot as the production getAnimalSyncContext does.
  // A mutable shared reference would mask mid-request account changes.
  getAnimalSyncContext: () => ({ ...captured }),
  assertAnimalSyncContext: (value: typeof captured) => {
    if (value.farmId !== captured.farmId || value.userId !== captured.userId ||
      value.token !== captured.token) throw new Error('context changed');
  },
  withAnimalSyncRequest: async (callback: (signal: AbortSignal) => Promise<unknown>) =>
    callback(new AbortController().signal),
}));

describe('Issue #947 GET-only cloud identity audit', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    captured.farmId = 'fixture-farm';
    captured.userId = 'fixture-user';
    captured.token = 'fixture-token';
    captured.cloudEnabled = true;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/calves/')) return {
        ok: true, json: async () => [{
          id: 'calving:dummy', calfNumber: '6967', birthday: '2026-10-01',
          salePrice: 990000, note: 'sensitive', authToken: 'must-not-copy',
        }],
      } as Response;
      return {
        ok: true, json: async () => [{ id: 'cow:dummy', earTag: '1111', note: 'private' }],
      } as Response;
    });
  });

  it('uses GET only, excludes sensitive fields, and does not write locally', async () => {
    const result = await readCloudAnimalIdentitySnapshot();
    expect(result.snapshot.source).toBe('cloud');
    expect(result.rawCounts).toEqual({ calves: 1, cattle: 1 });
    expect(result.snapshot.calves).toEqual([{
      id: 'calving:dummy', calfNumber: '6967', birthday: '2026-10-01',
    }]);
    expect(result.snapshot.cattle).toEqual([{ id: 'cow:dummy', earTag: '1111' }]);
    expect(JSON.stringify(result)).not.toContain('990000');
    expect(JSON.stringify(result)).not.toContain('must-not-copy');
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    for (const [path, options] of vi.mocked(globalThis.fetch).mock.calls) {
      expect(String(path)).toMatch(/^\/api\/(calves|cattle)\/record-sync$/);
      expect(options?.method).toBe('GET');
      expect(options?.cache).toBe('no-store');
    }
  });

  it('refuses missing cloud entitlement without issuing a request', async () => {
    captured.cloudEnabled = false;
    await expect(readCloudAnimalIdentitySnapshot()).rejects.toThrow('利用権限');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('refuses malformed cloud rows instead of silently changing counts', async () => {
    globalThis.fetch = vi.fn(async () => ({
      ok: true, json: async () => [{ calfNumber: 'missing id' }],
    } as Response));
    await expect(readCloudAnimalIdentitySnapshot()).rejects.toThrow('記録形式');
  });

  it('refuses an account switch before the second endpoint is called', async () => {
    globalThis.fetch = vi.fn(async () => {
      captured.farmId = 'different-farm';
      return { ok: true, json: async () => [] } as Response;
    });
    await expect(readCloudAnimalIdentitySnapshot()).rejects.toThrow('context changed');
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
});
