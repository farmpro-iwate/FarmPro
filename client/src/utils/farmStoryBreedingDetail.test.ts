import { describe, expect, it } from 'vitest';
import { farmStoryBreedingDetail } from './farmStoryBreedingDetail';

describe('farm story breeding event date semantics', () => {
  it('does not backdate a later pregnancy result onto the insemination date', () => {
    expect(farmStoryBreedingDetail({
      breedingStatus: '授精済み',
      pregnancyResult: '受胎',
    })).toBe('授精済み');
  });
  it('preserves transfer cancellation and contemporaneous breeding details', () => {
    expect(farmStoryBreedingDetail({
      breedingStatus: '移植中止',
      transferCancelReason: '状態不良',
      pregnancyResult: '空胎',
    })).toBe('移植中止・状態不良');
  });
  it('does not fabricate a pregnancy result without a check date', () => {
    expect(farmStoryBreedingDetail({ pregnancyResult: '受胎' })).toBe('繁殖記録を更新');
  });
});
