import { describe, expect, it } from 'vitest';
import { assertAnimalUidWrite, compatibleAnimalUid, sameAnimalUid, uniqueAnimalUid } from './animalUidIdentity';
const uid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const row = { id: 1, animalUid: uid };
describe('individual identity contract', () => {
  it('accepts case-insensitive equivalence and legacy pairs only', () => {
    expect(sameAnimalUid(uid, uid.toUpperCase())).toBe(true);
    expect(compatibleAnimalUid(undefined, undefined)).toBe(true);
    expect(compatibleAnimalUid(undefined, uid)).toBe(false);
    expect(compatibleAnimalUid(uid, undefined)).toBe(false);
    expect(compatibleAnimalUid('invalid', 'invalid')).toBe(false);
  });
  it('refuses duplicate identities even under different IDs or deleted records', () => {
    const tombstone = { id: 2, animalUid: uid.toUpperCase(), deletedAt: '2026-01-01' };
    expect(uniqueAnimalUid([row, tombstone], row)).toBe(false);
    expect(() => assertAnimalUidWrite([tombstone], row)).toThrow();
    expect(() => assertAnimalUidWrite([row], { id: 1 })).not.toThrow();
    expect(() => assertAnimalUidWrite([row], { id: 1 }, row)).toThrow();
    expect(() => assertAnimalUidWrite([], row, { id: 1 })).toThrow();
    expect(() => assertAnimalUidWrite([row], row, row)).not.toThrow();
  });
});
