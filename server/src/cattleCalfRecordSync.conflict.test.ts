import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runWithFarm } from './farmContext';
import { deleteSyncedCattleRecord, listSyncedCattleRecords, syncCattleRecord, type CattleRecordSyncConditions } from './cattleRecordSyncStore';
import { deleteSyncedCalf, listSyncedCalves, syncCalf } from './calfSyncStore';
import { createCattle, updateCattle } from './dataStore';
import { createCalf, updateCalf } from './calfStore';
import { exportBackup, importBackup } from './backupStore';
import { writeJson } from './jsonStore';
import type { AnimalLifecycle } from './animalLifecycle';

const previousDataDir = process.env.FARMPRO_DATA_DIR;
let temporaryDataDir = '';
before(async () => {
  temporaryDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-cattle-calf-conflicts-'));
  process.env.FARMPRO_DATA_DIR = temporaryDataDir;
});
after(async () => {
  if (previousDataDir === undefined) delete process.env.FARMPRO_DATA_DIR;
  else process.env.FARMPRO_DATA_DIR = previousDataDir;
  if (temporaryDataDir) await fs.rm(temporaryDataDir, { recursive: true, force: true });
});

const firstTime = '2026-11-01T00:00:00.000Z';
const oldEditTime = '2026-11-01T01:00:00.000Z';
const latestEditTime = '2026-11-01T02:00:00.000Z';
const cow = {
  id: 'idn:fixture-cow', earTag: 'FIXTURE-COW', identificationNumber: 'fixture-cow',
  name: 'Initial cow', birthday: '2024-01-01', createdAt: firstTime, updatedAt: firstTime,
};
const calf = {
  id: 'manual-calf:fixture-calf', calfNumber: 'FIXTURE-CALF', name: 'Initial calf',
  birthday: '2026-01-01', createdAt: firstTime, updatedAt: firstTime,
};

const lifecycle: AnimalLifecycle = {
  version: 1,
  culling: { date: '2026-10-30', reason: '繁殖終了', route: 'fattening', note: '肥育を続ける', recordedAt: firstTime,
    future: { amount: '001.20', optional: null } },
  death: { date: '2026-11-02', reason: '死亡を確認', note: '履歴を保持', recordedAt: latestEditTime },
  futureLifecycle: ['fixture', null, ''],
};

test('legacy animal APIs and server backups preserve lifecycle metadata during unrelated edits and restore', async () => {
  const farm = 'lifecycle-legacy-backup-fixture';
  await runWithFarm(farm, async () => {
    for (const name of ['cattle', 'calves', 'breedings', 'vaccines', 'blvTests', 'schedules', 'treatments',
      'sales', 'expenses', 'feedings', 'feedInventory', 'feedingGuide', 'feedingAlertActions']) await writeJson(`${name}.json`, []);
    await writeJson('settings.json', {});
    const cowInput = { earTag: '0123', identificationNumber: '0000000123', name: 'Lifecycle cow', birthday: '2024-01-01', lifecycle };
    const calfInput = { calfNumber: '0456', identificationNumber: '0000000456', name: 'Lifecycle calf', birthday: '2026-01-01',
      managementStatus: '死亡・その他' as const, lifecycle };
    const savedCow = await createCattle(cowInput); const savedCalf = await createCalf(calfInput);
    const { lifecycle: _cowLifecycle, ...cowEdit } = cowInput;
    const { lifecycle: _calfLifecycle, ...calfEdit } = calfInput;
    assert.deepEqual((await updateCattle(savedCow.id, { ...cowEdit, note: 'unrelated edit' }))?.lifecycle, lifecycle);
    assert.deepEqual((await updateCalf(savedCalf.id, { ...calfEdit, note: 'unrelated edit' }))?.lifecycle, lifecycle);
    const backup = await exportBackup({ id: farm, name: 'Fixture farm' });
    assert.deepEqual(backup.data.cattle[0].lifecycle, lifecycle);
    assert.deepEqual(backup.data.calves[0].lifecycle, lifecycle);
    await importBackup(backup, farm);
    const restored = await exportBackup({ id: farm, name: 'Fixture farm' });
    assert.deepEqual(restored.data.cattle[0].lifecycle, lifecycle);
    assert.deepEqual(restored.data.calves[0].lifecycle, lifecycle);
  });
});

test('cattle: a late PUT carrying an earlier cloud revision cannot replace the latest edit', async () => {
  await runWithFarm('cattle-late-put-fixture', async () => {
    const original = await syncCattleRecord(cow.id, cow);
    await syncCattleRecord(cow.id, { ...original, name: 'Latest cow edit', updatedAt: latestEditTime });
    const before = await listSyncedCattleRecords();
    const outcome = await syncCattleRecord(cow.id, { ...original, name: 'Late older cow edit', updatedAt: oldEditTime })
      .catch((error: unknown) => error);
    assert.deepEqual(await listSyncedCattleRecords(), before);
    assert.ok(outcome instanceof Error, 'the old revision must be rejected');
  });
});

test('calf: a late PUT carrying an earlier cloud revision cannot replace the latest edit', async () => {
  await runWithFarm('calf-late-put-fixture', async () => {
    const original = await syncCalf(calf.id, calf);
    await syncCalf(calf.id, { ...original, name: 'Latest calf edit', updatedAt: latestEditTime });
    const before = await listSyncedCalves();
    const outcome = await syncCalf(calf.id, { ...original, name: 'Late older calf edit', updatedAt: oldEditTime })
      .catch((error: unknown) => error);
    assert.deepEqual(await listSyncedCalves(), before);
    assert.ok(outcome instanceof Error, 'the old revision must be rejected');
  });
});

test('cattle: a live PUT after confirmed deletion cannot clear the tombstone', async () => {
  await runWithFarm('cattle-deletion-fixture', async () => {
    const original = await syncCattleRecord(cow.id, cow);
    await syncCattleRecord(cow.id, {
      ...original, deletedAt: latestEditTime, updatedAt: latestEditTime,
    });
    const before = await listSyncedCattleRecords();
    const outcome = await syncCattleRecord(cow.id, { ...original, name: 'Late live cow', updatedAt: oldEditTime })
      .catch((error: unknown) => error);
    assert.deepEqual(await listSyncedCattleRecords(), before);
    assert.ok(outcome instanceof Error, 'a deleted sync ID must not be revived');
  });
});

test('calf: a live PUT after confirmed deletion cannot clear the tombstone', async () => {
  await runWithFarm('calf-deletion-fixture', async () => {
    const original = await syncCalf(calf.id, calf);
    await deleteSyncedCalf(calf.id);
    const before = await listSyncedCalves();
    const outcome = await syncCalf(calf.id, { ...original, name: 'Late live calf', updatedAt: oldEditTime })
      .catch((error: unknown) => error);
    assert.deepEqual(await listSyncedCalves(), before);
    assert.ok(outcome instanceof Error, 'a deleted sync ID must not be revived');
  });
});

test('Issue #947: stale smartphone edit cannot overwrite a PC calf update', async () => {
  await runWithFarm('calf-cross-device-stale-edit-947', async () => {
    // Both devices originally downloaded the same cloud revision. Their
    // device-local numeric IDs are different and must never identify cloud rows.
    const cloudId = 'manual-calf:stable-across-devices-947';
    const initial = await syncCalf(cloudId, {
      id: cloudId, calfNumber: 'CALF-947-CROSS', name: 'Original calf',
      birthday: '2026-11-01', feedingMethod: '人工哺育',
      createdAt: firstTime, updatedAt: firstTime,
    }, { ifNoneMatch: '*' });
    // Device-local numeric IDs (PC: 18, phone: 1) are deliberately
    // excluded from the cloud payload; both use the same stable ID.
    const pcSnapshot = { ...initial };
    const phoneSnapshot = { ...initial };

    const pcSaved = await syncCalf(cloudId, {
      ...pcSnapshot, id: cloudId, name: 'Updated on PC',
      updatedAt: oldEditTime,
    }, { ifMatch: initial.cloudUpdatedAt });
    const beforeRejectedEdit = await listSyncedCalves();

    await assert.rejects(syncCalf(cloudId, {
      ...phoneSnapshot, id: cloudId, name: 'Original calf',
      feedingMethod: '自然哺育', updatedAt: latestEditTime,
    }, { ifMatch: initial.cloudUpdatedAt }), /PRECONDITION_FAILED/);

    assert.deepEqual(await listSyncedCalves(), beforeRejectedEdit);
    assert.equal((await listSyncedCalves()).length, 1);
    assert.equal((await listSyncedCalves())[0].name, 'Updated on PC');

    // A fresh smartphone read permits an intentional edit based on the new
    // server revision while retaining the PC's updated calf name.
    const refreshed = (await listSyncedCalves())[0];
    const phoneSaved = await syncCalf(cloudId, {
      ...refreshed, feedingMethod: '自然哺育', updatedAt: latestEditTime,
    }, { ifMatch: pcSaved.cloudUpdatedAt });
    assert.equal(phoneSaved.name, 'Updated on PC');
    assert.equal(phoneSaved.feedingMethod, '自然哺育');
    assert.equal((await listSyncedCalves()).length, 1);
  });
});

for (const kind of ['cattle', 'calf'] as const) {
  const fileName = kind === 'cattle' ? 'cattle-record-sync.json' : 'calves-sync.json';
  const sync = (input: object = {}, conditions: CattleRecordSyncConditions = {}) => kind === 'cattle'
    ? syncCattleRecord(cow.id, { ...cow, ...input }, conditions)
    : syncCalf(calf.id, { ...calf, ...input }, conditions);
  const list = kind === 'cattle' ? listSyncedCattleRecords : listSyncedCalves;
  const remove = (conditions: CattleRecordSyncConditions = {}) => kind === 'cattle'
    ? deleteSyncedCattleRecord(cow.id, conditions) : deleteSyncedCalf(calf.id, conditions);
  const bytes = (farm: string) => fs.readFile(path.join(temporaryDataDir, 'farms', farm, fileName), 'utf8');

  test(`${kind}: record sync keeps lifecycle metadata and unknown event fields through updates, reads and lost-ACK replay`, async () => {
    const farm = `${kind}-lifecycle-preservation-fixture`;
    await runWithFarm(farm, async () => {
      const original = await sync({ lifecycle }, { ifNoneMatch: '*' });
      assert.deepEqual(original.lifecycle, lifecycle);
      const edited = await sync({ name: 'Unrelated name edit', updatedAt: latestEditTime }, { ifMatch: original.cloudUpdatedAt });
      assert.deepEqual(edited.lifecycle, lifecycle);
      assert.deepEqual((await list())[0].lifecycle, lifecycle);
      const before = await bytes(farm);
      const replay = await sync({ name: 'Unrelated name edit', updatedAt: latestEditTime }, { ifMatch: original.cloudUpdatedAt });
      assert.deepEqual(replay.lifecycle, lifecycle);
      assert.equal(replay.cloudUpdatedAt, edited.cloudUpdatedAt);
      assert.equal(await bytes(farm), before);
    });
  });

  test(`${kind}: quoted matching conditions succeed, mismatches preserve bytes, and DELETE is idempotent`, async () => {
    const farm = `${kind}-conditions-fixture`;
    await runWithFarm(farm, async () => {
      const original = await sync({}, { ifNoneMatch: '*' });
      const latest = await sync({ ...original, name: 'Conditional edit', updatedAt: latestEditTime }, {
        ifMatch: `"${original.cloudUpdatedAt}"`,
      });
      const before = await bytes(farm);
      await assert.rejects(sync({ ...original, name: 'Rejected edit', updatedAt: oldEditTime }, {
        ifMatch: original.cloudUpdatedAt,
      }), /PRECONDITION_FAILED/);
      await assert.rejects(remove({ ifMatch: original.cloudUpdatedAt }), /PRECONDITION_FAILED/);
      assert.equal(await bytes(farm), before);

      const deleted = await remove({ ifMatch: `"${latest.cloudUpdatedAt}"` });
      assert.ok(deleted.deletedAt);
      const deletedBytes = await bytes(farm);
      const repeated = await remove({ ifMatch: latest.cloudUpdatedAt });
      assert.equal(repeated.deletedAt, deleted.deletedAt);
      assert.equal(repeated.cloudUpdatedAt, deleted.cloudUpdatedAt);
      assert.equal(await bytes(farm), deletedBytes);
    });
  });

  test(`${kind}: If-None-Match refuses even an identical existing record without writing`, async () => {
    const farm = `${kind}-create-only-fixture`;
    await runWithFarm(farm, async () => {
      // Explicit HTTP conditions take precedence over a copied body clock.
      const original = await sync({ cloudUpdatedAt: firstTime }, { ifNoneMatch: '*' });
      assert.notEqual(original.cloudUpdatedAt, firstTime);
      const before = await bytes(farm);
      await assert.rejects(sync(original, { ifNoneMatch: '*' }), /PRECONDITION_FAILED/);
      assert.equal(await bytes(farm), before);
    });
  });

  test(`${kind}: a lost PUT acknowledgement is replayed without a new revision or local-only metadata`, async () => {
    const farm = `${kind}-lost-ack-fixture`;
    await runWithFarm(farm, async () => {
      const original = await sync();
      const request = {
        ...original, name: 'Committed once', updatedAt: latestEditTime,
        cloudSyncPending: true, syncWarning: 'local message', animalSyncOrigin: { owner: 'local-owner' },
        animalSyncBase: original, animalSyncAttempt: { id: 'local-attempt' },
      };
      const saved = await sync(request, { ifMatch: original.cloudUpdatedAt });
      const before = await bytes(farm);
      const repeated = await sync(request, { ifMatch: original.cloudUpdatedAt });
      assert.equal(repeated.cloudUpdatedAt, saved.cloudUpdatedAt);
      assert.equal(await bytes(farm), before);
      const [received] = await list();
      for (const record of [saved, repeated, received]) {
        for (const key of ['cloudSyncPending', 'syncWarning', 'animalSyncOrigin', 'animalSyncBase', 'animalSyncAttempt']) {
          assert.equal(key in record, false, `${key} must stay on the originating browser`);
        }
      }
      assert.equal(before.includes('local-owner'), false);
    });
  });

  test(`${kind}: separate writes in the same millisecond receive different revisions`, async (context) => {
    context.mock.method(Date, 'now', () => Date.parse('2026-11-01T06:00:00.000Z'));
    await runWithFarm(`${kind}-same-tick-fixture`, async () => {
      const original = await sync();
      const latest = await sync({ ...original, name: 'Same clock edit', updatedAt: latestEditTime }, {
        ifMatch: original.cloudUpdatedAt,
      });
      assert.equal(Date.parse(latest.cloudUpdatedAt!) - Date.parse(original.cloudUpdatedAt!), 1);
      await assert.rejects(sync({ ...original, name: 'Competing edit', updatedAt: latestEditTime }, {
        ifMatch: original.cloudUpdatedAt,
      }), /PRECONDITION_FAILED/);
    });
  });

  test(`${kind}: only one concurrent different edit can consume a revision`, async () => {
    await runWithFarm(`${kind}-concurrent-fixture`, async () => {
      const original = await sync();
      const outcomes = await Promise.allSettled([
        sync({ ...original, name: 'First edit', updatedAt: latestEditTime }, { ifMatch: original.cloudUpdatedAt }),
        sync({ ...original, name: 'Second edit', updatedAt: latestEditTime }, { ifMatch: original.cloudUpdatedAt }),
      ]);
      assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
      assert.equal(outcomes.filter(result => result.status === 'rejected').length, 1);
      assert.equal((await list()).length, 1);
    });
  });

  test(`${kind}: deleting an unknown ID prevents a delayed unconditional creation, without changing another farm`, async () => {
    const sourceFarm = `${kind}-delete-unknown-fixture`;
    const otherFarm = `${kind}-untouched-fixture`;
    await runWithFarm(otherFarm, () => sync({ name: 'Other farm record' }));
    const otherBefore = await bytes(otherFarm);
    await runWithFarm(sourceFarm, async () => {
      await assert.rejects(remove({ ifMatch: 'missing-revision' }), /PRECONDITION_FAILED/);
      assert.deepEqual(await list(), []);
      const deleted = await remove();
      const before = await bytes(sourceFarm);
      await assert.rejects(sync({ updatedAt: latestEditTime, cloudUpdatedAt: deleted.cloudUpdatedAt }), /RECORD_DELETED/);
      assert.equal(await bytes(sourceFarm), before);
    });
    assert.equal(await bytes(otherFarm), otherBefore);
  });
}
