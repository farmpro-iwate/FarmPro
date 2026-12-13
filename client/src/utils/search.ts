export function includesText(value: unknown, keyword: string) {
  if (!keyword.trim()) return true;
  return String(value ?? '').toLowerCase().includes(keyword.trim().toLowerCase());
}

export function matchesAnyText(values: unknown[], keyword: string) {
  if (!keyword.trim()) return true;
  return values.some((value) => includesText(value, keyword));
}

export function matchesSelect(value: string, selected: string) {
  if (!selected || selected === 'すべて') return true;
  return value === selected;
}


/**
 * Pure, stable chronological list sorting. Missing/invalid dates remain last
 * in either direction; equal dates preserve the source order.
 * Calendar dates (YYYY-MM-DD) sort in their original local calendar day.
 * This is presentation-only and never mutates IndexedDB records.
 */
export function sortChronologically<T>(
  items: readonly T[],
  getDate: (item: T) => string | null | undefined,
  direction: 'newest' | 'upcoming' = 'newest',
): T[] {
  const calendar = /^\d{4}-\d{2}-\d{2}$/;
  const timestamp = (item: T) => {
    const text = String(getDate(item) || '').trim();
    if (!text) return Number.NaN;
    const ms = Date.parse(text);
    if (!Number.isFinite(ms)) return Number.NaN;
    if (calendar.test(text) && new Date(ms).toISOString().slice(0, 10) !== text) return Number.NaN;
    return ms;
  };
  return items.map((item, position) => ({ item, position, time: timestamp(item) }))
    .sort((left, right) => {
      const aValid = Number.isFinite(left.time);
      const bValid = Number.isFinite(right.time);
      if (aValid !== bValid) return aValid ? -1 : 1;
      if (aValid && left.time !== right.time)
        return direction === 'newest' ? right.time - left.time : left.time - right.time;
      return left.position - right.position;
    })
    .map(({ item }) => item);
}
