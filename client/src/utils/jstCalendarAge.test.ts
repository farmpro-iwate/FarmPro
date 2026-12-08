import { describe, expect, it, vi, afterEach } from 'vitest';
import { ageDaysJst, jstCalendarDate } from './jstCalendarAge';

describe('JST calendar-day age calculation', () => {
  afterEach(() => vi.useRealTimers());

  it('counts birth as day zero, and the next calendar day as day one', () => {
    expect(ageDaysJst('2026-12-08', '2026-12-08')).toBe(0);
    expect(ageDaysJst('2026-12-08', '2026-12-09')).toBe(1);
    expect(ageDaysJst('2026-11-11', '2026-12-08')).toBe(27);
  });

  it('uses Japan date at midnight even when browser timezone differs', () => {
    expect(jstCalendarDate(new Date('2026-12-08T14:59:59Z'))).toBe('2026-12-08');
    expect(jstCalendarDate(new Date('2026-12-08T15:00:00Z'))).toBe('2026-12-09');
    expect(ageDaysJst('2026-12-08', new Date('2026-12-08T15:00:00Z'))).toBe(1);
  });

  it('returns null for missing, impossible, or future birth dates', () => {
    expect(ageDaysJst('', '2026-12-08')).toBeNull();
    expect(ageDaysJst('2026-02-30', '2026-12-08')).toBeNull();
    expect(ageDaysJst('2026-12-09', '2026-12-08')).toBeNull();
  });

  it('counts leap days as calendar days', () => {
    expect(ageDaysJst('2024-02-28', '2024-03-01')).toBe(2);
  });

  it('uses current Japan date when the comparison date is omitted', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-08T15:00:00Z'));
    expect(ageDaysJst('2026-12-08')).toBe(1);
  });
});
