import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { CattleList } from './CattleList';

const fixture = vi.hoisted(() => ({
  plan: 'free' as 'free' | 'standard',
  cattle: [] as Array<{ id: number; name: string; earTag: string; sex: string; stage: string; birthday: string }>,
}));

vi.mock('../plans/current-plan', () => ({
  getCurrentFarmProPlanId: () => fixture.plan,
}));
vi.mock('../services/api', () => ({
  getCattleList: async () => fixture.cattle,
  pullNewerCattleRecordsFromCloud: async () => undefined,
  deleteCattle: vi.fn(),
}));
vi.mock('../services/cattlePlanSnapshot', () => ({
  getCattlePlanSnapshot: async () => ({
    breedings: [], calvings: [], sales: [], cycleDays: 21,
    postCalvingHeatDays: 35, unavailable: [],
  }),
}));
vi.mock('../services/animalRecordSyncSafety', () => ({
  ANIMAL_SYNC_STATUS_EVENT: 'test:animal-sync-status',
  getAnimalSyncContext: () => ({
    farmId: 'fixture-cattle-list', userId: 'fixture-user', token: null,
    cloudEnabled: false, planId: fixture.plan,
  }),
  assertAnimalSyncContext: () => undefined,
}));
vi.mock('../components/CattleBreedingPlanItems', () => ({
  CattleBreedingPlanItems: () => null,
}));
vi.mock('../services/singleCattleCloudRetry', () => ({
  previewSingleCattleCloudRetry: vi.fn(), retrySingleCattleCloudUpload: vi.fn(),
}));

function makeCattle(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1, name: `架空の牛${i + 1}`, earTag: `TEST-${i + 1}`,
    sex: '雌', stage: '繁殖牛', birthday: '2021-01-01',
  }));
}

beforeEach(() => {
  fixture.plan = 'free';
  fixture.cattle = [];
});
afterEach(cleanup);

function mountList() {
  return render(<MemoryRouter initialEntries={['/cattle']}><CattleList /></MemoryRouter>);
}

describe('real breeding cattle list Free limit notice', () => {
  it('does not render the notice above the list for nine breeding females', async () => {
    fixture.cattle = makeCattle(9);
    mountList();
    await screen.findByText('表示：9件 / 全9件');
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('renders exactly one notice before the cattle table for ten breeding females', async () => {
    fixture.cattle = makeCattle(10);
    const view = mountList();
    const note = await screen.findByRole('note');
    expect(note).toHaveTextContent('11頭目も管理したい方へ。Standardなら繁殖雌牛50頭まで登録できます。');
    expect(screen.getByRole('link', { name: '［Standardを見る］' })).toHaveAttribute('href', '/paid-plan?plan=standard');
    expect(view.container.querySelectorAll('[role="note"]')).toHaveLength(1);
    const table = screen.getByRole('table');
    expect(Boolean(note.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  });

  it('does not render when nine breeding females and one growing heifer exist', async () => {
    fixture.cattle = [...makeCattle(9), { ...makeCattle(1)[0], id: 99, earTag: 'GROW-99', name: '架空の育成雌牛', stage: '育成牛' }];
    mountList();
    await screen.findByText('表示：9件 / 全9件');
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('never renders for Standard even if exactly ten breeding females exist', async () => {
    fixture.plan = 'standard';
    fixture.cattle = makeCattle(10);
    mountList();
    await screen.findByText('表示：10件 / 全10件');
    expect(screen.queryByRole('note')).toBeNull();
  });
});
