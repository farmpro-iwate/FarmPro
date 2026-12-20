import type { LifecycleAnimalLedger } from './animalLifecycleAlerts';
import { resolveTreatmentAnimal } from '../components/TreatmentHistory';

type Row = Readonly<Record<string, any>>;
const value = (v: unknown) => String(v ?? '').trim();
const numberKeys = ['earTag', 'calfNumber', 'temporaryCalfNumber', 'identificationNumber'] as const;
const recordedNumbers = ['targetNumber', 'cowEarTag', 'earTag', 'animalEarTag'] as const;

/** Only explains observable constraints. Never guesses a link or modifies a record. */
export function explainTreatmentIdentity(row: Row, ledger: LifecycleAnimalLedger): string {
  if (row.deletedAt || row.treatmentSyncDeletePending) return 'この投薬記録は削除済み、または削除確認待ちです。';
  if (resolveTreatmentAnimal(row, ledger)) return '個体台帳と一意に一致しています。';
  if (ledger.unavailable?.length) return '照合に必要な台帳を取得できませんでした。画面を開き直して確認してください。';

  const savedNumbers = recordedNumbers.map(key => value(row[key])).filter(Boolean);
  if (!savedNumbers.length) return '投薬記録に照合用の耳標番号がありません。元の記録を確認してください。';
  if (savedNumbers.some(n => /^仮-\d{4}$/.test(n))) {
    return '仮番号だけでは子牛を特定できません。元番号や子牛台帳との一致を確認してください。';
  }

  const cattle = ledger.cattle.filter(a => !a.deletedAt);
  const calves = ledger.calves.filter(a => !a.deletedAt);
  const candidates = [...cattle, ...calves].filter(animal =>
    savedNumbers.every(n => numberKeys.some(key => value(animal[key]) === n)));
  if (!candidates.length) return '保存された耳標番号と一致する個体が台帳に見つかりません。番号の表記と登録先を確認してください。';
  if (candidates.length > 1) {
    const cows = cattle.filter(a => value(a.earTag) === savedNumbers[0]);
    const sourceCalves = calves.filter(a =>
      [a.calfNumber, a.earTag].some(n => value(n) === savedNumbers[0]));
    if (cows.length === 1 && sourceCalves.length === 1 &&
        value(cows[0].name) === value(row.targetName || row.cowName) &&
        value(sourceCalves[0].name) === value(row.targetName || row.cowName) &&
        value(cows[0].birthday).slice(0, 10) === value(sourceCalves[0].birthday).slice(0, 10) &&
        (!value(cows[0].sourceCalfId) || value(cows[0].sourceCalfId) !== value(sourceCalves[0].id))) {
      return '子牛台帳と牛台帳に同じ番号の個体がありますが、移行元の子牛IDが確認できません。子牛の元記録と移行元を確認してください。';
    }
    return '同じ番号に一致する個体が複数あります。安全のため自動的に紐付けません。';
  }

  const animal = candidates[0];
  const isCalf = calves.includes(animal);
  const kind = value(row.targetType || row.animalKind);
  if ((isCalf && ['成牛', '繁殖牛', '育成牛', 'cattle'].includes(kind)) ||
      (!isCalf && ['子牛', 'calf'].includes(kind))) {
    return '保存された対象区分（成牛・子牛）が台帳と一致しません。';
  }
  const identification = value(row.targetIdentificationNumber || row.animalIdentificationNumber || row.identificationNumber);
  if (identification && identification !== value(animal.identificationNumber)) {
    return '保存された個体識別番号と台帳の番号が一致しません。';
  }
  const birthday = value(row.targetBirthday || row.animalBirthday || row.birthday);
  if (birthday && birthday.slice(0, 10) !== value(animal.birthday).slice(0, 10)) {
    return '保存された生年月日と台帳の生年月日が一致しません。';
  }
  const references = ['cattleId', 'targetCattleId', 'calfId', 'targetCalfId', 'animalId']
    .map(key => value(row[key])).filter(Boolean);
  if (references.length &&
      references.some(id => ![value(animal.id), value(animal.syncId), value(animal.syncRecordId)].includes(id))) {
    return '記録に保存された個体参照IDが台帳の個体と一致しません。番号だけで紐付けず、元の投薬記録を確認してください。';
  }
  return '耳標番号は見つかりましたが、保存された別の識別情報が一致しません。元の記録と台帳を確認してください。';
}

/**
 * Read-only hints on an individual cattle card. Do not display medicine contents
 * from an unverified animal, and do not assume a reused ear tag is the same cow.
 */
export function unmatchedMedicationHintsForCattle(
  cattle: Row, treatments: readonly Row[], ledger: LifecycleAnimalLedger,
): string[] {
  const earTag = value(cattle.earTag);
  const name = value(cattle.name);
  if (!earTag || !name) return [];
  return treatments.filter(row => {
    if (!['投薬', '経過観察'].includes(value(row.recordType))) return false;
    if (row.deletedAt || row.treatmentSyncDeletePending) return false;
    if (value(row.targetNumber || row.cowEarTag) !== earTag ||
        value(row.targetName || row.cowName) !== name) return false;
    const matched = resolveTreatmentAnimal(row, ledger);
    return !matched || matched.animal !== cattle && value(matched.animal.id) !== value(cattle.id);
  }).map(row => explainTreatmentIdentity(row, ledger));
}
