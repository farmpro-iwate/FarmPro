import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CalfForm } from './CalfForm';
import * as calfApi from '../services/calfApi';
import * as cattleApi from '../services/api';
import * as breedingApi from '../services/breedingApi';
import * as currentPlan from '../plans/current-plan';

vi.mock('../components/BirthdayField', () => ({
  BirthdayField: ({ value, onChange, required }: any) => (
    <input aria-label="生年月日" type="date" value={value} onChange={(event) => onChange(event.target.value)} required={required} />
  ),
}));

describe('CalfForm', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(cattleApi, 'getCattleList').mockResolvedValue([] as any);
    vi.spyOn(breedingApi, 'getBreedingList').mockResolvedValue([] as any);
  });

  afterEach(() => cleanup());

  it('生年月日がない場合は保存しない', async () => {
    const createCalf = vi.spyOn(calfApi, 'createCalf').mockResolvedValue({ id: 'c1' } as any);
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <CalfForm mode="create" />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: '保存' }));

    expect(screen.getAllByText('生年月日は必須です。').length).toBeGreaterThan(0);
    expect(createCalf).not.toHaveBeenCalled();
  });

  it('個体識別番号が10桁でない場合は保存しない', async () => {
    const createCalf = vi.spyOn(calfApi, 'createCalf').mockResolvedValue({ id: 'c1' } as any);
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <CalfForm mode="create" />
      </MemoryRouter>,
    );

    await user.type(screen.getByLabelText(/個体識別番号/), '12345');
    await user.type(screen.getByLabelText('生年月日'), '2026-09-01');
    await user.click(screen.getByRole('button', { name: '保存' }));

    expect(screen.getAllByText('個体識別番号は10桁の数字で入力してください。').length).toBeGreaterThan(0);
    expect(createCalf).not.toHaveBeenCalled();
  });

  it('耳標未装着・名号未定でも生年月日があれば登録できる', async () => {
    const createCalf = vi.spyOn(calfApi, 'createCalf').mockResolvedValue({
      id: 'c1',
      calfNumber: 'TEMP-MANUAL-1',
      name: '',
    } as any);
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <CalfForm mode="create" />
      </MemoryRouter>,
    );

    await user.type(screen.getByLabelText('生年月日'), '2026-09-01');
    await user.click(screen.getByRole('button', { name: '保存' }));

    expect(createCalf).toHaveBeenCalledWith(expect.objectContaining({
      calfNumber: '',
      name: '',
      birthday: '2026-09-01',
      sex: '雌',
      managementStatus: '育成中',
    }), expect.any(String));
    expect((await screen.findAllByText('登録しました。')).length).toBeGreaterThan(0);
  });

  it('雄の子牛は繁殖候補として留保できない', async () => {
    const createCalf = vi.spyOn(calfApi, 'createCalf').mockResolvedValue({ id: 'c1' } as any);
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <CalfForm mode="create" />
      </MemoryRouter>,
    );

    await user.type(screen.getByLabelText('生年月日'), '2026-09-01');

    await user.click(screen.getByRole('combobox', { name: /性別/ }));
    await user.click(screen.getByRole('option', { name: '♂' }));

    await user.click(screen.getByRole('combobox', { name: /飼養区分/ }));
    await user.click(screen.getByRole('option', { name: '繁殖候補として留保' }));

    await user.click(screen.getByRole('button', { name: '保存' }));

    expect(screen.getAllByText('繁殖候補として留保できるのは雌の子牛です。').length).toBeGreaterThan(0);
    expect(createCalf).not.toHaveBeenCalled();
  });

  it('同期を保留した新規子牛は同じ端末IDの編集画面へ進み、再保存で二重登録しない', async () => {
    vi.spyOn(currentPlan, 'getCurrentFarmProPlanId').mockReturnValue('standard');
    const local = {
      id: 7, calfNumber: 'TEMP-MANUAL-7', name: '耳標未装着', birthday: '2026-09-01', sex: '雌',
      motherName: '', sireName: '', note: '', startWeight: 0, currentWeight: 0, elapsedDays: 0,
      milkAmount: 0, starterAmount: 0, weaningWeight: 0, weaningStarterAmount: 0,
      feedingMethod: '人工哺育', weaningStatus: '離乳前', managementStatus: '育成中',
      cloudSyncPending: true, syncWarning: 'Fixture offline',
    };
    const create = vi.spyOn(calfApi, 'createCalf').mockResolvedValue(local as any);
    vi.spyOn(calfApi, 'getCalf').mockResolvedValue(local as any);
    const update = vi.spyOn(calfApi, 'updateCalf').mockResolvedValue(local as any);
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/calves/new']}>
        <Routes>
          <Route path="/calves/new" element={<CalfForm mode="create" />} />
          <Route path="/calves/:id/edit" element={<CalfForm mode="edit" />} />
        </Routes>
      </MemoryRouter>,
    );
    await user.type(screen.getByLabelText('生年月日'), '2026-09-01');
    await user.click(screen.getByRole('button', { name: '保存' }));
    await screen.findByRole('heading', { name: '子牛を編集' });
    expect((await screen.findAllByText('この端末に保存済みですが、クラウド同期を保留しています。')).length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(create).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith('7', expect.objectContaining({ birthday: '2026-09-01' }));
  });

  it.each(['free', 'standard', 'pro'] as const)('%sでは利用中のプランに合わせて同期保留を表示する', async plan => {
    vi.spyOn(currentPlan, 'getCurrentFarmProPlanId').mockReturnValue(plan);
    vi.spyOn(calfApi, 'getCalf').mockResolvedValue({
      id: 8, calfNumber: '8101', name: '表示確認', birthday: '2026-09-01', sex: '雌',
      motherName: '', sireName: '', note: '', startWeight: 0, currentWeight: 0, elapsedDays: 0,
      milkAmount: 0, starterAmount: 0, weaningWeight: 0, weaningStarterAmount: 0,
      feedingMethod: '人工哺育', weaningStatus: '離乳前', managementStatus: '育成中',
      cloudSyncPending: true,
    } as any);
    render(
      <MemoryRouter initialEntries={['/calves/8/edit']}>
        <Routes><Route path="/calves/:id/edit" element={<CalfForm mode="edit" />} /></Routes>
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: '子牛を編集' });
    expect(screen.getByLabelText(/名号/)).toHaveValue('表示確認');
    const warnings = screen.queryAllByText('この端末に保存済みですが、クラウド同期を保留しています。');
    expect(warnings.length > 0).toBe(plan !== 'free');
  });

  it.each([
    { name: '耳標未装着', temporaryCalfNumber: undefined, calvingId: 'cv-tagged', expectedName: '' },
    { name: '耳標未装着', temporaryCalfNumber: 'TEMP-old', calvingId: undefined, expectedName: '' },
    { name: '耳標未装着', temporaryCalfNumber: 'TEMP-old', calvingId: 'cv-tagged', expectedName: '' },
    { name: 'はる', temporaryCalfNumber: 'TEMP-old', calvingId: 'cv-tagged', expectedName: 'はる' },
    { name: '9131', temporaryCalfNumber: 'TEMP-old', calvingId: 'cv-tagged', expectedName: '9131' },
    { name: '0', temporaryCalfNumber: 'TEMP-old', calvingId: 'cv-tagged', expectedName: '0' },
    { name: 'TEMP-はる', temporaryCalfNumber: 'TEMP-old', calvingId: 'cv-tagged', expectedName: 'TEMP-はる' },
  ])('正式耳標を維持し、名号は既知の仮表示だけを空欄にする ($name / $temporaryCalfNumber / $calvingId)', async ({ expectedName, ...metadata }) => {
    const original = {
      id: 9, calfNumber: '9131', identificationNumber: '1234567890', ...metadata,
      birthday: '2026-09-01', sex: '雌', motherName: '母A', motherCowId: '100',
      motherCowName: '母A', breedingId: 'b1', sireName: '父A', note: '既存の備考',
      startWeight: 35, currentWeight: 50, elapsedDays: 30, milkAmount: 0, starterAmount: 0,
      feedingMethod: '人工哺育', weaningStatus: '離乳前', managementStatus: '育成中',
    };
    const before = structuredClone(original);
    vi.spyOn(calfApi, 'getCalf').mockResolvedValue(original as any);
    const updateCalf = vi.spyOn(calfApi, 'updateCalf').mockResolvedValue(original as any);
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/calves/9/edit']}>
        <Routes><Route path="/calves/:id/edit" element={<CalfForm mode="edit" />} /></Routes>
      </MemoryRouter>,
    );

    await screen.findByRole('heading', { name: '子牛を編集' });
    expect(screen.getByLabelText(/耳標番号/)).toHaveValue('9131');
    expect(screen.getByLabelText(/個体識別番号/)).toHaveValue('1234567890');
    expect(screen.getByLabelText(/名号/)).toHaveValue(expectedName);
    expect(updateCalf).not.toHaveBeenCalled();
    expect(original).toEqual(before);

    await user.click(screen.getByRole('button', { name: '保存' }));

    expect(updateCalf).toHaveBeenCalledWith('9', expect.objectContaining({
      calfNumber: '9131', identificationNumber: '1234567890', name: expectedName,
      birthday: '2026-09-01', motherCowId: '100', motherCowName: '母A',
      breedingId: 'b1', sireName: '父A', note: '既存の備考',
    }));
    expect(original).toEqual(before);
  });

  it('既存子牛を読み込み、耳標番号と名号を編集して保存できる', async () => {
    vi.spyOn(calfApi, 'getCalf').mockResolvedValue({
      id: 'c1',
      calfNumber: 'TEMP-1',
      temporaryCalfNumber: 'TEMP-1',
      identificationNumber: '',
      name: '耳標未装着',
      birthday: '2026-09-01',
      sex: '雌',
      motherName: '母A',
      motherCowId: '100',
      motherCowName: '母A',
      breedingMethod: '人工授精',
      breedingId: 'b1',
      recipientCowId: '',
      recipientCowName: '',
      geneticMotherCowId: '',
      geneticMotherCowName: '',
      sireName: '父A',
      startWeight: 35,
      currentWeight: 50,
      elapsedDays: 30,
      milkAmount: 0,
      starterAmount: 0,
      feedingMethod: '人工哺育',
      weaningPlannedDate: '',
      weaningDate: '',
      weaningStatus: '離乳前',
      weaningWeight: 0,
      weaningStarterAmount: 0,
      milkEndDate: '',
      managementStatus: '育成中',
      note: '',
      calvingId: 'cv1',
    } as any);
    const updateCalf = vi.spyOn(calfApi, 'updateCalf').mockResolvedValue({ id: 'c1' } as any);
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/calves/c1/edit']}>
        <Routes>
          <Route path="/calves/:id/edit" element={<CalfForm mode="edit" />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByRole('heading', { name: '子牛を編集' });

    expect(screen.getByLabelText(/耳標番号/)).toHaveValue('');
    expect(screen.getByLabelText(/名号/)).toHaveValue('');
    expect(updateCalf).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText(/耳標番号/), '9131');
    const name = screen.getByLabelText(/名号/);
    await user.clear(name);
    await user.type(name, 'さくら');

    await user.click(screen.getByRole('button', { name: '保存' }));

    expect(updateCalf).toHaveBeenCalledWith('c1', expect.objectContaining({
      calfNumber: '9131',
      name: 'さくら',
      birthday: '2026-09-01',
      motherCowId: '100',
      motherCowName: '母A',
      breedingId: 'b1',
      sireName: '父A',
    }));
  });
});

describe('sold history edit', () => {
  afterEach(() => cleanup());
  it('locks sold status and updates the existing calf without creating another', async () => {
    const existing = { id: 8, calfNumber: '8101', name: '訂正前', birthday: '2026-01-01',
      sex: '雌', managementStatus: '販売済み', motherName: '', note: '' };
    vi.spyOn(calfApi, 'getCalf').mockResolvedValue(existing as any);
    const update = vi.spyOn(calfApi, 'updateCalf').mockResolvedValue(existing as any);
    const create = vi.spyOn(calfApi, 'createCalf');
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={['/calves/8/edit?source=sold-history']}>
      <Routes><Route path="/calves/:id/edit" element={<CalfForm mode="edit" />} /></Routes>
    </MemoryRouter>);
    await screen.findByRole('heading', { name: '子牛を編集' });
    expect(screen.getByRole('combobox', { name: /飼養区分/ })).toHaveAttribute('aria-disabled', 'true');
    await user.clear(screen.getByLabelText(/名号/));
    await user.type(screen.getByLabelText(/名号/), '訂正後');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(update).toHaveBeenCalledWith('8', expect.objectContaining({ name: '訂正後', managementStatus: '販売済み' }),
      { preserveSoldStatus: true });
    expect(create).not.toHaveBeenCalled();
  });
});
