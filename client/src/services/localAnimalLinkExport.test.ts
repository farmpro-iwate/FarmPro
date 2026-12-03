import { describe, expect, it } from 'vitest';
import { buildLocalAnimalLinkSnapshot } from './localAnimalLinkSnapshot';
import { makeLocalAnimalLinkExport } from './localAnimalLinkExport';

describe('minimal local animal-link audit export', () => {
  it('serializes the link identifiers without modifying the source snapshot', () => {
    const snapshot = buildLocalAnimalLinkSnapshot([
      { id: 17, calfNumber: '6967', calvingId: 'calving-a',
        syncRecordId: 'calving:calving-a', cloudSyncPending: true },
    ], [{ id: 'calving-a', calfId: '17', actualCalvingDate: '2026-08-29',
      cowId: '0254', registeredToCalfLedger: true }]);
    const before = JSON.stringify(snapshot);
    const exported = JSON.parse(makeLocalAnimalLinkExport(snapshot, '2026-12-03T00:00:00.000Z'));
    expect(exported.format).toBe('farmpro-local-animal-link-audit');
    expect(exported.calves[0]).toMatchObject({ calfNumber: '6967', calvingId: 'calving-a' });
    expect(exported.calvings[0].calfId).toBe('17');
    expect(JSON.stringify(snapshot)).toBe(before);
  });
});
