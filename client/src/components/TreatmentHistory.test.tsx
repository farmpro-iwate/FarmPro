import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { explainUnmatchedMedication, medicationFarmStoryDetail, medicationHistoryDetail, resolveTreatmentAnimal, treatmentCourseDisplay, TreatmentHistory } from './TreatmentHistory';

const cow = { id: 'cow-fixture', earTag: '0123', identificationNumber: '0000000123', name: '確認牛', birthday: '2022-04-01' };
const calf = { id: 21, calfNumber: '0456', identificationNumber: '0000000456', name: '確認子牛', birthday: '2026-07-01' };
const ledger = { cattle: [cow], calves: [calf] };
const medication = {
  id: 101, recordType: '投薬', targetNumber: '0456', targetName: '確認子牛', treatmentDate: '2026-11-02',
  medicine: '確認用薬品', dosage: '3 mL', withdrawalEndDate: '2026-11-09', progress: '', symptom: '', diagnosis: '',
};

afterEach(cleanup);

describe('治療・投薬の個体照合', () => {
  it('耳標と公的個体識別番号で照合し、対象番号を内部IDとして解釈しない', () => {
    expect(resolveTreatmentAnimal(medication, ledger)).toEqual({ kind: 'calf', animal: calf });
    expect(resolveTreatmentAnimal({ ...medication, targetNumber: cow.earTag }, ledger)).toEqual({ kind: 'cattle', animal: cow });
    expect(resolveTreatmentAnimal({ ...medication, targetNumber: calf.identificationNumber }, ledger)).toEqual({ kind: 'calf', animal: calf });
    expect(resolveTreatmentAnimal({ ...medication, targetNumber: String(calf.id) }, ledger)).toBeNull();
    expect(resolveTreatmentAnimal({ ...medication, targetNumber: '456' }, ledger)).toBeNull();
  });

  it('同じ名号だけでは表示せず、矛盾するIDや番号を同じ個体として扱わない', () => {
    expect(resolveTreatmentAnimal({ ...medication, targetNumber: '0999' }, ledger)).toBeNull();
    expect(resolveTreatmentAnimal({ ...medication, targetNumber: '' }, ledger)).toBeNull();
    expect(resolveTreatmentAnimal({ ...medication, calfId: 99 }, ledger)).toBeNull();
    expect(resolveTreatmentAnimal({ ...medication, targetIdentificationNumber: '0000000999' }, ledger)).toBeNull();
    expect(resolveTreatmentAnimal({ ...medication, targetType: '成牛' }, ledger)).toBeNull();
  });

  it('両台帳の複数個体が同じ番号を持つ場合は選ばず、明示された公的IDで一意なら照合する', () => {
    const sameTagCow = { ...cow, earTag: calf.calfNumber };
    const ambiguous = { cattle: [sameTagCow], calves: [calf] };
    expect(resolveTreatmentAnimal(medication, ambiguous)).toBeNull();
    expect(resolveTreatmentAnimal({ ...medication, targetIdentificationNumber: calf.identificationNumber }, ambiguous))
      .toEqual({ kind: 'calf', animal: calf });
  });

  it('旧形式の仮番号は名号も一致する一意な子牛だけに表示する', () => {
    const temporary = { ...calf, calfNumber: 'TEMP-fixture-one' };
    const sibling = { ...calf, id: 22, calfNumber: 'TEMP-fixture-two', name: '別の子牛' };
    const temporaryLedger = { cattle: [cow], calves: [temporary, sibling] };
    const old = { ...medication, targetNumber: '仮-0701' };
    expect(resolveTreatmentAnimal(old, temporaryLedger)).toEqual({ kind: 'calf', animal: temporary });
    expect(resolveTreatmentAnimal({ ...old, targetName: '' }, temporaryLedger)).toBeNull();
    expect(resolveTreatmentAnimal({ ...old, calfId: sibling.id }, temporaryLedger)).toBeNull();
    expect(resolveTreatmentAnimal(old, { ...temporaryLedger, calves: [temporary, { ...sibling, name: temporary.name }] })).toBeNull();
    expect(resolveTreatmentAnimal(old, { cattle: [], calves: [{ ...temporary, temporaryCalfNumber: temporary.calfNumber, calfNumber: '0456' }] }))
      .toMatchObject({ kind: 'calf', animal: { id: calf.id, calfNumber: '0456' } });
  });

  it('名号のない仮番号子牛は保存時に確認した個体IDと元番号で照合する', () => {
    const first = { id: 41, calfNumber: 'TEMP-calving_first', name: '', birthday: '2026-11-11' };
    const sibling = { id: 42, calfNumber: 'TEMP-calving_second', name: '', birthday: '2026-11-11' };
    const temporaryLedger = { cattle: [], calves: [first, sibling] };
    const recorded = {
      ...medication, targetNumber: '仮-1111', targetName: '',
      targetCalfId: '42', targetCalfNumber: sibling.calfNumber,
    };
    expect(resolveTreatmentAnimal(recorded, temporaryLedger))
      .toEqual({ kind: 'calf', animal: sibling });
    expect(resolveTreatmentAnimal({ ...recorded, targetCalfId: '41' }, temporaryLedger)).toBeNull();
    expect(resolveTreatmentAnimal({ ...recorded, targetCalfNumber: first.calfNumber }, temporaryLedger)).toBeNull();
    expect(resolveTreatmentAnimal({ ...recorded, targetCalfId: undefined, targetCalfNumber: undefined }, temporaryLedger)).toBeNull();
  });

  it('削除済み記録・削除確認待ち記録を履歴へ含めない', () => {
    expect(resolveTreatmentAnimal({ ...medication, deletedAt: '2026-11-03' }, ledger)).toBeNull();
    expect(resolveTreatmentAnimal({ ...medication, treatmentSyncDeletePending: true }, ledger)).toBeNull();
  });
});

describe('過去投薬の未照合理由（表示だけ）', () => {
  it('記録番号がない場合は保存内容を変えずに確認箇所を伝える', () => {
    const record = { ...medication, targetNumber: '' };
    const before = structuredClone(record);
    expect(explainUnmatchedMedication(record, ledger)).toContain('対象番号');
    expect(record).toEqual(before);
  });
  it('台帳に番号がない場合と同じ番号が複数ある場合を区別する', () => {
    expect(explainUnmatchedMedication({ ...medication, targetNumber: '9999' }, ledger)).toContain('見つかりません');
    expect(explainUnmatchedMedication(medication, { cattle: [{ ...cow, earTag: '0456' }], calves: [calf] })).toContain('複数');
  });
  it('対象区分、生年月日、公的識別番号の食い違いを案内する', () => {
    expect(explainUnmatchedMedication({ ...medication, targetType: '成牛' }, ledger)).toContain('対象区分');
    expect(explainUnmatchedMedication({ ...medication, targetBirthday: '2020-01-01' }, ledger)).toContain('生年月日');
    expect(explainUnmatchedMedication({ ...medication, targetIdentificationNumber: '0000099999' }, ledger)).toContain('公的個体識別番号');
  });
  it('保存済みの名号と台帳の名号が異なる場合は確認箇所を案内する', () => {
    expect(explainUnmatchedMedication({ ...medication, targetName: '台帳と違う名号' }, ledger)).toContain('名号');
  });
  it('保存済み個体参照が別の個体を指す場合は手動確認を促す', () => {
    expect(explainUnmatchedMedication({ ...medication, targetCalfId: 'other-calf' }, ledger)).toContain('個体参照');
  });
  it('表示用の仮番号のみでは自動修復を案内しない', () => {
    expect(explainUnmatchedMedication({ ...medication, targetNumber: '仮-0701' }, ledger)).toContain('仮番号');
  });
});

describe('農場ストーリーの未照合投薬表示', () => {
  it('一意に照合できない投薬は説明を維持しながら個体未照合と表示する', () => {
    const before = structuredClone(medication);
    const detail = medicationFarmStoryDetail(medication, false);
    expect(detail).toContain('薬品：確認用薬品');
    expect(detail).toContain('投薬量：3 mL');
    expect(detail).toContain('個体台帳と照合できません');
    expect(medication).toEqual(before);
  });

  it('一意に照合できた投薬には警告を付けず、削除や重複対象は照合しない', () => {
    expect(medicationFarmStoryDetail(medication, true)).toBe(medicationHistoryDetail(medication));
    expect(resolveTreatmentAnimal({ ...medication, deletedAt: '2026-11-03' }, ledger)).toBeNull();
    expect(resolveTreatmentAnimal(medication, { cattle: [{ ...cow, earTag: calf.calfNumber }], calves: [calf] })).toBeNull();
  });
});

describe('明示的な治療経過の関連表示', () => {
  const start = { ...medication, id: 201, recordType: '治療', syncRecordId: 'stable-course-201', progress: '治療中' };
  const next = { ...medication, id: 202, recordType: '経過観察', treatmentCourseId: 'stable-course-201', progress: '様子見' };
  it('明示的な継続IDが一致するときだけ関連表示する', () => {
    expect(treatmentCourseDisplay(start, [start, next])).toBe('この治療の開始記録');
    expect(treatmentCourseDisplay(next, [start, next])).toBe('同じ治療の継続記録');
  });
  it('名前や日付だけでは関連付けを推測しない', () => {
    const independent = { ...next, treatmentCourseId: undefined };
    expect(treatmentCourseDisplay(independent, [start, independent])).toBe('');
    expect(treatmentCourseDisplay({ ...next, treatmentCourseId: 'missing' }, [start])).toBe('元の治療記録は未確認');
  });
});

describe('治療・投薬の読み取り表示', () => {
  it('投薬の薬品・量・休薬日と既存治療を表示し、編集の戻り先を保持する', () => {
    const treatment = { ...medication, id: 102, recordType: '治療', treatmentDate: '2026-11-01', symptom: '確認用症状',
      medicine: '確認用治療薬', dosage: '1 mL', progress: '経過観察' };
    const rows = [treatment, { ...medication, progress: '治療中', symptom: '投薬には不要な症状' }];
    const before = structuredClone(rows);
    render(<MemoryRouter><TreatmentHistory rows={rows} returnTo="/calves/21" /></MemoryRouter>);

    const table = screen.getByRole('table', { name: '治療・投薬の履歴' });
    const medicationRow = screen.getByText('薬品：確認用薬品').closest('tr')!;
    expect(within(medicationRow).getByText('投薬')).toBeInTheDocument();
    expect(within(medicationRow).getByText('投薬量：3 mL')).toBeInTheDocument();
    expect(within(medicationRow).getByText('2026-11-09')).toBeInTheDocument();
    expect(within(medicationRow).queryByText('治療中')).not.toBeInTheDocument();
    expect(within(medicationRow).queryByText('投薬には不要な症状')).not.toBeInTheDocument();
    expect(within(medicationRow).getByRole('link', { name: '確認・編集' }))
      .toHaveAttribute('href', '/treatments/101/edit?returnTo=%2Fcalves%2F21');
    expect(within(table).getByText('確認用症状')).toBeInTheDocument();
    expect(within(table).getByText('経過観察')).toBeInTheDocument();
    expect(rows).toEqual(before);
  });

  it('子牛履歴は最近5件から展開でき、削除済みを件数に含めない', () => {
    const rows = Array.from({ length: 7 }, (_, index) => ({ ...medication, id: index + 1, treatmentDate: `2026-10-0${index + 1}` }));
    rows.push({ ...medication, id: 8, deletedAt: '2026-11-03' } as typeof medication & { deletedAt: string });
    render(<MemoryRouter><TreatmentHistory rows={rows} returnTo="/calves/21" initialLimit={5} canEdit={false} /></MemoryRouter>);
    expect(screen.getAllByRole('row')).toHaveLength(6);
    expect(screen.queryByText('2026-10-01')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'すべて表示（7件）' }));
    expect(screen.getAllByRole('row')).toHaveLength(8);
    expect(screen.getByText('2026-10-01')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '確認・編集' })).not.toBeInTheDocument();
  });

  it('ストーリーとタイムラインの投薬説明に量と休薬日を含める', () => {
    expect(medicationHistoryDetail(medication)).toBe('薬品：確認用薬品　投薬量：3 mL　休薬終了日：2026-11-09');
    expect(medicationHistoryDetail({ medicine: '確認用薬品', dosage: '3 mL' })).toContain('休薬終了日：未設定');
  });
});
