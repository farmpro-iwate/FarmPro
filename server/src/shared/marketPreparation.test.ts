import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectMarketPreparation } from './alertRules';

const today = '2026-12-24';
const calf = { id: 'calf-1', calfNumber: '8765', name: '架空牛', birthday: '2026-04-23' };
const ledger = { calves: [calf], cattle: [] };
const sale = Object.freeze({ id: 'plan-1', status: '出荷予定', targetType: '子牛',
  targetNumber: '8765', targetName: '架空牛', birthday: '2026-04-23', shippingPlanDate: '2027-01-20' });
const actual = Object.freeze({ id: 't-1', targetNumber: '8765', targetName: '架空牛',
  recordType: '削蹄', treatmentDate: '2026-12-23', progress: '回復' });
const project = (treatments: any[] = [], plan: any = sale, animals: any = ledger, date = today) =>
  projectMarketPreparation(plan, animals, { treatments }, date);

test('already performed market hoof check disappears, without deleting plan or treatment; correction restores it', () => {
  const before = JSON.stringify([sale, actual]);
  assert.equal(project()?.title, '削蹄確認');
  assert.equal(project([actual]), null);
  assert.equal(project([{ ...actual, recordType: '去勢' }])?.title, '削蹄確認');
  assert.equal(project([{ ...actual, deletedAt: today }])?.title, '削蹄確認');
  assert.equal(JSON.stringify([sale, actual]), before);
});

test('current market preparation window uses actual dates, never future or old cycle, including 30-day boundary', () => {
  assert.equal(project([{ ...actual, treatmentDate: '2026-12-21' }]), null);
  for (const treatmentDate of ['2026-12-20', '2026-12-25', '2026-02-30', '2026-12-23invalid', '2025-12-23']) {
    assert.equal(project([{ ...actual, treatmentDate }])?.title, '削蹄確認');
  }
  assert.equal(project([actual], { ...sale, shippingPlanDate: '2027-02-20' }), null);
  assert.equal(project([actual], { ...sale, shippingPlanDate: '2027-02-20' }, ledger, '2027-01-24')?.title, '削蹄確認');
});

test('correct animal only, no name-only, deleted animal, cross-kind, ambiguous or unavailable evidence', () => {
  for (const evidence of [{ ...actual, targetNumber: '9999' }, { ...actual, targetNumber: '' },
    { ...actual, targetAnimalKind: 'cattle' }, { ...actual, targetBirthday: '2025-04-23' }]) {
    assert.equal(project([evidence])?.title, '削蹄確認');
  }
  for (const animals of [{ ...ledger, calves: [] }, { ...ledger, calves: [calf, { ...calf, id: 'other' }] },
    { ...ledger, unavailable: ['calf'] }, { ...ledger, calves: [{ ...calf, deletedAt: today }] }]) {
    assert.equal(project([actual], sale, animals)?.title, '削蹄確認');
  }
  assert.equal(project([actual], { ...sale, targetNumber: '' })?.title, '削蹄確認');
});

test('pending or abnormal latest hoof issue stays visible; other stages remain unchanged', () => {
  for (const evidence of [{ ...actual, progress: '治療中' }, { ...actual, progress: '要再診' },
    { ...actual, hoofAbnormality: '異常あり' }, { ...actual, nextScheduledDate: '2026-12-25' }]) {
    assert.equal(project([actual, { ...evidence, id: 't-2', treatmentDate: today }])?.title, '削蹄確認');
  }
  assert.equal(project([actual], sale, ledger, '2027-01-01')?.title, 'ワクチン・治療歴確認');
  assert.equal(project([actual], sale, ledger, '2027-01-09')?.title, '体重確認');
  assert.equal(project([actual], sale, ledger, '2027-01-20')?.title, '市場出荷');
  assert.equal(project([actual], sale, ledger, '2027-01-28'), null);
  assert.equal(project([actual], { ...sale, status: '販売済み' }), null);
});
