import { hasSaleAnimalLink, resolveSaleAnimal } from './saleAnimalLink';
import { hasCalvingMotherLink, resolveCalvingMother } from './calvingAnimalLink';
import { sameAnimalUid, validAnimalUid } from './animalUidIdentity';

type Row = Readonly<Record<string, any>>;
type Kind = 'cattle' | 'calf';
const text = (value: unknown) => String(value ?? '').trim();
const day = (value: unknown) => text(value).slice(0, 10);
const numbers = (row: Row, kind: Kind) =>
  [row.earTag, row.identificationNumber, ...(kind === 'calf' ? [row.calfNumber] : [])].map(text).filter(Boolean);
const placeholder = (name: string) => name === '耳標未装着' || name === '子牛（耳標未装着）';

/** A read-only legacy projection. The sender's primary key is never evidence.
 * Require a unique recorded number, and reject conflicting names/birth dates.
 * Keep duplicate and deleted candidates in the uniqueness check. */
export function resolveLegacyHistoryAnimal(
  rows: readonly Row[], kind: Kind, recordedNumber: unknown,
  recordedName?: unknown, recordedBirth?: unknown, eventDate?: unknown,
): Row | undefined {
  const number = text(recordedNumber);
  if (!number) return undefined;
  const candidates = rows.filter(row => numbers(row, kind).includes(number));
  const animal = candidates.length === 1 ? candidates[0] : undefined;
  if (!animal || animal.deletedAt) return undefined;
  const name = text(recordedName), actualName = text(animal.name);
  const birth = day(recordedBirth), actualBirth = day(animal.birthday || animal.birthDate);
  if (birth && (!actualBirth || birth !== actualBirth)) return undefined;
  if (day(eventDate) && actualBirth && day(eventDate) < actualBirth) return undefined;
  if (name && name !== actualName && !(kind === 'calf' && placeholder(name) && !!birth && birth === actualBirth)) return undefined;
  return animal;
}

export function resolveHistorySaleCalf(sale: Row, calves: readonly Row[]): Row | undefined {
  if (sale.deletedAt || sale.targetType !== '子牛') return undefined;
  if (hasSaleAnimalLink(sale)) return resolveSaleAnimal(sale, calves, 'calf');
  let calf = resolveLegacyHistoryAnimal(calves, 'calf', sale.targetNumber, sale.targetName,
    sale.birthday, sale.saleDate || sale.shippingDate || sale.shippingPlanDate);
  // An untagged calf may still have a persisted, nonnumeric calving link.
  // A birth date must also agree; a reused numeric ID is never sufficient.
  if (!text(sale.targetNumber) && text(sale.calvingId) && !/^\d+$/.test(text(sale.calvingId)) && day(sale.birthday)) {
    const candidates = calves.filter(row => text(row.calvingId) === text(sale.calvingId));
    const found = candidates.length === 1 ? candidates[0] : undefined;
    if (found && !found.deletedAt && day(found.birthday || found.birthDate) === day(sale.birthday) &&
      (!text(sale.targetName) || placeholder(text(sale.targetName)) || text(sale.targetName) === text(found.name))) calf = found;
  }
  if (!calf || (text(sale.calvingId) && text(sale.calvingId) !== text(calf.calvingId))) return undefined;
  // A bare number with neither historical name nor birth date is not enough
  // to join a legacy sale to a child chart.
  return text(sale.targetName) || day(sale.birthday) ? calf : undefined;
}

export function resolveHistoryCalvingCow(row: Row, cows: readonly Row[]): Row | undefined {
  if (row.deletedAt) return undefined;
  if (hasCalvingMotherLink(row)) return resolveCalvingMother(row, cows);
  // cowId in a calving record is the mother's recorded ear tag.
  // Never interpret it, or cattleId, as an IndexedDB key.
  return resolveLegacyHistoryAnimal(cows, 'cattle', row.cowId, row.cowName, undefined,
    row.actualCalvingDate || row.expectedCalvingDate);
}

function resolveRecipient(calf: Row, cows: readonly Row[]): Row | undefined {
  if (calf.recipientAnimalUid !== undefined || calf.recipientAnimalSyncId !== undefined) {
    if (!validAnimalUid(calf.recipientAnimalUid) || !text(calf.recipientAnimalSyncId)) return undefined;
    const candidates = cows.filter(cow => sameAnimalUid(cow.animalUid, calf.recipientAnimalUid) ||
      text(cow.syncId) === text(calf.recipientAnimalSyncId));
    const cow = candidates.length === 1 ? candidates[0] : undefined;
    return cow && !cow.deletedAt && sameAnimalUid(cow.animalUid, calf.recipientAnimalUid) &&
      text(cow.syncId) === text(calf.recipientAnimalSyncId) ? cow : undefined;
  }
  // In ET the recipient and genetic mother may differ. Do not substitute
  // the genetic mother when the recipient relationship cannot be resolved.
  return resolveLegacyHistoryAnimal(cows, 'cattle', calf.recipientCowId || calf.motherCowId,
    calf.recipientCowName || calf.motherCowName || calf.motherName, undefined, calf.birthday || calf.birthDate);
}

export function resolveHistorySaleCow(sale: Row, calves: readonly Row[], cows: readonly Row[]): Row | undefined {
  if (sale.deletedAt) return undefined;
  if (sale.targetType === '成牛') {
    return hasSaleAnimalLink(sale) ? resolveSaleAnimal(sale, cows, 'cattle') :
      resolveLegacyHistoryAnimal(cows, 'cattle', sale.targetNumber, sale.targetName, sale.birthday,
        sale.saleDate || sale.shippingDate || sale.shippingPlanDate);
  }
  if (sale.targetType !== '子牛') return undefined;
  const calf = resolveHistorySaleCalf(sale, calves);
  if (calf) {
    if (hasSaleAnimalLink(sale) && (calf.recipientAnimalUid === undefined || calf.recipientAnimalSyncId === undefined)) return undefined;
    const cow = resolveRecipient(calf, cows);
    // A linked calf's recipient is authoritative. If the legacy sale records
    // a conflicting mother name/tag, hold instead of guessing a different cow.
    if (!cow || (!hasSaleAnimalLink(sale) && text(sale.motherName) && text(sale.motherName) !== text(cow.name))) return undefined;
    return cow;
  }
  if (hasSaleAnimalLink(sale)) return undefined;
  // Standalone historical sales can retain their explicitly recorded mother
  // number and name. A duplicated or ambiguous calf must not be bypassed.
  if (text(sale.targetNumber) && calves.some(row => numbers(row, 'calf').includes(text(sale.targetNumber)))) return undefined;
  return text(sale.motherName) ? resolveLegacyHistoryAnimal(cows, 'cattle', sale.motherCowId,
    sale.motherName, undefined, sale.birthday || sale.saleDate) : undefined;
}

/** Compare a received legacy sale against the verified existing selection.
 * Historical labels and amounts are untouched. Never import sender keys. */
export function localizeReceivedLegacySale<T extends Row>(
  row: T, original: Row | undefined, calves: readonly Row[], cows: readonly Row[],
): T {
  if (hasSaleAnimalLink(row)) return row;
  if (row.targetType !== '子牛' && row.targetType !== '成牛') return row;
  const calf = resolveHistorySaleCalf(row, calves);
  const cow = resolveHistorySaleCow(row, calves, cows);
  const sameLabels = original && ['targetType','targetNumber','targetName','birthday','calvingId','motherName']
    .every(key => text(original[key]) === text(row[key]));
  const keepCalf = sameLabels && calf && text(original?.calfId) === text(calf.id);
  const keepCow = sameLabels && cow && text(original?.cattleId) === text(cow.id);
  return {...row, calfId: keepCalf ? text(calf.id) : '', cattleId: keepCow ? text(cow.id) : ''};
}

/** The calf chart/settlement must not pick the first of several plausible sales. */
export function selectUniqueHistorySale<T extends Row>(
  selected: Row, calves: readonly Row[], sales: readonly T[] | null,
): { sale: T | undefined; held: boolean } {
  if (sales === null) return { sale: undefined, held: true };
  const verified: T[] = [];
  let held = false;
  for (const sale of sales) {
    if (sale.deletedAt || sale.status !== '販売済み' || sale.targetType !== '子牛') continue;
    const target = resolveHistorySaleCalf(sale, calves);
    if (target) {
      if (text(target.id) === text(selected.id)) verified.push(sale);
      continue;
    }
    const number = text(sale.targetNumber), calvingId = text(sale.calvingId);
    const possible = hasSaleAnimalLink(sale)
      ? sameAnimalUid(sale.targetAnimalUid, selected.animalUid) ||
        Boolean(text(sale.targetAnimalSyncId) && (text(sale.targetAnimalSyncId) === text(selected.syncRecordId) ||
          text(sale.targetAnimalSyncId) === 'calving:' + text(selected.calvingId)))
      : number ? numbers(selected, 'calf').includes(number)
      : calvingId ? calvingId === text(selected.calvingId)
      : Boolean(text(sale.calfId) && text(sale.calfId) === text(selected.id));
    if (possible) held = true;
  }
  if (held || verified.length > 1 || (!verified.length && selected.managementStatus === '販売済み'))
    return { sale: undefined, held: true };
  return { sale: verified[0], held: false };
}
