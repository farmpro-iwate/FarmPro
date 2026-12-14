import assert from 'node:assert/strict';
import test from 'node:test';
import type { BreedingInput } from '../types/breeding';
import { prepareHeatOnlyBreeding } from './heatRegistrationSchedule';

const sample = {
  heatDate: '2026-12-14',
  breedingMethod: '未選択',
  breedingStatus: '発情予定',
  inseminationDate: '',
  nextHeatExpectedDate: '',
  pregnancyCheckExpectedDate: '',
  expectedCalvingDate: '',
  estrusSigns: ['粘液'],
  note: '現場で確認',
} as BreedingInput;

test('heat observation schedules next heat from actual date with farm cycle', () => {
  const record = prepareHeatOnlyBreeding(sample, '0476', 'なおこ', 21);
  assert.equal(record.nextHeatExpectedDate, '2027-01-04');
  assert.equal(record.breedingStatus, '発情確認');
  assert.equal(record.breedingMethod, '未選択');
  assert.equal(record.cowEarTag, '0476');
  assert.equal(record.cowName, 'なおこ');
  assert.deepEqual(record.estrusSigns, ['粘液']);
  assert.equal(record.note, '現場で確認');
});

test('configured 18-day farm cycle overrides default', () => {
  assert.equal(prepareHeatOnlyBreeding(sample, '0476', 'なおこ', 18).nextHeatExpectedDate, '2027-01-01');
});

test('heat-only records never make up service, pregnancy or calving dates', () => {
  const record = prepareHeatOnlyBreeding({
    ...sample,
    inseminationDate: '2026-12-15',
    pregnancyCheckExpectedDate: '2027-01-25',
    expectedCalvingDate: '2027-09-25',
  }, '0476', 'なおこ', 21);
  assert.equal(record.inseminationDate, '');
  assert.equal(record.pregnancyCheckExpectedDate, '');
  assert.equal(record.expectedCalvingDate, '');
});

test('missing heat date stays unscheduled and invalid cycle falls back to 21 days', () => {
  assert.equal(prepareHeatOnlyBreeding({...sample, heatDate: ''}, '0476', 'なおこ', 21).nextHeatExpectedDate, '');
  assert.equal(prepareHeatOnlyBreeding(sample, '0476', 'なおこ', 0).nextHeatExpectedDate, '2027-01-04');
});
