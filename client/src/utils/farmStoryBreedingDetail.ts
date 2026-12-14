/** Details of the actual insemination/ET event, not a later pregnancy check. */
export function farmStoryBreedingDetail(row: {
  breedingStatus?: string;
  transferCancelReason?: string;
  pregnancyResult?: string;
}): string {
  const parts = [row.breedingStatus, row.transferCancelReason]
    .map(value => String(value || '').trim())
    .filter(Boolean);
  return parts.join('・') || '繁殖記録を更新';
}
