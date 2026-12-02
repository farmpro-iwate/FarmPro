/**
 * Home summary must never hide two cloud rows solely because a calf number,
 * birthday, identification number or calving reference matches.
 * This presentation-only selection never mutates records or deduplicates.
 * Only a pending local record with the SAME explicit cloud sync key can
 * temporarily replace its cloud counterpart.
 */
export function selectCalfSummaryCloudRows<T extends { id: string; deletedAt?: string }>(
  cloud: readonly T[],
  pendingCloudKeys: ReadonlySet<string>,
): T[] {
  return cloud.filter(row => !row.deletedAt && !pendingCloudKeys.has(row.id));
}
