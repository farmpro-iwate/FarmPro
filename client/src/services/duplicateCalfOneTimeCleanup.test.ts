import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { FARM_PRO_STORE_NAMES } from '../storage/db';
import { clearStore, getAllRecords, saveRecordPreservingTimestamps } from '../storage/repository';
import { previewOneTimeDuplicateCleanup, commitOneTimeDuplicateCleanup } from './duplicateCalfOneTimeCleanup';

const birth = 'birth-947-test';
const originalA = {
  id: 31, calfNumber: 'TEMP-A', calvingId: birth, birthday: '2026-11-11',
  createdAt: '2026-11-11T00:25:15.282Z', updatedAt: '2026-11-19T03:16:43.992Z',
};
const originalB = {
  id: 32, calfNumber: 'TEMP-B', calvingId: birth, birthday: '2026-11-11',
  createdAt: '2026-11-19T03:49:05.716Z', updatedAt: '2026-11-19T05:09:02.015Z',
};

async function seed() {
  await saveRecordPreservingTimestamps('calves', originalA);
  await saveRecordPreservingTimestamps('calves', originalB);
  for (let i = 0; i < 11; i++) {
    await saveRecordPreservingTimestamps('calves', {
      id: 100 + i, calfNumber: String(7000 + i), birthday: '2026-01-01',
    });
  }
  await saveRecordPreservingTimestamps('calvings', { id: birth, calfId: '32' });
  for (const store of ['sales', 'treatments', 'activityRecords', 'expenses'] as const)
    await saveRecordPreservingTimestamps(store, { id: `ref-${store}`, calfId: '32' });
}
async function snapshot() {
  const result: Record<string, unknown> = {};
  for (const store of FARM_PRO_STORE_NAMES) result[store] = await getAllRecords(store);
  return result;
}

describe('Issue #947 strictly scoped duplicate cleanup', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    window.localStorage.setItem('farmpro.authUser', JSON.stringify({
      id: 'fixture-user', farmId: 'one-time-cleanup-947', active: true, plan: 'free',
    }));
    for (const store of FARM_PRO_STORE_NAMES) await clearStore(store);
    await seed();
  });

  it('preview makes no writes and only a fully validated user action removes A', async () => {
    const before = await snapshot();
    const preview = await previewOneTimeDuplicateCleanup();
    expect(preview).toMatchObject({ eligible: true, originalsBefore: 13, didRemove: false });
    expect(await snapshot()).toEqual(before);
    const result = await commitOneTimeDuplicateCleanup();
    expect(result).toMatchObject({ didRemove: true, originalsBefore: 13, originalsAfter: 12 });
    const after = await snapshot();
    expect((after.calves as { id: number }[]).some(row => row.id === 31)).toBe(false);
    expect((after.calves as { id: number }[]).some(row => row.id === 32)).toBe(true);
    for (const store of FARM_PRO_STORE_NAMES.filter(name => name !== 'calves'))
      expect(after[store]).toEqual(before[store]);
  });

  it('refuses cleanup if another store references A and changes nothing', async () => {
    await saveRecordPreservingTimestamps('vaccines', {
      id: 'vaccine-A', targetCalfId: '31', medicine: 'private',
    });
    const before = await snapshot();
    await expect(commitOneTimeDuplicateCleanup()).rejects.toThrow('vaccines');
    expect(await snapshot()).toEqual(before);
  });

  it('refuses cleanup if the mother calving points to A', async () => {
    await saveRecordPreservingTimestamps('calvings', { id: birth, calfId: '31' });
    const before = await snapshot();
    await expect(commitOneTimeDuplicateCleanup()).rejects.toThrow('分娩原本');
    expect(await snapshot()).toEqual(before);
  });

  it('refuses when the expected record count has changed', async () => {
    await saveRecordPreservingTimestamps('calves', { id: 111, birthday: '2026-01-01' });
    await expect(commitOneTimeDuplicateCleanup()).rejects.toThrow('13件');
    expect(await getAllRecords('calves')).toHaveLength(14);
  });

  it('refuses any cleanup on cloud-sync capable plans', async () => {
    window.localStorage.setItem('farmpro.plan', 'standard');
    const before = await snapshot();
    await expect(commitOneTimeDuplicateCleanup()).rejects.toThrow('Free版専用');
    expect(await snapshot()).toEqual(before);
  });
});
