import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runWithFarm } from './farmContext';
import { collectFarmAlerts } from './automaticPushAlerts';
import { projectDatedBreedingAlerts } from './shared/alertRules';
import { normalizeSettings } from './alertSettingsStore';

const today = '2026-12-21';
const farm = 'alert-parity-fixture';
let root: string;
const previousRoot = process.env.FARMPRO_DATA_DIR;
before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-alert-parity-'));
  process.env.FARMPRO_DATA_DIR = root;
});
after(async () => {
  if (root) await fs.rm(root, { recursive: true, force: true });
  if (previousRoot === undefined) delete process.env.FARMPRO_DATA_DIR;
  else process.env.FARMPRO_DATA_DIR = previousRoot;
});
async function save(id: string, file: string, value: unknown) {
  const target = path.join(root, 'farms', id, file);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, JSON.stringify(value), 'utf8');
}
const collect = (id: string) => runWithFarm(id, () => collectFarmAlerts(today));

test('The same dated breeding projection calculates missing AI/ET dates and confirmed heat only', () => {
  const settings = normalizeSettings({});
  const ai = { id: 'ai', breedingMethod: '種付', inseminationDate: '2026-11-09', pregnancyResult: '未鑑定' };
  const et = { id: 'et', breedingMethod: '受精卵移植', heatDate: '2026-11-09',
    transferDate: '2026-11-16', pregnancyResult: '未鑑定', pregnancyCheckExpectedDate: '2026-12-28' };
  const heat = { id: 'heat', heatDate: '2026-11-30', breedingStatus: '発情確認',
    breedingMethod: '未選択', pregnancyResult: '未鑑定' };
  for (const row of [ai, et, heat]) {
    const before = JSON.stringify(row);
    const result = projectDatedBreedingAlerts(row, today, 21, settings);
    assert.equal(result.length, 1);
    assert.equal(result[0].date, today);
    assert.equal(result[0].kind, row.id === 'heat' ? 'next-heat' : 'pregnancy-check');
    assert.equal(JSON.stringify(row), before);
  }
  assert.deepEqual(projectDatedBreedingAlerts({ ...et, heatDate: '' }, today, 21, settings), []);
  assert.deepEqual(projectDatedBreedingAlerts({ ...ai, breedingStatus: '中止' }, today, 21, settings), []);
  assert.deepEqual(projectDatedBreedingAlerts({ ...ai, pregnancyDiagnosisDate: today }, today, 21, settings), []);
  const pregnant = { id: 'pregnant', pregnancyResult: '受胎', expectedCalvingDate: '2027-02-19' };
  const projected = projectDatedBreedingAlerts(pregnant, today, 21, settings);
  assert.deepEqual(projected.map(row => [row.kind, row.date]), [['calving','2027-02-19'], ['feed-review', today]]);
});

test('Push reads the synced records, excludes tombstones and completed work, respects treatment recovery and sale identity', async () => {
  const planned = { id: 'sold-plan', targetType: '子牛', targetNumber: '1001', birthday: '2026-06-01',
    status: '出荷予定', shippingPlanDate: today };
  const fixtures: Record<string, unknown> = {
    'schedules.json': [{ id: 99, title: '旧記録', dueDate: today, status: '未完了' }],
    'schedules-sync.json': [
      { id: 'schedule-active', title: '本日の予定', dueDate: today, status: '未完了' },
      { id: 'completed', dueDate: today, status: '完了' },
      { id: 'deleted', dueDate: today, status: '未完了', deletedAt: '2026-12-20T00:00:00Z' },
    ],
    'breedings.json': [
      { id: 'ai', breedingMethod: '種付', inseminationDate: '2026-11-09', pregnancyResult: '未鑑定' },
      { id: 'et', breedingMethod: '受精卵移植', heatDate: '2026-11-09', transferDate: '2026-11-16', pregnancyResult: '未鑑定', pregnancyCheckExpectedDate: '2026-12-28' },
      { id: 'heat', heatDate: '2026-11-30', breedingStatus: '発情確認', pregnancyResult: '未鑑定' },
      { id: 'deleted', breedingMethod: '種付', inseminationDate: '2026-11-09', deletedAt: '2026-12-20T00:00:00Z' },
    ],
    'vaccines.json': [{ id: 99, vaccineName: '旧ワクチン', nextDueDate: today }],
    'vaccines-sync.json': [{ id: 'vaccine-active', vaccineName: '接種予定', nextDueDate: today },
      { id: 'deleted', nextDueDate: today, deletedAt: '2026-12-20T00:00:00Z' }],
    'treatments.json': [{ id: 99, progress: '治療中', treatmentDate: today }],
    'treatments-sync.json': [
      { id: 'course-a', recordType: '治療', targetNumber: '1002', treatmentDate: '2026-12-19',
        progress: '治療中', withdrawalEndDate: '2026-12-23' },
      { id: 'recovered', recordType: '経過観察', targetNumber: '1002', treatmentDate: '2026-12-20',
        progress: '回復', treatmentCourseId: 'course-a' },
      { id: 'course-b', recordType: '治療', targetNumber: '1003', treatmentDate: today, progress: '要再診' },
    ],
    'sales-sync.json': [
      planned, { ...planned, id: 'sold', status: '販売済み', saleDate: today, salePrice: '300000' },
      { ...planned, id: 'active', targetNumber: '1004', shippingPlanDate: '2026-12-22' },
      { ...planned, id: 'deleted', targetNumber: '1005', deletedAt: '2026-12-20T00:00:00Z' },
    ],
  };
  for (const [name, value] of Object.entries(fixtures)) await save(farm, name, value);
  const folder = path.join(root, 'farms', farm);
  const before = await Promise.all(Object.keys(fixtures).map(name => fs.readFile(path.join(folder, name), 'utf8')));
  const actual = await collect(farm);
  assert.deepEqual(actual.map(row => row.id).sort(), [
    'schedule-schedule-active', 'breeding-ai-妊娠鑑定', 'breeding-et-妊娠鑑定', 'breeding-heat-次回発情確認',
    'vaccine-vaccine-active', 'withdrawal-course-a', 'treatment-course-b', 'market-active',
  ].sort());
  assert.deepEqual(await Promise.all(Object.keys(fixtures).map(name => fs.readFile(path.join(folder, name), 'utf8'))), before);
  assert.deepEqual((await fs.readdir(folder)).sort(), Object.keys(fixtures).sort());
  // A farm without records must not receive another farm's alerts or create files.
  assert.deepEqual(await collect('isolated-empty'), []);
  await assert.rejects(fs.stat(path.join(root, 'farms', 'isolated-empty')), { code: 'ENOENT' });
});

test('An empty or tombstone-only canonical store must not resurrect a legacy reminder; malformed data fails closed', async () => {
  const id = 'alert-legacy-fixture';
  await save(id, 'schedules.json', [{ id: 1, dueDate: today, status: '未完了' }]);
  assert.deepEqual((await collect(id)).map(row => row.id), ['schedule-1']);
  await save(id, 'schedules-sync.json', []);
  assert.deepEqual(await collect(id), []);
  await save(id, 'schedules-sync.json', [{ id: 'deleted', dueDate: today, deletedAt: today }]);
  assert.deepEqual(await collect(id), []);
  await save(id, 'schedules-sync.json', { malformed: true });
  await assert.rejects(collect(id), /ALERT_RECORD_STORE_INVALID/);
});

test('Push excludes completed castration while preserving a different animal, and restores after deletion', async () => {
  const farmId = 'schedule-completion-push';
  const plan = { status: '未完了', title: '去勢', dueDate: today };
  await save(farmId,'schedules-sync.json', [
    { ...plan, id: 'schedule:1', targetNumber: '8765' },
    { ...plan, id: 'schedule:2', targetNumber: '9999' },
    { ...plan, id: 'schedule:3', targetNumber: '9999', status: '中止' },
  ]);
  await save(farmId,'calves-sync.json', [
    { id: 'manual-calf:89', calfNumber: '8765', name: '現在の名号', birthday: '2026-07-21' },
    { id: 'manual-calf:90', calfNumber: '9999', name: '別の牛', birthday: '2026-07-21' },
  ]);
  const actual = { id: 'treatment:9', recordType: '去勢', targetNumber: '8765', treatmentDate: today, progress: '回復' };
  await save(farmId,'treatments-sync.json',[actual]);
  assert.deepEqual((await collect(farmId)).map(row => row.id), ['schedule-schedule:2']);
  await save(farmId,'treatments-sync.json',[{ ...actual, deletedAt: today }]);
  assert.deepEqual((await collect(farmId)).map(row => row.id), ['schedule-schedule:1','schedule-schedule:2']);
});

test('market push skips recovered hoof checkpoint, retains different animal, restores after deletion', async () => {
  const farmId = 'market-hoof-push';
  const plan = { targetType: '子牛', status: '出荷予定', shippingPlanDate: '2027-01-20', birthday: '2026-04-23' };
  await save(farmId, 'calves-sync.json', [
    { id: 'manual-calf:1', calfNumber: '8765', name: '架空牛', birthday: plan.birthday },
    { id: 'manual-calf:2', calfNumber: '9999', name: '別の牛', birthday: plan.birthday },
  ]);
  await save(farmId, 'sales-sync.json', [
    { ...plan, id: 'hoof-done', targetNumber: '8765' },
    { ...plan, id: 'hoof-pending', targetNumber: '9999' },
  ]);
  const actual = { id: 'hoof-actual', targetNumber: '8765', recordType: '削蹄', progress: '回復', treatmentDate: '2026-12-23' };
  const read = () => runWithFarm(farmId, () => collectFarmAlerts('2026-12-24'));
  await save(farmId, 'treatments-sync.json', [actual]);
  assert.deepEqual((await read()).map(row => row.id), ['market-hoof-pending']);
  await save(farmId, 'treatments-sync.json', [{ ...actual, deletedAt: '2026-12-24' }]);
  assert.deepEqual((await read()).map(row => row.id).sort(), ['market-hoof-done','market-hoof-pending']);
});
