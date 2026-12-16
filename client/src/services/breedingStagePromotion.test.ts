import { describe, expect, it } from 'vitest';
import type { Breeding } from '../types/breeding';
import type { Cattle, CattleInput } from '../types/cattle';
import { findEligibleHeiferForPromotion, promoteSavedHeifer, saveBreedingThenPromote } from './breedingStagePromotion';

const cow = { id: 12, name: 'ひめこ', earTag: '5754', sex: '雌', stage: '育成牛' } as Cattle;
const pregnancy = { cowEarTag: '5754', cowName: 'ひめこ', pregnancyResult: '受胎', pregnancyCheckDate: '2026-12-15' } as Breeding;
describe('受胎確認による同じ牛の育成牛→繁殖牛移行', () => {
  it('受胎と鑑定日があり台帳で一意なら既存牛だけを返す', () => {
    expect(findEligibleHeiferForPromotion(pregnancy, [cow])).toBe(cow);
  });
  it.each([
    { pregnancyResult: '未鑑定' },
    { pregnancyResult: '空胎' },
    { pregnancyResult: '' },
    { pregnancyCheckDate: '' },
    { cowEarTag: '' },
    { cowName: '' },
    { cowName: '別の牛' },
  ])('種付のみ・受胎未確認・識別不足では移行しない (%j)', change => {
    expect(findEligibleHeiferForPromotion({ ...pregnancy, ...change }, [cow])).toBeNull();
  });
  it('同じ耳標番号が牛台帳内で重複している場合は移行しない', () => {
    expect(findEligibleHeiferForPromotion(pregnancy, [cow, { ...cow, id: 21 }])).toBeNull();
  });
  it('既に繁殖牛なら移行しない', () => {
    expect(findEligibleHeiferForPromotion(pregnancy, [{ ...cow, stage: '繁殖牛' }])).toBeNull();
  });
  it('オスや削除済みの記録は移行しない', () => {
    expect(findEligibleHeiferForPromotion(pregnancy, [{ ...cow, sex: '雄' }])).toBeNull();
    expect(findEligibleHeiferForPromotion(pregnancy, [{ ...cow, deletedAt: '2026-12-15' } as Cattle])).toBeNull();
  });
});

describe('保存済み受胎記録から同じ牛IDを更新', () => {
  it('受胎後は既存の牛IDの区分だけを変更し、新規登録しない', async () => {
    const updates: Array<{ id: string; input: CattleInput }> = [];
    const applied = await promoteSavedHeifer(pregnancy, {
      listCattle: async () => [cow],
      updateExistingCattle: async (id, input) => {
        updates.push({ id, input });
      },
    });
    expect(applied).toBe(true);
    expect(updates).toHaveLength(1);
    expect(updates[0].id).toBe('12');
    expect(updates[0].input).toMatchObject({
      id: 12, earTag: '5754', name: 'ひめこ', stage: '繁殖牛',
    });
    expect(cow.stage).toBe('育成牛');
  });
  it('種付のみ・空胎・同耳標重複では保存済み記録からの区分変更なし', async () => {
    for (const [record, cattle] of [
      [{ ...pregnancy, pregnancyResult: '未鑑定' }, [cow]],
      [{ ...pregnancy, pregnancyResult: '空胎' }, [cow]],
      [pregnancy, [cow, { ...cow, id: 13 }]],
    ] as const) {
      let updates = 0;
      const applied = await promoteSavedHeifer(record, {
        listCattle: async () => [...cattle],
        updateExistingCattle: async () => { updates += 1; },
      });
      expect(applied).toBe(false);
      expect(updates).toBe(0);
    }
  });
  it('牛台帳更新が失敗した場合に成功と見せかけず例外を伝える', async () => {
    await expect(promoteSavedHeifer(pregnancy, {
      listCattle: async () => [cow],
      updateExistingCattle: async () => { throw new Error('同期競合'); },
    })).rejects.toThrow('同期競合');
  });
  it('同じ牛がすでに繁殖牛なら再度変更しない', async () => {
    let updates = 0;
    expect(await promoteSavedHeifer(pregnancy, {
      listCattle: async () => [{ ...cow, stage: '繁殖牛' }],
      updateExistingCattle: async () => { updates += 1; },
    })).toBe(false);
    expect(updates).toBe(0);
  });
});

describe('繁殖記録の正式保存→牛台帳更新の順序', () => {
  it('保存完了後にだけ、保存された受胎記録で区分変更する', async () => {
    const events: string[] = [];
    const savedRecord = { ...pregnancy, id: 'pregnancy-001' };
    const result = await saveBreedingThenPromote(
      async () => {
        events.push('save-start');
        await Promise.resolve();
        events.push('save-complete');
        return savedRecord;
      },
      async saved => {
        events.push('promotion');
        expect(saved).toBe(savedRecord);
      },
    );
    expect(result).toBe(savedRecord);
    expect(events).toEqual(['save-start', 'save-complete', 'promotion']);
  });
  it('繁殖記録が保存失敗なら牛台帳を変更しない', async () => {
    let promoted = false;
    await expect(saveBreedingThenPromote(
      async (): Promise<Breeding> => { throw new Error('繁殖同期競合'); },
      async () => { promoted = true; },
    )).rejects.toThrow('繁殖同期競合');
    expect(promoted).toBe(false);
  });
  it('区分変更失敗を保存成功と誤認させず、重複作成もしない', async () => {
    let saveCalls = 0;
    let promotionCalls = 0;
    await expect(saveBreedingThenPromote(
      async () => { saveCalls += 1; return pregnancy; },
      async () => { promotionCalls += 1; throw new Error('区分更新失敗'); },
    )).rejects.toThrow('区分更新失敗');
    expect(saveCalls).toBe(1);
    expect(promotionCalls).toBe(1);
  });
  it('再保存した時、既に繁殖牛なら追加の更新は発生しない', async () => {
    let record = { ...cow };
    let updates = 0;
    const promote = async (saved: Breeding) => {
      await promoteSavedHeifer(saved, {
        listCattle: async () => [record],
        updateExistingCattle: async (_id, input) => {
          updates += 1;
          record = { ...record, ...input };
        },
      });
    };
    await saveBreedingThenPromote(async () => pregnancy, promote);
    await saveBreedingThenPromote(async () => pregnancy, promote);
    expect(updates).toBe(1);
    expect(record.id).toBe(12);
    expect(record.stage).toBe('繁殖牛');
  });
});
