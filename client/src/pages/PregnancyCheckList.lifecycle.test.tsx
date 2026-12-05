import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PregnancyCheckList } from './PregnancyCheckList';

const fixture = vi.hoisted(() => ({ cattle: [] as any[], breedings: [] as any[], calvings: [] as any[] }));
vi.mock('../services/api', () => ({ getCattleList: async () => fixture.cattle }));
vi.mock('../services/breedingApi', () => ({ getBreedingList: async () => fixture.breedings }));
vi.mock('../storage/repository', () => ({ getAllRecords: async () => fixture.calvings }));
afterEach(() => { cleanup(); fixture.calvings = []; });

describe('妊娠鑑定一覧の死亡・廃用', () => {
  it('死亡・廃用の未鑑定記録を要対応頭数から外し、過去の記録と修正導線は残す', async () => {
    fixture.cattle = [
      { id: 1, earTag: '0001', lifecycle: { version: 1, death: { date: '2020-01-01' } } },
      { id: 2, earTag: '0002', lifecycle: { version: 1, culling: { date: '2020-01-01', route: 'fattening' } } },
      { id: 3, earTag: '0003' },
    ];
    fixture.breedings = [1, 2, 3].map(id => ({ id, cowEarTag: `000${id}`, cowName: `試験牛${id}`, breedingMethod: 'AI',
      pregnancyCheckExpectedDate: '2020-01-02', pregnancyResult: '未鑑定' }));
    render(<MemoryRouter><PregnancyCheckList /></MemoryRouter>);
    await screen.findAllByText('繁殖終了');
    const title = screen.getByText('期限切れ', { selector: 'p' });
    expect(within(title.parentElement!).getByText('1件')).toBeInTheDocument();
    expect(screen.getAllByText(/試験牛1/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/試験牛2/).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('link', { name: '妊娠鑑定を入力' })).toHaveLength(1);
    expect(screen.getAllByRole('link', { name: '鑑定内容を見る・修正' })).toHaveLength(2);
  });

  it('分娩IDが連携した周期だけを隠し、同じ母牛の次の周期を残す', async () => {
    fixture.cattle = [{ id: 1, earTag: '0476' }];
    fixture.breedings = [
      { id: 'old', cowEarTag: '0476', cowName: 'なおこ', breedingMethod: '種付',
        breedingStatus: '受胎', pregnancyCheckDate: '2026-01-01', pregnancyResult: '受胎' },
      { id: 'next', cowEarTag: '0476', cowName: 'なおこ', breedingMethod: '種付',
        pregnancyCheckExpectedDate: '2026-12-20', pregnancyResult: '未鑑定' },
    ];
    fixture.calvings = [{ id: 'calving-old', breedingId: 'old' }];
    render(<MemoryRouter><PregnancyCheckList /></MemoryRouter>);
    await screen.findAllByRole('link', { name: '妊娠鑑定を入力' });
    expect(screen.queryByRole('link', { name: '鑑定内容を見る・修正' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: '妊娠鑑定を入力' })).toHaveLength(1);
  });

  it('削除済みの分娩記録は一覧の非表示に使わない', async () => {
    fixture.cattle = [{ id: 1, earTag: '0476' }];
    fixture.breedings = [{
      id: 'old', cowEarTag: '0476', cowName: 'なおこ',
      breedingMethod: '種付', pregnancyCheckDate: '2026-01-01',
      pregnancyResult: '受胎', breedingStatus: '受胎',
    }];
    fixture.calvings = [{ id: 'deleted-calving', breedingId: 'old', deletedAt: '2026-12-01T00:00:00Z' }];
    render(<MemoryRouter><PregnancyCheckList /></MemoryRouter>);
    await screen.findByRole('link', { name: '鑑定内容を見る・修正' });
    expect(screen.getAllByRole('link', { name: '鑑定内容を見る・修正' })).toHaveLength(1);
  });

  it('古い分娩IDが残るだけで削除済み分娩なら一覧に残す', async () => {
    fixture.cattle = [{ id: 1, earTag: '0476' }];
    fixture.breedings = [{ id: 'cycle-old', cowEarTag: '0476', cowName: 'なおこ',
      breedingStatus: '受胎', calvingId: 'deleted-calving',
      pregnancyCheckDate: '2026-01-01', pregnancyResult: '受胎' }];
    fixture.calvings = [{ id: 'deleted-calving', breedingId: 'cycle-old', deletedAt: '2026-12-01T00:00:00Z' }];
    render(<MemoryRouter><PregnancyCheckList /></MemoryRouter>);
    await screen.findByRole('link', { name: '鑑定内容を見る・修正' });
    expect(screen.getAllByRole('link', { name: '鑑定内容を見る・修正' })).toHaveLength(1);
  });

  it('牛名が一致しても分娩IDが他の繁殖周期を指すなら一覧から隠さない', async () => {
    fixture.cattle = [{ id: 1, earTag: '0476' }];
    fixture.breedings = [{
      id: 'new-cycle', cowEarTag: '0476', cowName: 'なおこ',
      pregnancyCheckExpectedDate: '2026-12-20', pregnancyResult: '未鑑定',
    }];
    fixture.calvings = [{ id: 'calving-old', breedingId: 'different-cycle', cowName: 'なおこ' }];
    render(<MemoryRouter><PregnancyCheckList /></MemoryRouter>);
    await screen.findByRole('link', { name: '妊娠鑑定を入力' });
    expect(screen.getAllByRole('link', { name: '妊娠鑑定を入力' })).toHaveLength(1);
  });

  it('DB5に近い11件の表示対象から分娩済み1件だけを除外し、元の記録を変更しない', async () => {
    fixture.cattle = Array.from({ length: 11 }, (_, i) => ({
      id: i + 1, earTag: String(i + 1).padStart(4, '0'),
    }));
    fixture.breedings = Array.from({ length: 11 }, (_, i) => ({
      id: `cycle-${i + 1}`, cowEarTag: String(i + 1).padStart(4, '0'),
      cowName: `模擬牛${i + 1}`, breedingMethod: '種付',
      breedingStatus: '受胎', pregnancyCheckDate: '2026-03-01',
      pregnancyResult: '受胎',
    }));
    // Reverse-only calving link reproduces a known legacy inconsistency.
    fixture.calvings = [{ id: 'calving-existing', breedingId: 'cycle-1' }];
    const before = JSON.stringify(fixture.breedings);

    render(<MemoryRouter><PregnancyCheckList /></MemoryRouter>);
    const editLinks = await screen.findAllByRole('link', { name: '鑑定内容を見る・修正' });
    expect(editLinks).toHaveLength(10);
    expect(screen.queryByText(/・模擬牛1$/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/・模擬牛2$/).length).toBeGreaterThan(0);
    expect(fixture.breedings).toHaveLength(11);
    expect(JSON.stringify(fixture.breedings)).toBe(before);
    expect(fixture.calvings).toHaveLength(1);
  });

  it('名前だけが同じ牛を死亡・廃用と推測して予定停止しない', async () => {
    fixture.cattle = [{ id: 1, earTag: '0001', name: '同名', lifecycle: { version: 1, death: { date: '2020-01-01' } } }];
    fixture.breedings = [{ id: 'b1', cowName: '同名', cowEarTag: '', pregnancyCheckExpectedDate: '2020-01-02', pregnancyResult: '未鑑定' }];
    render(<MemoryRouter><PregnancyCheckList /></MemoryRouter>);
    await screen.findAllByText(/同名/);
    expect(screen.queryByText('繁殖終了')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '妊娠鑑定を入力' })).toBeInTheDocument();
  });
});
