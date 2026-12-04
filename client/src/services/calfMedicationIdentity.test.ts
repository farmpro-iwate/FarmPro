import { describe, expect, it } from 'vitest';
import { assertSafeLinkedCalfMedication } from './calfMedicationIdentity';

const calf = { id: 7, calfNumber: 'TEMP-calving_1794356714728_bx44a9', name: '', birthday: '2026-11-11' };

describe('Free calf medication identity safeguards', () => {
  it('allows an unnamed verified temporary calf without changing its data', () => {
    expect(() => assertSafeLinkedCalfMedication('7', calf, calf.calfNumber, calf.calfNumber, '', [calf]))
      .not.toThrow();
    expect(calf.name).toBe('');
  });

  it('refuses a stale or incorrect target even if display number matches', () => {
    expect(() => assertSafeLinkedCalfMedication('8', calf, calf.calfNumber, calf.calfNumber, '', [calf]))
      .toThrow('子牛台帳の内容が変更');
    expect(() => assertSafeLinkedCalfMedication('7', calf, calf.calfNumber, 'WRONG', '', [calf]))
      .toThrow('子牛台帳の内容が変更');
  });

  it('blocks two distinct calves mapped to the same temporary display number', () => {
    const other = { id: 8, calfNumber: 'TEMP-calving_other', name: '別の子牛', birthday: '2026-11-11' };
    expect(() => assertSafeLinkedCalfMedication('7', calf, calf.calfNumber, calf.calfNumber, '', [calf, other]))
      .toThrow('同じ表示番号');
  });

  it('allows separate temporary calves with different display numbers', () => {
    const other = { id: 8, calfNumber: 'TEMP-calving_other', name: '', birthday: '2026-11-12' };
    expect(() => assertSafeLinkedCalfMedication('7', calf, calf.calfNumber, calf.calfNumber, '', [calf, other]))
      .not.toThrow();
  });
});
