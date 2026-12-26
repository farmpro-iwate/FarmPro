import { describe, expect, it } from 'vitest';
import { activityRegistrationItems, getAnimalActivityItems, type ActivityTarget } from './activityRegistration';

const calf: ActivityTarget = { kind: 'calf', id: '202', number: 'TEMP-20260102-001', name: '', isWeaned: true };
const cow: ActivityTarget = { kind: 'cattle', id: '101', number: '0456', name: '同じ番号の牛' };
const procedures = ['治療', '投薬', '去勢', '削蹄', '除角', 'ワクチン'];
function getLinks(target: ActivityTarget) {
  return getAnimalActivityItems(target).map(item => ({ ...item, url: new URL(item.path, 'https://fixture.invalid') }));
}

describe('single activity registration catalogue', () => {
  it.each([cow, calf])('global and individual procedure choices use the same order and form: $kind', target => {
    const rows = getLinks(target).filter(item => procedures.includes(item.label));
    expect(rows.map(item => item.label)).toEqual(procedures);
    expect(activityRegistrationItems.filter(item => procedures.includes(item.label)).map(item => item.label)).toEqual(procedures);
    for (const row of rows) {
      const global = activityRegistrationItems.find(item => item.key === row.key)!;
      const original = new URL(global.path, 'https://fixture.invalid');
      expect(row.url.pathname).toBe(original.pathname);
      expect(row.url.searchParams.get('recordType')).toBe(original.searchParams.get('recordType'));
      expect(row.url.searchParams.get('targetNumber')).toBe(target.number);
      expect(row.url.searchParams.get('returnTo')).toBe(`/${target.kind === 'calf' ? 'calves' : 'cattle'}/${target.id}`);
      if (row.key === 'vaccine') expect(row.url.searchParams.get('targetType')).toBe(target.kind === 'calf' ? '子牛' : '成牛');
      else expect(row.url.searchParams.get(target.kind === 'calf' ? 'calfId' : 'cattleId')).toBe(String(target.id));
    }
  });
  it('retains contextual weaning, pregnancy, sale and farm behavior', () => {
    const calfItems = getLinks(calf);
    expect(calfItems.find(item => item.key === 'weaning')).toMatchObject({ label: '離乳記録を確認・修正', path: '/calf-feeding-weaning/202/edit' });
    expect(calfItems.some(item => item.key === 'pregnancy')).toBe(false);
    expect(calfItems.find(item => item.key === 'sale')?.url.searchParams.get('targetNumber')).toBe('');
    expect(calfItems.find(item => item.key === 'sale')?.url.searchParams.get('calfId')).toBe('202');
    expect(calfItems.find(item => item.key === 'farm')?.path).toBe('/activities/new?type=farm');
    const cattleItems = getLinks(cow);
    expect(cattleItems.find(item => item.key === 'pregnancy')?.url.pathname).toBe('/pregnancy-checks');
    expect(cattleItems.some(item => item.key === 'weaning')).toBe(false);
  });
  it('sold, deceased and breeding-inactive statuses remain guarded', () => {
    expect(getAnimalActivityItems({...calf,isSold:true}).map(x=>x.key)).toEqual(['farm']);
    expect(getAnimalActivityItems({...cow,isDeceased:true}).map(x=>x.key)).toEqual(['farm','lifecycle']);
    expect(getAnimalActivityItems({...cow,breedingInactive:true}).map(x=>x.key)).toEqual(['treatment','medication','castration','hoof','dehorning','vaccine','sale','farm','animal','lifecycle']);
    expect(getAnimalActivityItems(null).map(x=>x.key)).toEqual(['farm']);
  });
});
