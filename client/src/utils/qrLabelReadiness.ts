import type { Cattle } from '../types/cattle';
import type { Calf } from '../types/calf';
import { resolveQrPenAnimalsForDevice, type QrServerAnimal } from './qrPenIdentity';

/**
 * A printed individual label is only useful if the device can resolve its
 * server-side subject to exactly one local cattle/calf record. Never assume
 * that matching server and IndexedDB numeric IDs means the same animal.
 *
 * This preflight does not grant QR access or synchronize missing data.
 */
export function canIssueQrForThisDevice(
  animal: QrServerAnimal,
  cattle: readonly Cattle[],
  calves: readonly Calf[],
): boolean {
  if (!Number.isSafeInteger(animal.id) || animal.id <= 0) return false;
  const match = resolveQrPenAnimalsForDevice([animal], cattle, calves);
  return match.unavailableCount === 0 && match.animals.length === 1;
}
