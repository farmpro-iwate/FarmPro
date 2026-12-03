import { describe, expect, it } from 'vitest';
import { planCalfUidMigration } from './calfUidMigrationPlan';

describe('read-only calf animal UID migration plan', () => {
  const uid1 = '11111111-1111-4111-8111-111111111111';
  const uid2 = '22222222-2222-4222-8222-222222222222';

  it('retains only a unique independently generated manual-calf UUID', () => {
    const rows = [
      { id: 3, calfNumber: '6967', syncRecordId: `manual-calf:${uid1}` },
      { id: 14, calfNumber: '仮-1111', syncRecordId: 'calving:shared' },
      { id: 2, calfNumber: '5755', syncRecordId: 'local-calf:2' },
    ];
    const before = JSON.stringify(rows);
    expect(planCalfUidMigration(rows)).toEqual({
      retain: [{ localId: 3, animalUid: uid1 }],
      review: [
        { localId: 14, reason: '確定したUUIDがないため個体確認が必要' },
        { localId: 2, reason: '確定したUUIDがないため個体確認が必要' },
      ],
    });
    expect(JSON.stringify(rows)).toBe(before);
  });

  it('holds duplicate manual UUIDs for human review rather than merging calves', () => {
    expect(planCalfUidMigration([
      { id: 3, syncRecordId: `manual-calf:${uid1}` },
      { id: 14, syncRecordId: `manual-calf:${uid1}` },
    ])).toEqual({
      retain: [],
      review: [
        { localId: 3, reason: '同じ個体UIDを持つ記録が複数ある' },
        { localId: 14, reason: '同じ個体UIDを持つ記録が複数ある' },
      ],
    });
  });

  it('keeps a valid persisted animal UID but blocks conflicting sync identity', () => {
    expect(planCalfUidMigration([
      { id: 3, animalUid: uid1, syncRecordId: `manual-calf:${uid1}` },
      { id: 4, animalUid: uid2, syncRecordId: `manual-calf:${uid1}` },
      { id: 5, animalUid: 'not-a-uuid' },
    ])).toEqual({
      retain: [{ localId: 3, animalUid: uid1 }],
      review: [
        { localId: 4, reason: '個体UIDの形式または対応が不正' },
        { localId: 5, reason: '個体UIDの形式または対応が不正' },
      ],
    });
  });

  it('does not promote a lookalike non-UUID cloud key to the identity authority', () => {
    expect(planCalfUidMigration([
      { id: 3, syncRecordId: 'manual-calf:abc' },
      { id: 4, calfNumber: '6967', calvingId: 'birth-1' },
    ]).retain).toEqual([]);
  });
});
