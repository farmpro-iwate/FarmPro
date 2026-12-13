/**
 * Consistent display-only chronology: history newest first; upcoming schedules earliest first.
 * Missing/invalid dates always go last. Never mutate the records returned by storage.
 */
export function sortChronologically<T>(
  records: readonly T[],
  dateOf: (record: T) => string | undefined | null,
  direction: 'newest' | 'earliest' = 'newest',
): T[] {
  const dated = records.map((record, index) => {
    const date = String(dateOf(record) || '').trim();
    const time = date ? Date.parse(date) : Number.NaN;
    return { record, index, time };
  });
  return dated.sort((a, b) => {
    const aValid = Number.isFinite(a.time);
    const bValid = Number.isFinite(b.time);
    if (aValid !== bValid) return aValid ? -1 : 1;
    if (aValid && bValid && a.time !== b.time)
      return direction === 'newest' ? b.time - a.time : a.time - b.time;
    return a.index - b.index;
  }).map(item => item.record);
}
