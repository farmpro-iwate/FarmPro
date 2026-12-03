import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({
  token: 'fixture-token',
  farmId: 'farm-A',
}));
vi.mock('./authClient', () => ({
  getAuthToken: () => session.token,
  getStoredAuthUser: () => ({ farmId: session.farmId, active: true }),
}));
import { fetchPreviewCloudIdentityAudit } from './previewCloudIdentityAudit';

const payload = (farmId: string) => ({
  version: 1, atomicSnapshot: false, farmId,
  capturedAt: '2026-12-03T00:00:00.000Z',
  counts: { calves: 1, cattle: 0 },
  calves: [{ id: 'manual-calf:test', calfNumber: '6892', milkEndDate: '', managementStatus: '育成中' }],
  cattle: [],
});
describe('isolated cloud audit session/farm binding', () => {
  beforeEach(() => {
    session.token = 'fixture-token';
    session.farmId = 'farm-A';
  });
  afterEach(() => vi.unstubAllGlobals());

  it('returns only a response matching the initiating farm', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true, text: async () => JSON.stringify(payload('farm-A')),
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchPreviewCloudIdentityAudit(true);
    expect(result.farmId).toBe('farm-A');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][0]).toContain('/api/diagnostics/');
  });

  it('rejects cross-farm response even when authenticated request returns 200', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true, text: async () => JSON.stringify(payload('farm-B')),
    }));
    await expect(fetchPreviewCloudIdentityAudit(true)).rejects.toThrow('農場ID');
  });

  it('rejects a changed farm session before returning a previously received response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true, text: async () => {
        session.farmId = 'farm-B';
        return JSON.stringify(payload('farm-A'));
      },
    }));
    await expect(fetchPreviewCloudIdentityAudit(true)).rejects.toThrow('切り替わった');
  });
});
