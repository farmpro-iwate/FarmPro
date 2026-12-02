import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runWithFarm } from './farmContext';
import { listSyncedCalves } from './calfSyncStore';
import { listSyncedCattleRecords } from './cattleRecordSyncStore';
import { writeJson } from './jsonStore';

/**
 * Issue #947: two fictional farm snapshots with colliding record IDs.
 * Exercises the farm-scoped store functions invoked by the authenticated
 * record-sync GET handlers. This is NOT yet a bearer-token HTTP auth test.
 * All data lives under an automatically deleted temporary test directory.
 */
const oldDir = process.env.FARMPRO_DATA_DIR;
let directory = '';
const farmA = 'audit-farm-a';
const farmB = 'audit-farm-b';
const calfId = 'manual-calf:shared-local-id';
const cattleId = 'idn:shared-local-id';

const files = (farm: string) => ({
  calves: path.join(directory, 'farms', farm, 'calves-sync.json'),
  cattle: path.join(directory, 'farms', farm, 'cattle-record-sync.json'),
});
const readBytes = async (farm: string) => Promise.all([
  fs.readFile(files(farm).calves, 'utf8'),
  fs.readFile(files(farm).cattle, 'utf8'),
]);

before(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-947-farm-isolation-'));
  process.env.FARMPRO_DATA_DIR = directory;
  for (const [farm, tag] of [[farmA, '6967'], [farmB, '1111']] as const) {
    await runWithFarm(farm, async () => {
      await writeJson('calves-sync.json', [{
        id: calfId, calfNumber: tag, birthday: '2026-10-01',
        note: `FICTIONAL-${tag}`, cloudUpdatedAt: '2026-12-01T00:00:00.000Z',
      }]);
      await writeJson('cattle-record-sync.json', [{
        id: cattleId, earTag: tag, name: `FICTIONAL-${tag}`,
        birthday: '2024-01-01', cloudUpdatedAt: '2026-12-01T00:00:00.000Z',
      }]);
    });
  }
});
after(async () => {
  if (oldDir === undefined) delete process.env.FARMPRO_DATA_DIR;
  else process.env.FARMPRO_DATA_DIR = oldDir;
  if (directory) await fs.rm(directory, { recursive: true, force: true });
});

test('Issue #947: same cloud record IDs in two farm contexts never return the other farm records', async () => {
  const originalA = await readBytes(farmA);
  const originalB = await readBytes(farmB);
  const fetchFarm = async (farm: string) => runWithFarm(farm, async () =>
    ({ calves: await listSyncedCalves(), cattle: await listSyncedCattleRecords() }));
  const [a, b, secondA, secondB] = await Promise.all([
    fetchFarm(farmA), fetchFarm(farmB), fetchFarm(farmA), fetchFarm(farmB),
  ]);
  assert.equal(a.calves.length, 1);
  assert.equal(b.calves.length, 1);
  assert.equal(a.cattle.length, 1);
  assert.equal(b.cattle.length, 1);
  assert.equal(a.calves[0].id, b.calves[0].id);
  assert.equal(a.cattle[0].id, b.cattle[0].id);
  assert.equal(a.calves[0].calfNumber, '6967');
  assert.equal(a.cattle[0].earTag, '6967');
  assert.equal(b.calves[0].calfNumber, '1111');
  assert.equal(b.cattle[0].earTag, '1111');
  assert.deepEqual(secondA, a);
  assert.deepEqual(secondB, b);
  assert.deepEqual(await readBytes(farmA), originalA);
  assert.deepEqual(await readBytes(farmB), originalB);
});
