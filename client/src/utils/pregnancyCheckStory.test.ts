import { describe, expect, it } from 'vitest';
import { pregnancyCheckStoryItem } from './pregnancyCheckStory';

const cows = [{ id: 25, earTag: '0254', name: 'おと' }];
const today = '2026-12-14';

describe('pregnancy examination in farm story', () => {
  it('shows a completed examination on its real date, independently of insemination', () => {
    const result = pregnancyCheckStoryItem({
      id: 44, cowEarTag: '0254', cowName: 'おと',
      pregnancyCheckDate: '2026-12-14', pregnancyResult: '受胎',
    }, cows, today);
    expect(result).toMatchObject({
      id: 'pregnancy-check-44', date: '2026-12-14',
      categoryId: 'breeding', category: '妊娠鑑定',
      title: '0254 おと：妊娠鑑定', detail: '結果：受胎',
      animalKind: 'cattle', animalId: 25,
      sourcePath: '/pregnancy-checks/44/edit',
    });
  });
  it('does not invent an examination from insemination or updated timestamps', () => {
    const source = {
      id: 44, cowEarTag: '0254', cowName: 'おと',
      inseminationDate: '2026-11-13', pregnancyCheckExpectedDate: '2026-12-14',
      updatedAt: '2026-12-14',
    };
    expect(pregnancyCheckStoryItem(source, cows, today)).toBeNull();
  });
  it('does not show future examinations and accepts the legacy examination date', () => {
    expect(pregnancyCheckStoryItem({
      id: 3, cowEarTag: '0254', pregnancyCheckDate: '2026-12-15',
    }, cows, today)).toBeNull();
    expect(pregnancyCheckStoryItem({
      id: 3, cowEarTag: '0254', pregnancyDiagnosisDate: '2026-12-14',
      pregnancyResult: '空胎',
    }, cows, today)?.detail).toBe('結果：空胎');
  });
  it('does not guess a chart ID if ear tags are not uniquely matched', () => {
    const item = pregnancyCheckStoryItem({
      id: 44, cowEarTag: '0254', cowName: 'おと',
      pregnancyCheckDate: today, pregnancyResult: '受胎',
    }, [...cows, { id: 26, earTag: '0254', name: '別の牛' }], today);
    expect(item?.animalId).toBeUndefined();
    expect(item?.sourcePath).toBe('/pregnancy-checks/44/edit');
  });
});
