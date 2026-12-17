import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BreedingList } from './BreedingList';
import * as breedingApi from '../services/breedingApi';
import * as settingsApi from '../services/settingsApi';
import type { Breeding } from '../types/breeding';

const breeding = { id: 'fixture-breeding', cowEarTag: 'FIXTURE-COW', cowName: '試験牛',
  breedingMethod: '種付', breedingStatus: '種付実施', heatDate: '2026-11-01', inseminationDate: '2026-11-02',
  bullName: '', inseminatorName: '', nextHeatExpectedDate: '', pregnancyCheckExpectedDate: '',
  pregnancyCheckDate: '', pregnancyResult: '未鑑定', expectedCalvingDate: '', note: '元のメモ' } as Breeding;

beforeEach(() => {
  vi.spyOn(breedingApi, 'getBreedingList').mockResolvedValue([breeding]);
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('shows a deletion conflict and the retained latest record, then allows a deliberate retry', async () => {
  let rejectDeletion!: (error: Error) => void;
  const remove = vi.spyOn(breedingApi, 'deleteBreeding').mockReturnValue(new Promise((_resolve, reject) => { rejectDeletion = reject; }));
  const user = userEvent.setup();
  render(<MemoryRouter><BreedingList /></MemoryRouter>);
  await user.dblClick(await screen.findByRole('button', { name: '削除' }));
  expect(remove).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: '削除' })).toBeDisabled();
  vi.mocked(breedingApi.getBreedingList).mockResolvedValue([{ ...breeding, note: '別タブの新しい内容' }]);
  await act(async () => { rejectDeletion(new Error('繁殖記録が変更されたため、削除を中止しました。')); });
  expect(await screen.findByText('繁殖記録が変更されたため、削除を中止しました。')).toBeInTheDocument();
  expect(await screen.findByText('別タブの新しい内容', { exact: false })).toBeInTheDocument();
  expect(screen.getByText('表示：1件 / 全1件')).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('button', { name: '削除' })).toBeEnabled());
  remove.mockResolvedValue();
  vi.mocked(breedingApi.getBreedingList).mockResolvedValue([]);
  await user.click(screen.getByRole('button', { name: '削除' }));
  expect(await screen.findByText('表示：0件 / 全0件')).toBeInTheDocument();
  expect(screen.queryByText('繁殖記録が変更されたため、削除を中止しました。')).not.toBeInTheDocument();
});

it('retains the visible record when both deletion and its following refresh fail', async () => {
  vi.spyOn(breedingApi, 'deleteBreeding').mockRejectedValue(new TypeError('fixture: offline'));
  const user = userEvent.setup();
  render(<MemoryRouter><BreedingList /></MemoryRouter>);
  await screen.findByRole('button', { name: '削除' });
  vi.mocked(breedingApi.getBreedingList).mockRejectedValue(new TypeError('fixture: refresh unavailable'));
  await user.click(screen.getByRole('button', { name: '削除' }));
  expect(await screen.findByText('繁殖記録の削除を確認できませんでした。通信状態を確認して、もう一度お試しください。')).toBeInTheDocument();
  expect(screen.getByText('表示：1件 / 全1件')).toBeInTheDocument();
  expect(screen.getByText('元のメモ', { exact: false })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '削除' })).toBeEnabled();
});

const heatOnly = { ...breeding, id: 'heat-only', cowName: '発情のみの試験牛',
  breedingStatus: '発情確認', breedingMethod: '未選択', heatDate: '2025-01-03',
  inseminationDate: '', nextHeatExpectedDate: '', note: '' };

it('shows heat-only records as confirmed heat with saved and calculated dates, not an unperformed service', async () => {
  const rows: Breeding[] = [
    { ...heatOnly, id: 'stored', cowName: '保存予定の牛', nextHeatExpectedDate: '2025-01-25' },
    { ...heatOnly, id: 'calculated', cowName: '計算予定の牛' },
    breeding,
  ];
  const before = JSON.stringify(rows);
  vi.mocked(breedingApi.getBreedingList).mockResolvedValue(rows);
  vi.spyOn(settingsApi, 'getFarmSettingsForPageOpen').mockResolvedValue({ estrousCycleDays: 23 } as any);
  const user = userEvent.setup();
  render(<MemoryRouter><BreedingList /></MemoryRouter>);
  expect(await screen.findByText('表示：3件 / 全3件')).toBeInTheDocument();
  expect(await screen.findByText('2025-01-25（保存済み）', { exact: false })).toBeInTheDocument();
  expect(screen.getByText('2025-01-26（計算予定日）', { exact: false })).toBeInTheDocument();
  expect(screen.getAllByText('発情確認')).toHaveLength(2);
  expect(screen.getByText('妊娠鑑定待ち')).toBeInTheDocument();
  expect(screen.queryByText('種付実施')).not.toBeInTheDocument();
  expect(screen.queryByText('実施日が未登録です')).not.toBeInTheDocument();
  expect(screen.getAllByText('発情のみ', { exact: false })).toHaveLength(2);
  await user.click(screen.getByRole('button', { name: '検索・絞り込み' }));
  await user.click(screen.getByRole('combobox', { name: '現在の段階' }));
  await user.click(screen.getByRole('option', { name: '発情確認' }));
  expect(await screen.findByText('表示：2件 / 全3件')).toBeInTheDocument();
  expect(screen.queryByText('妊娠鑑定待ち')).not.toBeInTheDocument();
  expect(JSON.stringify(rows)).toBe(before);
});

it('preserves a saved date and does not guess a cycle when settings cannot be loaded', async () => {
  vi.mocked(breedingApi.getBreedingList).mockResolvedValue([
    { ...heatOnly, id: 'stored', nextHeatExpectedDate: '2025-01-25' },
    { ...heatOnly, id: 'unplanned' },
  ]);
  vi.spyOn(settingsApi, 'getFarmSettingsForPageOpen').mockRejectedValue(new Error('settings unavailable'));
  render(<MemoryRouter><BreedingList /></MemoryRouter>);
  expect(await screen.findByText('2025-01-25（保存済み）', { exact: false })).toBeInTheDocument();
  expect(screen.getByText('発情周期の設定を確認できないため、次回発情予定日を計算できません。')).toBeInTheDocument();
  expect(screen.queryByText(/計算予定日/)).not.toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: '削除' })).toHaveLength(2);
});
