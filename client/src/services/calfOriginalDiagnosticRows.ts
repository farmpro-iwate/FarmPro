import type { AuditAnimalRow } from './animalUidReadinessAudit';

/** Read-only display of each original calf row; never use device-local IDs for matching. */
export type CalfOriginalDiagnosticRow = {
  rowNumber: number;
  displayedEarTag: string;
  identificationNumber: string;
  birthday: string;
  hasCalvingReference: boolean;
};

const value = (input: unknown) =>
  typeof input === 'string' || typeof input === 'number' ? String(input).trim() : '';

export function buildCalfOriginalDiagnosticRows(
  calves: readonly AuditAnimalRow[],
): CalfOriginalDiagnosticRow[] {
  return calves.map((row, index) => {
    const tag = value(row.calfNumber) || value(row.earTag);
    return {
      rowNumber: index + 1,
      displayedEarTag: tag && !tag.startsWith('TEMP-') ? tag : '耳標未装着',
      identificationNumber: value(row.identificationNumber) || '未登録',
      birthday: value(row.birthday) || '未登録',
      hasCalvingReference: Boolean(value(row.calvingId)),
    };
  }).sort((a, b) =>
    a.displayedEarTag.localeCompare(b.displayedEarTag, 'ja', { numeric: true }) ||
    a.birthday.localeCompare(b.birthday) ||
    a.rowNumber - b.rowNumber);
}
