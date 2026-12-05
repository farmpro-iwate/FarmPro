import type { Breeding } from '../types/breeding';

type CalvingLinkedBreeding = Breeding & { calvingId?: string | number; status?: string };

/**
 * Hide completed cycles from the working list, not from the individual history.
 * Only a live calving may confirm a forward link. Stale/deleted calving IDs
 * must not hide a pregnancy record. Never infer from names or approximate dates.
 */
export function isActivePregnancyCycle(
  row: CalvingLinkedBreeding,
  calvedBreedingIds: ReadonlySet<string>,
  activeCalvingIds: ReadonlySet<string>,
): boolean {
  const forwardId = row.calvingId == null ? '' : String(row.calvingId).trim();
  return row.breedingStatus !== '分娩済み'
    && row.status !== '分娩済み'
    && !(forwardId && activeCalvingIds.has(forwardId))
    && !calvedBreedingIds.has(String(row.id));
}
