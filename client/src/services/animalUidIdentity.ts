/** Immutable identity checks, shared by formal saves and record-sync reception. */
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type UidRow = { id: string | number; animalUid?: unknown };
export function validAnimalUid(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value);
}
export function sameAnimalUid(a: unknown, b: unknown): boolean {
  return validAnimalUid(a) && validAnimalUid(b) && a.toLowerCase() === b.toLowerCase();
}
/** No implicit adoption or loss. Missing on BOTH sides is legacy-compatible. */
export function compatibleAnimalUid(a: unknown, b: unknown): boolean {
  return (a === undefined && b === undefined) || sameAnimalUid(a, b);
}
export function uniqueAnimalUid(rows: readonly UidRow[], row: UidRow): boolean {
  return row.animalUid === undefined || (validAnimalUid(row.animalUid) &&
    !rows.some(other => other.id !== row.id && sameAnimalUid(other.animalUid, row.animalUid)));
}
/** Rechecked inside the local write transaction, including deleted rows. */
export function assertAnimalUidWrite(rows: readonly UidRow[], next: UidRow, previous?: UidRow): void {
  if ((previous && !compatibleAnimalUid(previous.animalUid, next.animalUid)) ||
      !uniqueAnimalUid(rows, next)) {
    throw new Error('個体共通IDが一致しないか重複しています。元の記録を保持しました。');
  }
}
