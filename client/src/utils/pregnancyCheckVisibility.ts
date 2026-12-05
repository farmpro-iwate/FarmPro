import type { Breeding } from '../types/breeding';

type CalvingLinkedBreeding = Breeding & { calvingId?: string | number; status?: string };

/**
 * Hide a completed calving cycle from the working pregnancy-check list only.
 * Never guess a calving association from the cow name or approximate dates.
 * Breeding and diagnosis records remain untouched for the individual story.
 */
export function isActivePregnancyCycle(
  row: CalvingLinkedBreeding,
  calvedBreedingIds: ReadonlySet<string>,
): boolean {
  return row.breedingStatus !== '分娩済み'
    && row.status !== '分娩済み'
    && !row.calvingId
    && !calvedBreedingIds.has(String(row.id));
}
