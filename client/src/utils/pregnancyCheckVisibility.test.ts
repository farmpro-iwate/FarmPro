import { describe, expect, it } from 'vitest';
import { isActivePregnancyCycle } from './pregnancyCheckVisibility';
import type { Breeding } from '../types/breeding';

const breeding = (input: Partial<Breeding> & { id: string | number }): Breeding =>
  ({ breedingStatus: '受胎', pregnancyResult: '受胎', ...input } as Breeding);

describe('DB5 pregnancy working list visibility', () => {
  it('hides a calving linked by the calving record even if breeding status was rolled back', () => {
    expect(isActivePregnancyCycle(breeding({ id: 'old', breedingStatus: '受胎' }), new Set(['old']))).toBe(false);
  });
  it('hides a completed cycle with only a forward calvingId or calved status', () => {
    expect(isActivePregnancyCycle({ ...breeding({ id: 1 }), calvingId: 'calving-1' }, new Set())).toBe(false);
    expect(isActivePregnancyCycle(breeding({ id: 1, breedingStatus: '分娩済み' }), new Set())).toBe(false);
  });
  it('keeps an unrelated cycle for the same cow visible', () => {
    expect(isActivePregnancyCycle(breeding({ id: 'later', cowEarTag: '0476' }), new Set(['old']))).toBe(true);
  });
  it('does not infer calving when the historical record lacks an explicit link', () => {
    expect(isActivePregnancyCycle(breeding({ id: 42 }), new Set())).toBe(true);
  });
  it('restores a cycle to the working list after its exact calving link is removed', () => {
    const row = breeding({ id: 42 });
    expect(isActivePregnancyCycle(row, new Set(['42']))).toBe(false);
    expect(isActivePregnancyCycle(row, new Set())).toBe(true);
  });
});
