import { describe, expect, it } from 'vitest';
import { prepareAnimalIdentitySnapshot } from './animalSnapshotPreparation';
import { auditCrossSnapshots } from './animalCrossSnapshotAudit';

describe('Issue #947 identity-only snapshot preparation (no I/O)', () => {
  it('keeps only explicitly allowed identity fields and does not mutate input', () => {
    const calves = [{
      id: 14, calfNumber: '6967', identificationNumber: '000000006967',
      birthday: '2026-11-01', syncRecordId: 'manual-calf:test',
      cloudSyncPending: true, milkAmount: 6,
      salePrice: 950000, contactEmail: 'secret@example.invalid',
      token: 'never-export', note: 'personal free text',
    }];
    const before = JSON.stringify(calves);
    const result = prepareAnimalIdentitySnapshot('farm-1', 'pc', calves, []);
    expect(result.snapshot.calves).toEqual([{
      id: 14, calfNumber: '6967', identificationNumber: '000000006967',
      birthday: '2026-11-01', syncRecordId: 'manual-calf:test',
    }]);
    expect(JSON.stringify(calves)).toEqual(before);
    expect(JSON.stringify(result)).not.toContain('secret@example.invalid');
    expect(JSON.stringify(result)).not.toContain('950000');
    expect(JSON.stringify(result)).not.toContain('never-export');
  });

  it('preserves leading zeros and records local duplicates only within a store', () => {
    const result = prepareAnimalIdentitySnapshot('farm-1', 'phone',
      [{ id: 14, calfNumber: '0014' }, { id: 14, calfNumber: '0020' }],
      [{ id: 14, earTag: '0007' }]);
    expect(result.duplicateLocalKeys).toEqual(['calf:14']);
    expect(result.snapshot.cattle[0].earTag).toBe('0007');
    expect(result.rawCounts).toEqual({ calves: 2, cattle: 1 });
  });

  it('refuses unscoped or invalid input before producing a comparison', () => {
    expect(() => prepareAnimalIdentitySnapshot('', 'pc', [], [])).toThrow('農場ID');
    expect(() => prepareAnimalIdentitySnapshot('farm-1', 'pc',
      [{ calfNumber: '1111' } as never], [])).toThrow('IDがない');
  });

  it('can feed the pure cross-snapshot audit without using the DB', () => {
    const pc = prepareAnimalIdentitySnapshot('farm-1', 'pc',
      [{ id: 14, calfNumber: '6967', birthday: '2026-11-01' }], []);
    const phone = prepareAnimalIdentitySnapshot('farm-1', 'phone',
      [{ id: 14, calfNumber: '1111', birthday: '2026-10-01' }], []);
    const compared = auditCrossSnapshots([pc.snapshot, phone.snapshot]);
    expect(compared.matches).toEqual([]);
    expect(compared.rawRowsBySource).toMatchObject({ pc: 1, phone: 1 });
    expect(compared.canonicalAnimalCount).toBeNull();
  });
});
