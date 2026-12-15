/** Verify cattle selected from a card or picker immediately before writing a treatment.
 * Persist portable animal attributes, never a device-local cattle row ID. */
export type TreatmentCattleIdentity = Readonly<{
  targetType: '成牛';
  targetBirthday: string;
  targetIdentificationNumber?: string;
}>;

type CattleIdentityRow = Readonly<{
  id: string | number; earTag?: string; name?: string;
  birthday?: string; identificationNumber?: string; deletedAt?: unknown;
}>;
type CalfIdentityRow = Readonly<{
  calfNumber?: string; temporaryCalfNumber?: string; earTag?: string; deletedAt?: unknown;
}>;

const trimmed = (value: unknown) => String(value ?? '').trim();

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
  if (active.filter(row => trimmed(row.earTag) === tag).length !== 1 ||
      calves.some(row => !row.deletedAt &&
        [row.calfNumber, row.temporaryCalfNumber, row.earTag].some(value => trimmed(value) === tag))) {
    throw new Error('同じ耳標番号の個体が複数あります。誤記録を防ぐため保存を中止しました。');
  }
  return {
    targetType: '成牛',
    targetBirthday: trimmed(matches[0].birthday).slice(0, 10),
    ...(trimmed(matches[0].identificationNumber)
      ? { targetIdentificationNumber: trimmed(matches[0].identificationNumber) } : {}),
  };
}
