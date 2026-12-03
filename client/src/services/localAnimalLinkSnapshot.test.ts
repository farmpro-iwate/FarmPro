import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { clearStore, getAllRecords, saveRecord } from '../storage/repository';
import {
  buildLocalAnimalLinkSnapshot,
  auditLocalCalfCalvingLinks,
  auditCrossDeviceCalfIdentityConflicts,
  compareLocalAnimalLinkSnapshots,
  readLocalAnimalLinkSnapshot,
} from './localAnimalLinkSnapshot';

describe('offline read-only calf and calving snapshot', () => {
  beforeEach(async () => {
    await clearStore('calves');
    await clearStore('calvings');
  });

  it('does not pull cloud or modify local records when reading the audit snapshot', async () => {
    await saveRecord('calves', {
      id: 17, calfNumber: '6967', calvingId: 'c1', cloudSyncPending: true,
    });
    await saveRecord('calvings', {
      id: 'c1', calfId: '17', registeredToCalfLedger: true,
      actualCalvingDate: '2026-08-29', cowId: '0254',
    });
    const beforeCalves = await getAllRecords('calves');
    const beforeCalvings = await getAllRecords('calvings');
    const snapshot = await readLocalAnimalLinkSnapshot();
    expect(snapshot.calves).toHaveLength(1);
    expect(snapshot.calves[0]).toMatchObject({
      id: 17, calfNumber: '6967', calvingId: 'c1', cloudSyncPending: true,
    });
    expect(snapshot.calvings[0]).toMatchObject({ id: 'c1', calfId: '17' });
    expect(await getAllRecords('calves')).toEqual(beforeCalves);
    expect(await getAllRecords('calvings')).toEqual(beforeCalvings);
  });

  it('reads only the signed-in farm scoped database', async () => {
    const previousUser = window.localStorage.getItem('farmpro.authUser');
    const farm = (farmId: string) => window.localStorage.setItem('farmpro.authUser', JSON.stringify({
      id: 'audit-user', farmId, farmName: farmId, name: 'Audit', role: 'owner',
      active: true, plan: 'free',
    }));
    try {
      farm('issue947-isolated-a');
      await saveRecord('calves', { id: 17, calfNumber: '6967' });
      farm('issue947-isolated-b');
      await saveRecord('calves', { id: 17, calfNumber: '6613' });
      expect((await readLocalAnimalLinkSnapshot()).calves.map(row => row.calfNumber)).toEqual(['6613']);
      expect((await getAllRecords('calves')).map(row => (row as { calfNumber?: string }).calfNumber)).toEqual(['6613']);
      farm('issue947-isolated-a');
      expect((await readLocalAnimalLinkSnapshot()).calves.map(row => row.calfNumber)).toEqual(['6967']);
    } finally {
      if (previousUser === null) window.localStorage.removeItem('farmpro.authUser');
      else window.localStorage.setItem('farmpro.authUser', previousUser);
    }
  });

  it('refuses to create a missing farm database while auditing', async () => {
    const previousUser = window.localStorage.getItem('farmpro.authUser');
    try {
      window.localStorage.setItem('farmpro.authUser', JSON.stringify({
        id: 'audit-user', farmId: 'issue947-never-created-db',
        farmName: 'Missing', name: 'Audit', role: 'owner', active: true, plan: 'free',
      }));
      await expect(readLocalAnimalLinkSnapshot()).rejects.toThrow('診断用に読み取れません');
    } finally {
      if (previousUser === null) window.localStorage.removeItem('farmpro.authUser');
      else window.localStorage.setItem('farmpro.authUser', previousUser);
    }
  });

  it('compares a strong shared cloud key without assuming matching numeric local IDs', () => {
    const pc = buildLocalAnimalLinkSnapshot([
      { id: 1, syncRecordId: 'manual-calf:abc', calfNumber: '6967' },
    ], []);
    const phone = buildLocalAnimalLinkSnapshot([
      { id: 22, syncRecordId: 'manual-calf:abc', calfNumber: '6968' },
    ], []);
    const result = compareLocalAnimalLinkSnapshots(pc, phone);
    expect(result.sameSyncKey).toEqual(['manual-calf:abc']);
    expect(result.contentDifferences).toEqual(['manual-calf:abc']);
    expect(result.identityUnverified).toBe(0);
  });

  it('reports differing milk-end dates for an explicitly linked calf without overwriting either device', () => {
    const pc = buildLocalAnimalLinkSnapshot([
      { id: 12, calfNumber: '6967', syncRecordId: 'manual-calf:6967', milkEndDate: '2026-11-28' },
    ], []);
    const phone = buildLocalAnimalLinkSnapshot([
      { id: 18, calfNumber: '6967', syncRecordId: 'manual-calf:6967', milkEndDate: '' },
    ], []);
    const before = JSON.stringify([pc, phone]);
    expect(compareLocalAnimalLinkSnapshots(pc, phone)).toEqual({
      sameSyncKey: ['manual-calf:6967'],
      contentDifferences: ['manual-calf:6967'],
      identityUnverified: 0,
    });
    expect(JSON.stringify([pc, phone])).toBe(before);
  });

  it('flags contradictory formal IDs under the same cloud key rather than approving the link', () => {
    const pc = buildLocalAnimalLinkSnapshot([
      { id: 14, syncRecordId: 'manual-calf:collision', calfNumber: 'TEMP-1111',
        identificationNumber: '1111111111', calvingId: 'birth-1111' },
    ], []);
    const phone = buildLocalAnimalLinkSnapshot([
      { id: 2, syncRecordId: 'manual-calf:collision', calfNumber: '5755',
        identificationNumber: '2222222222', calvingId: 'birth-5755' },
    ], []);
    const before = JSON.stringify([pc, phone]);
    expect(auditCrossDeviceCalfIdentityConflicts(pc, phone)).toEqual({
      conflictingSyncKeys: ['manual-calf:collision'], ambiguousSyncKeys: [],
    });
    expect(JSON.stringify([pc, phone])).toBe(before);
  });

  it('holds a sync key that resolves to multiple local calves for manual review', () => {
    const pc = buildLocalAnimalLinkSnapshot([
      { id: 12, syncRecordId: 'manual-calf:duplicate', calfNumber: '6967' },
      { id: 14, syncRecordId: 'manual-calf:duplicate', calfNumber: 'TEMP-1111' },
    ], []);
    const phone = buildLocalAnimalLinkSnapshot([
      { id: 18, syncRecordId: 'manual-calf:duplicate', calfNumber: 'TEMP-1111' },
    ], []);
    expect(auditCrossDeviceCalfIdentityConflicts(pc, phone)).toEqual({
      conflictingSyncKeys: [], ambiguousSyncKeys: ['manual-calf:duplicate'],
    });
  });

  it('does not merge or match two unidentified animals by the same ear tag', () => {
    const pc = buildLocalAnimalLinkSnapshot([
      { id: 2, calfNumber: '6613' },
    ], []);
    const phone = buildLocalAnimalLinkSnapshot([
      { id: 2, calfNumber: '6613' },
    ], []);
    expect(compareLocalAnimalLinkSnapshots(pc, phone)).toEqual({
      sameSyncKey: [], contentDifferences: [], identityUnverified: 2,
    });
  });

  it('does not mutate snapshot inputs during comparison', () => {
    const pc = buildLocalAnimalLinkSnapshot([
      { id: 9, calfNumber: '1111', calvingId: 'calving-1' },
    ], []);
    const phone = buildLocalAnimalLinkSnapshot([
      { id: 11, calfNumber: '1111', calvingId: 'calving-1' },
    ], []);
    const before = JSON.stringify({ pc, phone });
    expect(compareLocalAnimalLinkSnapshots(pc, phone)).toEqual({
      sameSyncKey: [], contentDifferences: [], identityUnverified: 2,
    });
    expect(JSON.stringify({ pc, phone })).toBe(before);
  });
  it('treats legacy calving-derived and local-number-derived sync keys as unverified', () => {
    const pc = buildLocalAnimalLinkSnapshot([
      { id: 12, calfNumber: '6967', syncRecordId: 'calving:duplicate' },
      { id: 14, calfNumber: 'TEMP-1111', syncRecordId: 'local-calf:14' },
    ], []);
    const phone = buildLocalAnimalLinkSnapshot([
      { id: 18, calfNumber: 'TEMP-1111', syncRecordId: 'calving:duplicate' },
      { id: 14, calfNumber: '5755', syncRecordId: 'local-calf:14' },
    ], []);
    expect(compareLocalAnimalLinkSnapshots(pc, phone)).toEqual({
      sameSyncKey: [], contentDifferences: [], identityUnverified: 4,
    });
  });

  it('reports duplicate and contradictory calf-to-calving links without mutating records', () => {
    const snapshot = buildLocalAnimalLinkSnapshot([
      { id: 12, calfNumber: '6967', calvingId: 'shared' },
      { id: 14, calfNumber: 'TEMP-1111', calvingId: 'shared' },
      { id: 22, calfNumber: '6613', calvingId: 'missing' },
    ], [{ id: 'shared', calfId: '12', registeredToCalfLedger: true } as any]);
    const original = JSON.stringify(snapshot);
    expect(auditLocalCalfCalvingLinks(snapshot)).toEqual({
      duplicateCalvingIds: ['shared'],
      missingCalvingIds: ['missing'],
      mismatchedCalfIds: ['shared'],
    });
    expect(JSON.stringify(snapshot)).toBe(original);
  });

  it('does not approve a duplicated calving ID when formal calf numbers conflict', () => {
    const pc = buildLocalAnimalLinkSnapshot([
      { id: 12, calfNumber: '6967', calvingId: 'duplicate' },
      { id: 14, calfNumber: 'TEMP-1111', calvingId: 'duplicate' },
    ], []);
    const phone = buildLocalAnimalLinkSnapshot([
      { id: 18, calfNumber: 'TEMP-1111', calvingId: 'duplicate' },
    ], []);
    expect(compareLocalAnimalLinkSnapshots(pc, phone)).toEqual({
      sameSyncKey: [], contentDifferences: [], identityUnverified: 3,
    });
  });

});
