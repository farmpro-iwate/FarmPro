import type { BreedingInput } from '../types/breeding';
import { calculateNextHeatExpectedDate } from './breeding';

/** Heat observation is not an insemination or pregnancy record. */
export function prepareHeatOnlyBreeding(
  form: BreedingInput,
  cowEarTag: string,
  cowName: string,
  cycleDays: number,
): BreedingInput {
  const days = Number.isInteger(cycleDays) && cycleDays > 0 ? cycleDays : 21;
  return {
    ...form,
    cowEarTag,
    cowName,
    breedingMethod: '未選択',
    breedingStatus: '発情確認',
    nextHeatExpectedDate: calculateNextHeatExpectedDate(form.heatDate, days),
    // These later events cannot be inferred from observing heat alone.
    inseminationDate: '',
    pregnancyCheckExpectedDate: '',
    expectedCalvingDate: '',
  };
}
