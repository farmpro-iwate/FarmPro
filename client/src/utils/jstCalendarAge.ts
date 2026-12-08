/** Calendar-day arithmetic for cattle records. Japan date is authoritative, not
 * the viewer's browser timezone or the number of elapsed 24-hour intervals.
 * Birth is age day 0; the next calendar day is age day 1. */
const TOKYO_DATE = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
});

function dateParts(value: string): number | null {
  const match = /^(\\d{4})-(\\d{2})-(\\d{2})(?:$|[T\\s])/.exec(value);
  if (!match) return null;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const utc = Date.UTC(year, month - 1, day);
  const check = new Date(utc);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day) return null;
  return utc;
}

export function jstCalendarDate(at: Date = new Date()): string {
  const parts = TOKYO_DATE.formatToParts(at);
  const year = parts.find(p => p.type === 'year')?.value;
  const month = parts.find(p => p.type === 'month')?.value;
  const day = parts.find(p => p.type === 'day')?.value;
  return `${year}-${month}-${day}`;
}

export function ageDaysJst(birthday?: string, at?: string | Date): number | null {
  if (!birthday) return null;
  const birth = dateParts(birthday);
  const today = dateParts(at instanceof Date ? jstCalendarDate(at) : at || jstCalendarDate());
  if (birth === null || today === null || today < birth) return null;
  return Math.round((today - birth) / 86_400_000);
}
