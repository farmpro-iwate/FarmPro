import { expect, test } from 'vitest';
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
  expect(record.nextHeatExpectedDate).toBe('2027-01-04');
  expect(record.breedingStatus).toBe('発情確認');
  expect(record.breedingMethod).toBe('未選択');
  expect(record.cowEarTag).toBe('0476');
  expect(record.cowName).toBe('なおこ');
  expect(record.estrusSigns).toEqual(['粘液']);
  expect(record.note).toBe('現場で確認');
});

test('configured 18-day farm cycle overrides default', () => {
  expect(prepareHeatOnlyBreeding(sample, '0476', 'なおこ', 18).nextHeatExpectedDate).toBe('2027-01-01');
});

test('heat-only records never make up service, pregnancy or calving dates', () => {
  const record = prepareHeatOnlyBreeding({
    ...sample,
    inseminationDate: '2026-12-15',
    pregnancyCheckExpectedDate: '2027-01-25',
    expectedCalvingDate: '2027-09-25',
  }, '0476', 'なおこ', 21);
  expect(record.inseminationDate).toBe('');
  expect(record.pregnancyCheckExpectedDate).toBe('');
  expect(record.expectedCalvingDate).toBe('');
});

test('missing heat date stays unscheduled and invalid cycle falls back to 21 days', () => {
  expect(prepareHeatOnlyBreeding({...sample, heatDate: ''}, '0476', 'なおこ', 21).nextHeatExpectedDate).toBe('');
  expect(prepareHeatOnlyBreeding(sample, '0476', 'なおこ', 0).nextHeatExpectedDate).toBe('2027-01-04');
});
