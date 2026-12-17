import { resolveTreatmentAnimal } from '../components/TreatmentHistory';
import { isTreatmentRecovered, treatmentCourseKey } from '../utils/treatmentRecovery';

type Row = Record<string, any>;
type Ledger = { cattle: Row[]; calves: Row[] };

/**
 * Link a new medication to a treatment course only after the user explicitly
 * opened it from that treatment AND both saved source and proposed target
 * resolve to the exact same animal in the current farm ledger.
 * Never infer links from dates, names or numbers alone.
 */
/** Follow-up observation uses the same verified animal/course checks as medication.
 * No medicine or expense records are created by this validator.
 */
export function verifiedObservationCourseLink(source: Row, proposed: Row, ledger: Ledger, treatmentHistory: Row[] = []): string {
  if (String(proposed.recordType) !== '経過観察') {
    throw new Error('経過確認として保存する場合は「経過・様子見」を選択してください。');
  }
  if (String(proposed.medicine || '').trim() || String(proposed.dosage || '').trim() ||
      String(proposed.medicineSource || '').trim() || String(proposed.medicineInventoryBatchKey || '').trim() ||
      Number(proposed.medicineCost || 0) > 0 || Number(proposed.medicalFee || 0) > 0) {
    throw new Error('経過・様子見には投薬・医薬品費を含められません。');
  }
  return verifiedMedicationCourseLink(source, { ...proposed, recordType: '投薬' }, ledger, treatmentHistory);
}

export function verifiedMedicationCourseLink(source: Row, proposed: Row, ledger: Ledger, treatmentHistory: Row[] = []): string {
  if (source.deletedAt || source.treatmentSyncDeletePending) {
    throw new Error('元の治療記録が削除されているため、関連付けを中止しました。');
  }
  if (String(source.progress || '') === '回復' || String(source.progress || '') === '繁殖終了') {
    throw new Error('終了済みの治療には追加投薬を関連付けできません。新しい治療として記録してください。');
  }
  if (treatmentHistory.length && isTreatmentRecovered(source, treatmentHistory)) {
    throw new Error('この治療は後の経過記録で回復済みです。追加投薬は新しい治療として記録してください。');
  }
  if (!['治療', '繁殖治療'].includes(String(source.recordType || '治療'))) {
    throw new Error('追加投薬の元記録には治療記録を選択してください。');
  }
  if (String(proposed.recordType) !== '投薬') {
    throw new Error('追加投薬として保存する場合は「投薬を記録」を選択してください。');
  }
  if (!source.syncRecordId || !String(source.syncRecordId).trim()) {
    throw new Error('元の治療記録の同期識別情報を確認できないため、関連付けを中止しました。');
  }
  if (!source.targetNumber || String(source.targetNumber).trim() !== String(proposed.targetNumber || '').trim() ||
      String(source.targetName || '').trim() !== String(proposed.targetName || '').trim()) {
    throw new Error('元の治療記録と対象牛の番号・名号が一致しません。');
  }
  if (!source.treatmentDate || !proposed.treatmentDate ||
      String(proposed.treatmentDate).slice(0, 10) < String(source.treatmentDate).slice(0, 10)) {
    throw new Error('追加投薬日は元の治療開始日以降にしてください。');
  }
  const sourceMatch = resolveTreatmentAnimal(source, ledger);
  const targetMatch = resolveTreatmentAnimal(proposed, ledger);
  if (!sourceMatch || !targetMatch ||
      sourceMatch.kind !== targetMatch.kind ||
      String(sourceMatch.animal.id) !== String(targetMatch.animal.id)) {
    throw new Error('元の治療と投薬先の個体を一意に照合できません。投薬を保存せず、対象牛を確認してください。');
  }
  // A number match alone is not enough when the ledger explicitly carries a
  // different animal name. Fail closed instead of silently linking a wrong cow.
  const ledgerName = String(sourceMatch.animal.name || '').trim();
  if (ledgerName && ledgerName !== String(source.targetName || '').trim()) {
    throw new Error('台帳の名号と元の治療記録の名号が一致しません。対象牛を確認してください。');
  }
  return treatmentCourseKey(source);
}
