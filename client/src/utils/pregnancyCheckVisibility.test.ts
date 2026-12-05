import { describe, expect, it } from 'vitest';
import { isActivePregnancyCheck } from './pregnancyCheckVisibility';
import type { Breeding } from '../types/breeding';

const base = { id: 'breeding-01', cowEarTag: '1234', cowName: 'テスト牛', breedingStatus: '受胎' } as Breeding;

describe('pregnancy check list visibility', () => {
  it('hides a breeding linked to a completed calving', () => {
    expect(isActivePregnancyCheck({ ...base, calvingId: 'calving-1' })).toBe(false);
    expect(isActivePregnancyCheck({ ...base, breedingStatus: '分娩済み' })).toBe(false);
    expect(isActivePregnancyCheck({ ...base, status: '分娩済み' })).toBe(false);
  });
  it('keeps other pregnancy cycles of the same cow visible', () => {
    expect(isActivePregnancyCheck({ ...base, id: 'next-cycle' })).toBe(true);
  });
  it('returns to the list after calving is cancelled and linkage cleared', () => {
    const calved = { ...base, calvingId: 'calving-1', breedingStatus: '分娩済み' };
    expect(isActivePregnancyCheck(calved)).toBe(false);
    expect(isActivePregnancyCheck({ ...calved, calvingId: '', breedingStatus: '受胎' })).toBe(true);
  });
  it('hides a legacy breeding with an exact link from the calving record', () => {
    expect(isActivePregnancyCheck(base, new Set(['breeding-01']))).toBe(false);
    expect(isActivePregnancyCheck({ ...base, id: 'next-cycle' }, new Set(['breeding-01']))).toBe(true);
    expect(isActivePregnancyCheck(base, new Set())).toBe(true);
  });
  it('does not silently hide old unlinked breeding records', () => {
    expect(isActivePregnancyCheck({ ...base, id: 'legacy' })).toBe(true);
  });
});
