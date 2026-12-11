import { describe, expect, it } from 'vitest';
import { prepareAnimalIdentitySnapshot } from './animalSnapshotPreparation';
import { compareIdentityExchanges, parseIdentityExchange, serializeIdentityExchange } from './animalIdentityExchange';

const make = (source: 'pc' | 'phone' | 'cloud', id: number | string, number: string, farmId = 'farm-test') =>
  prepareAnimalIdentitySnapshot(farmId, source, [
    { id, calfNumber: number, birthday: '2026-11-11', note: 'PRIVATE NOTES', salePrice: 990000 },
  ], []);
const date = '2026-12-11T01:10:00.000Z';
const capture = (source: 'pc' | 'phone' | 'cloud', id: string | number, number: string, key: string, farmId = 'farm-test') =>
  serializeIdentityExchange(make(source, id, number, farmId), date, key);

describe('Issue #947 explicit identity-only transfer and comparison', () => {
  it('round trips allowlisted animal identity without notes, financial fields or mutations', () => {
    const source = make('pc', 14, '6967');
    const before = JSON.stringify(source);
    const json = serializeIdentityExchange(source, date, 'pc_0001');
    expect(json).not.toContain('PRIVATE NOTES');
    expect(json).not.toContain('990000');
    const parsed = parseIdentityExchange(json);
    expect(parsed.preparation).toEqual(source);
    expect(JSON.stringify(source)).toBe(before);
  });

  it('compares three farm-matched sources but does not equate recycled numeric IDs', () => {
    const result = compareIdentityExchanges([
      capture('pc', 14, '6967', 'pc_0002'),
      capture('phone', 14, '1111', 'phone_0002'),
      capture('cloud', 'cloud-6967', '6967', 'cloud_0002'),
    ]);
    expect(result.comparison.rawRecords.pc.calves).toBe(1);
    expect(result.comparison.rawRecords.phone.calves).toBe(1);
    expect(result.comparison.rawRecords.cloud.calves).toBe(1);
    expect(result.comparison.comparison.matches).toContainEqual(
      expect.objectContaining({ kind: 'candidate-ear-tag', evidence: '6967' }));
    expect(result.comparison.comparison.canonicalAnimalCount).toBeNull();
    expect(result.migrationAllowed).toBe(false);
  });

  it('refuses farm mismatch or duplicate capture identifiers', () => {
    const captures = [
      capture('pc', 14, '6967', 'pc_0003'),
      capture('phone', 14, '6967', 'phone_0003', 'another-farm'),
      capture('cloud', 'cloud-1', '6967', 'cloud_0003'),
    ];
    expect(() => compareIdentityExchanges(captures)).toThrow('農場ID');
    captures[1] = capture('phone', 14, '6967', 'pc_0003');
    expect(() => compareIdentityExchanges(captures)).toThrow('重複');
  });

  it('rejects hidden sensitive fields in transferred data, not just omits them', () => {
    const payload = JSON.parse(capture('pc', 14, '6967', 'pc_0004'));
    payload.preparation.snapshot.calves[0].salePrice = 900000;
    expect(() => parseIdentityExchange(JSON.stringify(payload))).toThrow('不正な項目');
  });

  it('rejects tampered counts or duplicate-local-key reports', () => {
    const payload = JSON.parse(capture('pc', 14, '6967', 'pc_0005'));
    payload.preparation.rawCounts.calves = 3;
    expect(() => parseIdentityExchange(JSON.stringify(payload))).toThrow('原本件数');
    payload.preparation.rawCounts.calves = 1;
    payload.preparation.duplicateLocalKeys = ['calf:14'];
    expect(() => parseIdentityExchange(JSON.stringify(payload))).toThrow('端末内ID');
  });

  it('rejects malformed dates, unsupported version and missing snapshots', () => {
    const payload = JSON.parse(capture('pc', 14, '6967', 'pc_0006'));
    payload.capturedAt = '2026-12-11';
    expect(() => parseIdentityExchange(JSON.stringify(payload))).toThrow('取得時刻');
    payload.capturedAt = date;
    payload.version = 2;
    expect(() => parseIdentityExchange(JSON.stringify(payload))).toThrow('形式');
    expect(() => compareIdentityExchanges([])).toThrow('3件');
  });

  it('never uses the animal name or matches bare local IDs as confirmed identity', () => {
    const result = compareIdentityExchanges([
      capture('pc', 14, '6967', 'pc_0007'),
      capture('phone', 14, '1111', 'phone_0007'),
      capture('cloud', 'cloud-22', '2222', 'cloud_0007'),
    ]);
    expect(result.comparison.comparison.matches).toEqual([]);
    expect(result.comparison.reviewRequired).toBe(true);
  });
});
