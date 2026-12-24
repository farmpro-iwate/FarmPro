import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { medicationFarmStoryDetail, medicationHistoryDetail, resolveTreatmentAnimal, treatmentCourseDisplay, TreatmentHistory, TreatmentHistoryPanel } from './TreatmentHistory';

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
    expect(treatmentCourseDisplay(next, [start, next])).toBe('同じ治療の経過確認');
    const dosing = { ...next, id: 203, recordType: '投薬' };
    expect(treatmentCourseDisplay(dosing, [start, dosing])).toBe('同じ治療への追加投薬');
    const healed = { ...next, id: 204, recordType: '治療', progress: '回復' };
    expect(treatmentCourseDisplay(healed, [start, healed])).toBe('同じ治療の回復記録');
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
    expect(within(medicationRow).getByRole('button', { name: '削除の確認' })).toBeInTheDocument();
    expect(within(medicationRow).queryByRole('link', { name: '削除の確認' })).not.toBeInTheDocument();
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
    expect(screen.queryByRole('button', { name: '削除の確認' })).not.toBeInTheDocument();
  });

  it('ストーリーとタイムラインの投薬説明に量と休薬日を含める', () => {
    expect(medicationHistoryDetail(medication)).toBe('薬品：確認用薬品　投薬量：3 mL　休薬終了日：2026-11-09');
    expect(medicationHistoryDetail({ medicine: '確認用薬品', dosage: '3 mL' })).toContain('休薬終了日：未設定');
  });
});

describe('個体カルテの統一入口', () => {
  it.each(['/cattle/123', '/calves/21'])('記録なしでも登録入口を表示し戻り先を保持する: %s', (returnTo) => {
    const createPath = '/treatments/new?' + new URLSearchParams({ returnTo, targetNumber: '0456' });
    render(<MemoryRouter><TreatmentHistoryPanel rows={[]} returnTo={returnTo} createPath={createPath} /></MemoryRouter>);
    expect(screen.getByRole('link', { name: '治療・投薬を記録' })).toHaveAttribute('href', createPath);
    expect(screen.getByText('この個体の治療・投薬記録はまだありません。')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '投薬を記録' })).not.toBeInTheDocument();
  });
  it('個体を照合できない旧履歴の直接削除を出さない', () => {
    render(<MemoryRouter><TreatmentHistoryPanel rows={[medication]} returnTo="/cattle/123" canDeleteRecord={() => false} /></MemoryRouter>);
    expect(screen.getByText('個体未照合のため削除不可')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '削除の確認' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '確認・編集' })).toBeInTheDocument();
  });
  it('読み込み失敗を記録なしと誤表示しない', () => {
    render(<MemoryRouter><TreatmentHistoryPanel rows={[]} returnTo="/cattle/123" loadError="読み込み失敗" /></MemoryRouter>);
    expect(screen.getByRole('alert')).toHaveTextContent('読み込み失敗');
    expect(screen.queryByText('この個体の治療・投薬記録はまだありません。')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '治療・投薬を記録' })).not.toBeInTheDocument();
  });

  it('shows legacy and modern hoof records once in their own history without rewriting them', () => {
    const rows = [
      {id:'old-hoof',recordType:'削蹄',treatmentDate:'2026-10-01',progress:'回復',treatmentProcedure:'過去削蹄'},
      {id:'new-hoof',recordType:'削蹄',treatmentDate:'2026-12-24',procedurePurpose:'定期削蹄',procedureOutcome:'異常なし',nextProcedureDate:'2027-03-01'},
      {id:'treatment-1',recordType:'治療',treatmentDate:'2026-12-20',symptom:'発熱'},
    ];
    const original = JSON.stringify(rows);
    render(<MemoryRouter><TreatmentHistoryPanel rows={rows} returnTo="/calves/21" createPath="/treatments/new" hoofCreatePath="/hoof-care/new?calfId=21" /></MemoryRouter>);
    expect(screen.getByRole('link',{name:'削蹄を記録'})).toHaveAttribute('href','/hoof-care/new?calfId=21');
    expect(screen.getByRole('table',{name:'削蹄の履歴'})).toHaveTextContent('過去削蹄');
    expect(screen.getByRole('table',{name:'削蹄の履歴'})).toHaveTextContent('次回削蹄日：2027-03-01');
    expect(screen.getByRole('table',{name:'治療・投薬の履歴'})).not.toHaveTextContent('削蹄');
    expect(screen.getByRole('table',{name:'治療・投薬の履歴'})).toHaveTextContent('発熱');
    expect(JSON.stringify(rows)).toBe(original);
  });
});
