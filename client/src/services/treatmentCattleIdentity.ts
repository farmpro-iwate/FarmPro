import { makeTreatmentAnimalLink, type TreatmentAnimalLink } from './treatmentAnimalLink';
/** Verify cattle selected from a card or picker immediately before writing a treatment.
 * Persist portable animal attributes, never a device-local cattle row ID. */
export type TreatmentCattleIdentity = Readonly<{
  targetType: '成牛';
  targetBirthday: string;
  targetIdentificationNumber?: string;
}> & TreatmentAnimalLink;

type CattleIdentityRow = Readonly<{
  id: string | number; earTag?: string; name?: string; animalUid?: string; syncId?: string;
  birthday?: string; identificationNumber?: string; deletedAt?: unknown;
}>;
type CalfIdentityRow = Readonly<{
  calfNumber?: string; temporaryCalfNumber?: string; earTag?: string; deletedAt?: unknown;
  managementStatus?: string; promotedCattleId?: string | number;
  birthday?: string; identificationNumber?: string;
}>;

const trimmed = (value: unknown) => String(value ?? '').trim();

export function shouldVerifyTreatmentCattleAtSave(
  linkedCattleId: string,
  selectedCattleId: string | null,
  targetKind: 'cattle' | 'calf' | '',
): boolean {
  // An explicit calf picker selection supersedes a stale cattle-card link.
  // Editing a cattle-card target by hand still requires a strict recheck.
  return targetKind !== 'calf' &&
    Boolean(linkedCattleId || selectedCattleId || targetKind === 'cattle');
}

export function verifyTreatmentCattleAtSave(
  selectedId: string | undefined,
  number: string,
  name: string,
  cattle: readonly CattleIdentityRow[],
  calves: readonly CalfIdentityRow[],
): TreatmentCattleIdentity {
  const tag = trimmed(number);
  const title = trimmed(name);
  const id = trimmed(selectedId);
  const active = cattle.filter(row => !row.deletedAt);
  const matches = active.filter(row => (!id || trimmed(row.id) === id) &&
    trimmed(row.earTag) === tag && trimmed(row.name) === title);
  if (!tag || !title || matches.length !== 1 || !trimmed(matches[0].birthday)) {
    throw new Error('登録元の牛台帳と対象牛が一致しません。個体カルテから開き直してください。');
  }
  const cattleRecord = matches[0];
  // A promoted calf remains in the calf ledger as historical data. Only the
  // exact recorded promotion to this cattle ID is not a second live animal.
  const collidingOtherCalf = calves.some(row => {
    if (row.deletedAt ||
        ![row.calfNumber, row.temporaryCalfNumber, row.earTag].some(value => trimmed(value) === tag)) return false;
    const isConfirmedPromotion = row.managementStatus === '牛台帳へ移行済み' &&
      trimmed(row.promotedCattleId) === trimmed(cattleRecord.id) &&
      trimmed(row.birthday).slice(0, 10) === trimmed(cattleRecord.birthday).slice(0, 10) &&
      (!trimmed(row.identificationNumber) || !trimmed(cattleRecord.identificationNumber) ||
        trimmed(row.identificationNumber) === trimmed(cattleRecord.identificationNumber));
    return !isConfirmedPromotion;
  });
  if (active.filter(row => trimmed(row.earTag) === tag).length !== 1 || collidingOtherCalf) {
    throw new Error('同じ耳標番号の個体が複数あります。誤記録を防ぐため保存を中止しました。');
  }
  return {
    ...makeTreatmentAnimalLink(cattleRecord,'cattle'),
    targetType: '成牛',
    targetBirthday: trimmed(matches[0].birthday).slice(0, 10),
    ...(trimmed(matches[0].identificationNumber)
      ? { targetIdentificationNumber: trimmed(matches[0].identificationNumber) } : {}),
  };
}
