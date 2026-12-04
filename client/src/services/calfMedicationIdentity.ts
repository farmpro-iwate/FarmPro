import { formatTemporaryCalfNumber } from '../utils/temporaryCalfNumber';

export type LinkedCalfIdentity = {
  id: number | string;
  calfNumber: string;
  name?: string | null;
  birthday?: string | null;
};

/**
 * Treatment storage currently normalizes TEMP numbers into a display number.
 * Until canonical calf IDs are persisted in treatment records, block ambiguous
 * temporary-number links rather than saving a record against another calf.
 */
export function assertSafeLinkedCalfMedication(
  linkedId: string,
  current: LinkedCalfIdentity,
  initialNumber: string,
  formNumber: string,
  formName: string,
  candidates: LinkedCalfIdentity[],
): void {
  if (String(current.id) !== linkedId || current.calfNumber !== initialNumber ||
      current.calfNumber !== formNumber || (current.name || '') !== formName) {
    throw new Error('子牛台帳の内容が変更されました。誤記録を防ぐため保存していません。');
  }
  const number = formatTemporaryCalfNumber(current.calfNumber, current.birthday);
  if (candidates.some(other => String(other.id) !== String(current.id) &&
      formatTemporaryCalfNumber(other.calfNumber, other.birthday) === number)) {
    throw new Error('同じ表示番号の子牛が複数あります。誤登録を防ぐため保存していません。');
  }
}
