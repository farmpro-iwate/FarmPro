type Row = Readonly<Record<string, any>>;
type Ledger = Readonly<{ cattle: readonly Row[]; calves: readonly Row[]; unavailable?: readonly string[] }>;
const text = (value: unknown) => String(value ?? '').trim();
const name = (row: Row) => text(row.name);
const calfNumber = (row: Row) => text(row.calfNumber);
const cattleNumber = (row: Row) => text(row.earTag);

/**
 * Resolve a legacy number-only medication to an existing cattle card only if
 * the calf-to-cattle migration has an explicit, unambiguous source link.
 * Never persist or rewrite legacy medication records.
 */
export function resolvePromotedCalfTreatmentCattle(row: Row, ledger: Ledger): Row | null {
  if (row.deletedAt || row.treatmentSyncDeletePending || ledger.unavailable?.length) return null;
  const number = text(row.targetNumber || row.cowEarTag || row.earTag || row.animalEarTag);
  const savedName = text(row.targetName || row.cowName || row.animalName);
  // A shared number or name alone is insufficient.
  const kind = text(row.targetType || row.animalKind);
  if (kind && !['成牛', '繁殖牛', '育成牛', 'cattle'].includes(kind)) return null;
  if (!number || !savedName || /^TEMP-/i.test(number) || /^仮-\d{4}$/.test(number)) return null;
  if (['targetNumber', 'cowEarTag', 'earTag', 'animalEarTag'].some(k => text(row[k]) && text(row[k]) !== number)) return null;
  // A stale/conflicting saved identity must not be silently overridden.
  if (['targetCattleId','cattleId','targetCalfId','calfId','animalId','targetSyncId','animalSyncId',
    'targetSyncRecordId','identificationNumber','targetIdentificationNumber','animalIdentificationNumber',
    'targetBirthday','animalBirthday','birthday','targetCalfNumber'].some(k => text(row[k]))) return null;
  const cattle = ledger.cattle.filter(c => !c.deletedAt && cattleNumber(c) === number && name(c) === savedName);
  const calves = ledger.calves.filter(c => !c.deletedAt && calfNumber(c) === number && name(c) === savedName);
  if (cattle.length !== 1 || calves.length !== 1) return null;
  const cow = cattle[0], calf = calves[0];
  if (!text(cow.sourceCalfId) || text(cow.sourceCalfId) !== text(calf.id)) return null;
  if (!text(calf.promotedCattleId) || text(calf.promotedCattleId) !== text(cow.id)) return null;
  if (!text(cow.birthday) || text(cow.birthday).slice(0, 10) !== text(calf.birthday).slice(0, 10)) return null;
  const identification = text(cow.identificationNumber), calfIdentification = text(calf.identificationNumber);
  if (identification && calfIdentification && identification !== calfIdentification) return null;
  // The exact number must not also belong to another active cattle/calf.
  if (ledger.cattle.some(c => !c.deletedAt && c !== cow && cattleNumber(c) === number) ||
      ledger.calves.some(c => !c.deletedAt && c !== calf && calfNumber(c) === number)) return null;
  return cow;
}
