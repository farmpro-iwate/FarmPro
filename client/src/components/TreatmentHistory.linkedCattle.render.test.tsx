/* @vitest-environment jsdom */
import { render, screen, within, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { resolveTreatmentAnimal, TreatmentHistory } from './TreatmentHistory';

const cow = { id: 12, earTag: '5754', name: 'ひめこ', birthday: '2026-01-04', sourceCalfId: 33 };
const calf = { id: 33, calfNumber: '5754', name: 'ひめこ', birthday: '2026-01-04' };
const medicine = {
  id: 'med-20261215', recordType: '投薬', targetNumber: '5754', targetName: 'ひめこ',
  treatmentDate: '2026-12-15', medicine: 'ペニシリン', dosage: '7', withdrawalEndDate: '',
};
const treatmentLedger = { cattle: [cow], calves: [calf] };

afterEach(cleanup);

describe('繁殖牛カルテの投薬履歴の実際の画面表示', () => {
  it('移行元が明示された同じ牛の投薬と編集先が正しく見える', () => {
    const selected = [medicine].filter(row => {
      const resolved = resolveTreatmentAnimal(row, treatmentLedger);
      return resolved?.kind === 'cattle' && resolved.animal.id === cow.id;
    });
    expect(selected).toHaveLength(1);
    render(<MemoryRouter>
      <TreatmentHistory rows={selected} returnTo="/cattle/12" />
    </MemoryRouter>);
    const table = screen.getByRole('table', { name: '治療・投薬の履歴' });
    expect(within(table).getByText('2026-12-15')).toBeTruthy();
    expect(within(table).getByText('投薬')).toBeTruthy();
    expect(within(table).getByText('薬品：ペニシリン')).toBeTruthy();
    expect(within(table).getByText('投薬量：7')).toBeTruthy();
    expect(within(table).getByText('未設定')).toBeTruthy();
    const edit = within(table).getByRole('link', { name: '確認・編集' });
    expect(edit.getAttribute('href')).toContain('/treatments/med-20261215/edit');
    expect(edit.getAttribute('href')).toContain('returnTo=%2Fcattle%2F12');
  });
  it('移行元が不明の場合は空の履歴と表示し、別個体へ紐づけない', () => {
    const unrelated = { cattle: [{ ...cow, sourceCalfId: undefined }], calves: [calf] };
    const selected = [medicine].filter(row =>
      resolveTreatmentAnimal(row, unrelated)?.kind === 'cattle');
    expect(selected).toHaveLength(0);
    render(<MemoryRouter><TreatmentHistory rows={selected} returnTo="/cattle/12" /></MemoryRouter>);
    expect(screen.getByText('この個体の治療・投薬記録はまだありません。')).toBeTruthy();
  });
});
