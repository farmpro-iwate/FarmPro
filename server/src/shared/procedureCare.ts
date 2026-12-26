// Actual execution, observed outcome and future action are independent.
// Old records are deliberately not classified or rewritten.
export const procedureTypes = ['削蹄', '去勢', '除角'] as const;
export const procedureOutcomes = ['未確認', '異常なし', '異常あり'] as const;
export const hoofPurposes = ['定期削蹄', '出荷前削蹄', '治療的削蹄'] as const;
export type ProcedureOutcome = typeof procedureOutcomes[number];
export type HoofPurpose = typeof hoofPurposes[number];
export function isProcedureType(value: unknown): boolean {
  return procedureTypes.some(type => type === value);
}
export function hasProcedureOutcome(row: Readonly<Record<string, unknown>>): boolean {
  return procedureOutcomes.some(outcome => outcome === row.procedureOutcome);
}
export function procedureHealthTitle(row: { procedureOutcome?: unknown; progress?: unknown; recordType?: unknown; procedurePurpose?: unknown; status?: unknown; nextScheduledDate?: unknown }, vaccine = false): string {
  if (!hasProcedureOutcome(row) || (vaccine && row.status !== '接種済み')) return '';
  if (row.progress === '回復') return '';
  if (row.procedureOutcome === '異常あり' || ['治療中','経過観察','様子見','要再診'].includes(String(row.progress || '')) || row.procedurePurpose === '治療的削蹄' || Boolean(row.nextScheduledDate)) {
    return (vaccine ? 'ワクチン接種後' : String(row.recordType || '処置') + '後') + 'の経過確認';
  }
  return '';
}

/** Portable key, not a device-local row ID. */
export function procedureReference(row: Record<string, any>, vaccine = false): string {
  const id = String(row.syncRecordId || row.id || '');
  return /^\d+$/.test(id) ? (vaccine ? 'vaccine:' : 'treatment:') + id : id;
}
