import type { Breeding } from '../types/breeding';

type LinkedBreeding = Breeding & { calvingId?: string | number; status?: string };

// A cow can have multiple pregnancy cycles. Never infer calving from the
// cow's name, ear tag, or approximate date alone.
export function isActivePregnancyCheck(row: LinkedBreeding, linkedCalvingBreedingIds: ReadonlySet<string> = new Set()): boolean {
  return row.breedingStatus !== '分娩済み'
    && row.status !== '分娩済み'
    && !row.calvingId
    && !linkedCalvingBreedingIds.has(String(row.id));
}
