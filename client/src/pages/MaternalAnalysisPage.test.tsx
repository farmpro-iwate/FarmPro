import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildMotherRenewalSupport } from '../utils/motherRenewalSupport';
import { MaternalAnalysisPage } from './MaternalAnalysisPage';
import { getMaternalSnapshot } from '../services/maternalAnalysisApi';
import { buildMaternalAnalysis, type MaternalSnapshot } from '../utils/maternalAnalysis';
import { getMarketBenchmarkSnapshot, saveMarketBenchmark } from '../services/marketBenchmarkApi';
import { referenceValues, type SyncableMarket } from '../services/marketBenchmarkSync';
import { planMarketConfirmationSubmission } from '../services/marketConfirmationSync';
import { buildMarketGroups, marketGroupId, type MarketBenchmark } from '../utils/marketComparison';
vi.mock('../services/marketBenchmarkApi', () => ({ getMarketBenchmarkSnapshot: vi.fn(), saveMarketBenchmark: vi.fn() }));
const marketContext = { farmId: 'test-farm', userId: 'test-user', token: 'token', cloudEnabled: false, planId: 'free' };
vi.mock('../services/maternalAnalysisApi', () => ({ getMaternalSnapshot: vi.fn() }));
const fixture: MaternalSnapshot = {
  cattle: [{ id: 1, name: '検証母A', earTag: '0123', sex: '雌' }, { id: 2, name: '検証母B', earTag: '0456', sex: '雌' }],
  calves: [{ id: 10, name: '検証子A', calfNumber: 'TEST-10', motherCowId: '0123', motherName: '検証母A', birthday: '2025-01-01', sex: '去勢', sireName: '検証父A' }],
  calvings: [{ id: 'c1', cowId: '0123', cowName: '検証母A', actualCalvingDate: '2024-01-01' }],
  breedings: [],
  sales: [{ id: 's1', targetType: '子牛', targetNumber: 'TEST-10', birthday: '2025-01-01', status: '販売済み', saleDate: '2025-10-02', shippingDate: '2025-10-01', salePrice: '700000' }],
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-09T03:00:00Z'));
  vi.mocked(getMaternalSnapshot).mockResolvedValue(fixture);
  vi.mocked(getMarketBenchmarkSnapshot).mockResolvedValue({ context: marketContext, references: [], invalidCount: 0 });
  vi.mocked(saveMarketBenchmark).mockImplementation(async input => ({ ...input, id: marketGroupId(input), farmId: marketContext.farmId, revision: 1 }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); });
const open = (entry = '/analysis?scope=mothers') => render(<MemoryRouter initialEntries={[entry]}><MaternalAnalysisPage /></MemoryRouter>);
describe('mother analysis page', () => {
  it.each(['mothers', 'efficiency'])('opens one reproductive view from the existing %s link', async scope => {
    open(`/analysis?scope=${scope}`);
    expect(await screen.findByRole('table', { name: '母牛別の繁殖成績' })).toBeInTheDocument();
    const tabs = within(screen.getByRole('tablist', { name: '分析の対象' }));
    expect(tabs.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['農場全体', '繁殖成績', '産子・出荷・販売成績', '母牛更新・後継牛']);
    expect(screen.getByRole('tab', { name: '繁殖成績' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('tab', { name: '母牛の繁殖成績' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('table', { name: '母牛別の繁殖成績' })).toHaveLength(1);
    expect(screen.getByText('分娩後初回の授精・移植', { selector: 'h3' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '農場全体' }));
    expect(screen.getByRole('table', { name: '農場全体の月別繁殖成績' })).toBeInTheDocument();
  });
  it('shows reproduction comparisons, source history, and the cattle link', async () => {
    open();
    const table = await screen.findByRole('table', { name: '母牛別の繁殖成績' });
    fireEvent.mouseDown(screen.getByRole('combobox', { name: '実績を振り返る年' }));
    fireEvent.click(screen.getByRole('option', { name: '全期間' }));
    expect(within(table).getByText('366日')).toBeInTheDocument();
    expect(within(table).getAllByText(/記録不足/).length).toBeGreaterThan(0);
    fireEvent.click(within(table).getByRole('button', { name: '検証母A（耳標 0123）の詳細' }));
    expect(screen.getByRole('heading', { name: '検証母A（耳標 0123）の記録' })).toBeInTheDocument();
    expect(screen.getByText('検証子A')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '牛台帳を見る' })).toHaveAttribute('href', '/cattle/1');
    expect(screen.getByText('検証父A')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '全期間の分娩履歴' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '全期間の分娩後の経過' })).toBeInTheDocument();
  });
  it('compares shipping age and price, filters by sex, and searches ear tags', async () => {
    open(); await screen.findByRole('table');
    fireEvent.click(screen.getByRole('tab', { name: '産子・出荷・販売成績' }));
    const table = screen.getByRole('table', { name: '母牛別の産子販売成績' });
    expect(within(table).getByText('273日')).toBeInTheDocument();
    expect(within(table).getByText('700,000円')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('combobox', { name: '産子の性別' }));
    fireEvent.click(screen.getByRole('option', { name: '雌' }));
    expect(within(table).queryByText('700,000円')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('母牛を検索'), { target: { value: '0456' } });
    expect(within(table).queryByText('検証母A')).not.toBeInTheDocument();
    expect(within(table).getByText('検証母B')).toBeInTheDocument();
  });
  it('shows the read error and retries via the refresh action', async () => {
    vi.mocked(getMaternalSnapshot).mockRejectedValueOnce(new Error('検証用の読込エラー'));
    open(); expect(await screen.findByText('検証用の読込エラー')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '最新の記録で再集計' }));
    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(screen.queryByText('検証用の読込エラー')).not.toBeInTheDocument();
  });
  it('keeps reproductive history independent of offspring filters and clears a hidden detail selection', async () => {
    open('/analysis?scope=offspring');
    await screen.findByRole('table', { name: '母牛別の産子販売成績' });
    fireEvent.mouseDown(screen.getByRole('combobox', { name: '産子の性別' }));
    fireEvent.click(screen.getByRole('option', { name: '雌' }));
    fireEvent.click(screen.getByRole('tab', { name: '繁殖成績' }));
    const table = screen.getByRole('table', { name: '母牛別の繁殖成績' });
    fireEvent.click(within(table).getByRole('button', { name: '検証母A（耳標 0123）の詳細' }));
    expect(screen.getByText('検証子A')).toBeInTheDocument();
    expect(screen.getByText(/性別：すべて/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('母牛を検索'), { target: { value: '0456' } });
    expect(screen.queryByRole('heading', { name: '検証母A（耳標 0123）の記録' })).not.toBeInTheDocument();
    fireEvent.click(within(table).getByRole('button', { name: '検証母B（耳標 0456）の詳細' }));
    expect(screen.getByRole('heading', { name: '検証母B（耳標 0456）の記録' })).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('combobox', { name: '実績を振り返る年' }));
    fireEvent.click(screen.getByRole('option', { name: '全期間' }));
    expect(screen.queryByRole('heading', { name: '検証母B（耳標 0456）の記録' })).not.toBeInTheDocument();
  });
  it('does not invent values when there are no mother records', async () => {
    vi.mocked(getMaternalSnapshot).mockResolvedValue({ cattle: [], calves: [], calvings: [], breedings: [], sales: [] });
    open(); expect(await screen.findByText(/母牛の台帳記録がまだありません/)).toBeInTheDocument();
    expect(screen.queryByText('0円')).not.toBeInTheDocument();
  });
  it('opens farm-wide analysis independently and switches between table and graph', async () => {
    open('/analysis');
    await screen.findByRole('table', { name: '農場全体の月別繁殖成績' });
    expect(screen.getByRole('tab', { name: '農場全体' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('tab', { name: '販売・出荷成績' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '産子・出荷・販売成績' }));
    fireEvent.mouseDown(screen.getByRole('combobox', { name: '集計期間' }));
    fireEvent.click(screen.getByRole('option', { name: '2025年' }));
    fireEvent.click(screen.getByRole('button', { name: '農場全体の販売・出荷推移（月別・年別）' }));
    const trend = within(screen.getByText('農場全体の販売・出荷推移（月別・年別）').closest('.MuiAccordion-root') as HTMLElement);
    const table = screen.getByRole('table', { name: '農場全体の月別販売出荷成績' });
    const october = within(table).getByText('10月').closest('tr')!;
    expect(within(october).getAllByText('700,000円')).toHaveLength(2);
    expect(within(october).getByText('273日')).toBeInTheDocument();
    fireEvent.click(trend.getByRole('button', { name: 'グラフ' }));
    expect(screen.getByRole('figure', { name: '2025年・月別の子牛販売頭数' })).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'グラフにする指標' }));
    fireEvent.click(screen.getByRole('option', { name: '平均販売価格' }));
    expect(screen.getByRole('figure', { name: '2025年・月別の平均販売価格' })).toBeInTheDocument();
    fireEvent.click(trend.getByRole('button', { name: '一覧表' }));
    expect(trend.getByRole('table', { name: '農場全体の月別販売出荷成績' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('母牛を検索'), { target: { value: '0456' } });
    expect(within(within(trend.getByRole('table', { name: '農場全体の月別販売出荷成績' })).getByText('10月').closest('tr')!).getAllByText('700,000円')).toHaveLength(2);
    fireEvent.mouseDown(screen.getByRole('combobox', { name: '集計期間' }));
    fireEvent.click(screen.getByRole('option', { name: '生涯成績（全期間）' }));
    expect(trend.getByRole('table', { name: '農場全体の年別販売出荷成績' })).toBeInTheDocument();
  });
  it('does not apply mother search filters to the whole farm and supports mother charts', async () => {
    open(); await screen.findByRole('table');
    fireEvent.change(screen.getByLabelText('母牛を検索'), { target: { value: '0456' } });
    fireEvent.click(screen.getByRole('button', { name: 'グラフ' }));
    const chart = screen.getByRole('figure', { name: '母牛別の平均分娩間隔' });
    expect(within(chart).queryByRole('button', { name: /検証母A/ })).not.toBeInTheDocument();
    expect(within(chart).getByRole('button', { name: /検証母B/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '農場全体' }));
    fireEvent.mouseDown(screen.getByRole('combobox', { name: '集計する年（1月〜12月）' }));
    fireEvent.click(screen.getByRole('option', { name: '全期間（年別で比較）' }));
    expect(screen.getByRole('combobox', { name: '集計する年（1月〜12月）' })).toHaveTextContent('全期間（年別で比較）');
    const table = screen.getByRole('table', { name: '農場全体の年別繁殖成績' });
    expect(within(table).getByText('366日')).toBeInTheDocument();
    expect(getMaternalSnapshot).toHaveBeenCalledTimes(1);
  });

  it('shows sale count, priced total, weight, DG and sale market in the existing offspring comparison', async () => {
    vi.mocked(getMaternalSnapshot).mockResolvedValue({
      ...fixture,
      calves: [{ ...fixture.calves[0], sex: '雄', startWeight: 30 }],
      sales: [{ ...fixture.sales[0], sex: '去勢', saleWeight: '304', marketName: '検証家畜市場' }],
    });
    open('/analysis?scope=offspring');
    const table = await screen.findByRole('table', { name: '母牛別の産子販売成績' });
    const mother = within(table).getByText('検証母A').closest('tr')!;
    expect(within(mother).getByText('去勢1頭')).toBeInTheDocument();
    expect(within(mother).getByText('合計：700,000円')).toBeInTheDocument();
    expect(within(mother).getByText('304kg')).toBeInTheDocument();
    const market = await screen.findByRole('region', { name: '市場相場比較' });
    expect(within(market).getByText('販売体重')).toBeInTheDocument();
    expect(within(market).getByText('304kg')).toBeInTheDocument();
    expect(within(mother).getByText('1.00kg/日')).toBeInTheDocument();
    expect(within(mother).getByText('273日')).toBeInTheDocument();
    fireEvent.click(within(mother).getByRole('button', { name: '検証母A（耳標 0123）の詳細' }));
    expect(screen.getByRole('heading', { name: '性別別の産子・販売成績' })).toBeInTheDocument();
    expect(screen.getByText('検証家畜市場')).toBeInTheDocument();
    expect(screen.getByText('去勢 ／ 販売実績 1頭・件')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('combobox', { name: '産子の性別' }));
    fireEvent.click(screen.getByRole('option', { name: '雄' }));
    expect(within(mother).queryByText('304kg')).not.toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('combobox', { name: '産子の性別' }));
    fireEvent.click(screen.getByRole('option', { name: '去勢' }));
    expect(within(mother).getByText('304kg')).toBeInTheDocument();
  });
});

describe('market comparison in mother analysis', () => {
  it('explains local-only market data and retries with verified contract', async () => {
    open('/analysis?scope=offspring');
    expect(await screen.findByText('市場平均：0件（端末内のみ。複数端末同期はStandard / Proプラン）')).toBeVisible();
    vi.mocked(getMarketBenchmarkSnapshot).mockResolvedValueOnce({
      context: {...marketContext, cloudEnabled:true, planId:'standard'}, references:[], invalidCount:0, confirmationSets:[],
    });
    fireEvent.click(screen.getByRole('button',{name:'市場平均の同期を確認する'}));
    expect(await screen.findByText('市場平均：0件（クラウド同期確認済み）')).toBeVisible();
    expect(getMarketBenchmarkSnapshot).toHaveBeenLastCalledWith({includeConfirmations:true,verifySession:true});
    expect(screen.queryByRole('button',{name:'市場平均の同期を確認する'})).not.toBeInTheDocument();
  });
  it('separates received averages from local sale price confirmation', async () => {
    const group = { date:'2025-10-02', market:'検証市場', sex:'去勢' as const };
    const ref: MarketBenchmark = { ...group, id:marketGroupId(group), farmId:marketContext.farmId, revision:1,
      averageYen:650000, taxBasis:'税込', confirmedSaleKeys:[] };
    vi.mocked(getMarketBenchmarkSnapshot).mockResolvedValue({
      context:{...marketContext,cloudEnabled:true,planId:'standard'},references:[ref],invalidCount:0,
    });
    open('/analysis?scope=offspring');
    expect(await screen.findByText('市場平均：1件（クラウド同期確認済み）')).toBeVisible();
    expect(screen.getByText(/価格比較の共有状態は未確認です/)).toBeVisible();
    expect(saveMarketBenchmark).not.toHaveBeenCalled();
  });
  it('shows a shared comparison for a matching sale without copying a device local key or saving a record', async () => {
    const data = {...fixture, sales:[{...fixture.sales[0], sex:'去勢', marketName:'検証市場', syncRecordId:'shared-sales-test'}]};
    vi.mocked(getMaternalSnapshot).mockResolvedValue(data);
    const kids=buildMaternalAnalysis(data,{today:'2026-11-09',basis:'birth',sex:''}).observations.offspring;
    const group=buildMarketGroups(kids)[0];
    const local:SyncableMarket={id:group.id,date:group.date,market:group.market,sex:group.sex,
      farmId:marketContext.farmId,revision:1,averageYen:650000,taxBasis:'税込',confirmedSaleKeys:[group.sales[0].fingerprint]};
    local.marketCloudBase={...referenceValues(local),revision:1};
    const plan=planMarketConfirmationSubmission(local,local,undefined,kids,data.sales,[group.sales[0].fingerprint])!;
    expect(plan.proofs).toHaveLength(1);
    const ref={...local,confirmedSaleKeys:[]};
    vi.mocked(getMarketBenchmarkSnapshot).mockResolvedValue({
      context:{...marketContext,cloudEnabled:true,planId:'standard'},references:[ref],invalidCount:0,
      confirmationSets:[{id:plan.id,referenceRevision:plan.referenceRevision,revision:1,proofs:plan.proofs}],
    });
    open('/analysis?scope=offspring');
    expect(await screen.findByText(/価格比較の確認情報：共有照合済み 1件/)).toBeVisible();
    expect(screen.queryByRole('button',{name:'市場平均の同期を確認する'})).not.toBeInTheDocument();
    const table=screen.getByRole('table',{name:'母牛別の産子販売成績'});
    expect(within(table).getByText('+50,000円（税込）')).toBeVisible();
    expect(ref.confirmedSaleKeys).toEqual([]);
    expect(saveMarketBenchmark).not.toHaveBeenCalled();
  });
  it('displays failures distinctly and leaves the market retry available', async () => {
    vi.mocked(getMarketBenchmarkSnapshot).mockResolvedValue({
      context: {...marketContext, cloudEnabled:true, planId:'standard'}, references:[], invalidCount:0, syncError:'通信確認エラー',
    });
    open('/analysis?scope=offspring');
    expect(await screen.findByText('市場平均の同期を確認できません：通信確認エラー')).toBeVisible();
    const retry=screen.getByRole('button',{name:'市場平均の同期を確認する'});
    expect(retry).toBeEnabled();
    vi.mocked(getMarketBenchmarkSnapshot).mockResolvedValueOnce({context:{...marketContext,cloudEnabled:true,planId:'standard'},references:[],invalidCount:0,confirmationSets:[]});
    fireEvent.click(retry);
    expect(await screen.findByText('市場平均：0件（クラウド同期確認済み）')).toBeVisible();
    expect(screen.queryByRole('button',{name:'市場平均の同期を確認する'})).not.toBeInTheDocument();
  });
  it.each([{syncIssueCount:1},{confirmationSyncError:'共有確認エラー'}])('keeps retry until unresolved cloud states are cleared: %j', async issue=>{
    vi.mocked(getMarketBenchmarkSnapshot).mockResolvedValue({
      context:{...marketContext,cloudEnabled:true,planId:'standard'},references:[],invalidCount:0,confirmationSets:[],...issue,
    });
    open('/analysis?scope=offspring');
    await screen.findByText('syncIssueCount' in issue ? /市場平均の同期に未確認の記録/ : '共有確認エラー');
    expect(screen.getByRole('button',{name:'市場平均の同期を確認する'})).toBeEnabled();
  });
  it('registers weight alone without tax confirmation and immediately displays the market weight difference', async () => {
    vi.mocked(getMaternalSnapshot).mockResolvedValue({ ...fixture, sales: [{ ...fixture.sales[0], sex: '去勢', marketName: '検証市場', saleWeight: '315' }] });
    open('/analysis?scope=offspring');
    fireEvent.click(await screen.findByText('市場平均価格・体重を登録・修正'));
    fireEvent.change(screen.getByLabelText('去勢の平均体重（kg）'), { target: { value: '300.5' } });
    fireEvent.change(screen.getByLabelText('市場全体の平均体重（kg）'), { target: { value: '310' } });
    expect(screen.queryByRole('combobox', { name: '平均価格の税区分' })).not.toBeInTheDocument();
    const button = screen.getByRole('button', { name: '市場平均を保存' });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(await screen.findByText('市場平均を保存しました。比較結果を更新しました。')).toBeVisible();
    expect(saveMarketBenchmark).toHaveBeenCalledWith(expect.objectContaining({ averageWeightKg: 300.5, overallAverageWeightKg: 310, taxBasis: null, confirmedSaleKeys: [] }), null, marketContext);
    const panel = screen.getByRole('region', { name: '市場相場比較' });
    const sale = within(panel).getByRole('article', { name: /検証母A.*検証子A/ });
    expect(within(sale).getByText('315kg')).toBeInTheDocument();
    expect(within(sale).getByText('300.5kg')).toBeInTheDocument();
    expect(within(sale).getByText('+14.5kg')).toBeInTheDocument();
    expect(within(sale).getByText(/市場全体平均体重（参考）：310kg ／ 差 \+5kg/)).toBeInTheDocument();
  });

  it('only compares after explicit confirmation, displays separate same-sex and overall references without requiring a source', async () => {
    vi.mocked(getMaternalSnapshot).mockResolvedValue({ ...fixture, sales: [{ ...fixture.sales[0], sex: '去勢', marketName: '検証市場' }] });
    open('/analysis?scope=offspring');
    const table = await screen.findByRole('table', { name: '母牛別の産子販売成績' });
    fireEvent.click(await screen.findByText('市場平均価格・体重を登録・修正'));
    fireEvent.change(screen.getByLabelText('去勢の平均価格（円）'), { target: { value: '650000' } });
    fireEvent.change(screen.getByLabelText('市場全体の平均価格（円）'), { target: { value: '600000' } });
    fireEvent.mouseDown(screen.getByRole('combobox', { name: '平均価格の税区分' }));
    fireEvent.click(screen.getByRole('option', { name: '税込' }));
    expect(screen.queryByLabelText('出典（資料名など）')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /検証子A/ }));
    expect(screen.getByRole('button', { name: '市場平均を保存' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /同じ税区分であることを確認しました/ }));
    fireEvent.click(screen.getByRole('button', { name: '市場平均を保存' }));
    expect(await within(table).findByText('+50,000円（税込）')).toBeInTheDocument();
    expect(within(table).getByText(/同性別平均比 107.7%/)).toBeInTheDocument();
    expect(within(table).getByText(/全体参考 \+100,000円/)).toBeInTheDocument();
    expect(saveMarketBenchmark).toHaveBeenCalledWith(expect.objectContaining({ averageYen: 650000, overallAverageYen: 600000,
      confirmedSaleKeys: [expect.any(String)], taxBasis: '税込' }), null, marketContext);
    expect(vi.mocked(saveMarketBenchmark).mock.calls[0][0]).not.toHaveProperty('source');
    expect(await screen.findByText('市場平均を保存しました。比較結果を更新しました。')).toBeVisible();
    const panel = screen.getByRole('region', { name: '市場相場比較' });
    const sale = within(panel).getByRole('article', { name: /検証母A.*検証子A/ });
    expect(within(sale).getByText('+50,000円')).toBeInTheDocument();
    expect(within(sale).getByText('販売体重')).toBeInTheDocument();
    expect(within(sale).getByText('記録不足')).toBeInTheDocument();
    expect(within(sale).getByText(/市場開催日：2025\/10\/02/)).toBeInTheDocument();
    fireEvent.click(within(table).getByRole('button', { name: '検証母A（耳標 0123）の詳細' }));
    expect(screen.getByText(/同性別市場平均：650,000円/)).toBeInTheDocument();
    expect(screen.getByText(/市場全体平均（参考）：600,000円/)).toBeInTheDocument();
    expect(screen.queryByText(/出典：/)).not.toBeInTheDocument();
  });
  it('shows the reason on failure, allows retry, and prevents repeated saves while pending', async () => {
    vi.mocked(getMaternalSnapshot).mockResolvedValue({ ...fixture, sales: [{ ...fixture.sales[0], sex: '去勢', marketName: '検証市場' }] });
    vi.mocked(saveMarketBenchmark).mockRejectedValueOnce(new Error('端末への保存が中断されました。'));
    open('/analysis?scope=offspring');
    const table = await screen.findByRole('table', { name: '母牛別の産子販売成績' });
    fireEvent.click(await screen.findByText('市場平均価格・体重を登録・修正'));
    const button = screen.getByRole('button', { name: '市場平均を保存' });
    expect(button).toBeDisabled();
    expect(screen.getByText('平均価格または平均体重を少なくとも一つ入力してください。')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('去勢の平均価格（円）'), { target: { value: '650000' } });
    expect(screen.getByText('平均価格の税区分を選択してください。')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('combobox', { name: '平均価格の税区分' }));
    fireEvent.click(screen.getByRole('option', { name: '税込' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /検証子A/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /同じ税区分であることを確認しました/ }));
    fireEvent.click(button);
    expect(await screen.findByText('市場平均を保存できませんでした。端末への保存が中断されました。')).toBeVisible();
    expect(screen.queryByText('市場平均を保存しました。比較結果を更新しました。')).not.toBeInTheDocument();
    expect(within(table).queryByText('+50,000円（税込）')).not.toBeInTheDocument();
    let finish!: () => void;
    vi.mocked(saveMarketBenchmark).mockImplementationOnce(input => new Promise<MarketBenchmark>(resolve => {
      finish = () => resolve({ ...input, id: marketGroupId(input), farmId: marketContext.farmId, revision: 1 });
    }));
    fireEvent.click(button);
    const pending = screen.getByRole('button', { name: '保存中…' });
    expect(pending).toBeDisabled();
    fireEvent.click(pending);
    expect(saveMarketBenchmark).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('市場平均を保存しました。比較結果を更新しました。')).not.toBeInTheDocument();
    await act(async () => finish());
    expect(await screen.findByText('市場平均を保存しました。比較結果を更新しました。')).toBeVisible();
    expect(within(table).getByText('+50,000円（税込）')).toBeInTheDocument();
    expect(screen.queryByText(/市場平均を保存できませんでした/)).not.toBeInTheDocument();
  });

  it('shows actual sale day and mother per sale and independently filters the market panel', async () => {
    const data: MaternalSnapshot = {
      ...fixture,
      calves: [
        fixture.calves[0],
        { ...fixture.calves[0], id: 11, name: '検証子B', calfNumber: 'TEST-11', motherCowId: '0456', motherName: '検証母B' },
        { ...fixture.calves[0], id: 12, name: '検証子C', calfNumber: 'TEST-12', motherCowId: '0123', motherName: '検証母A' },
      ],
      sales: [
        { ...fixture.sales[0], sex: '去勢', marketName: '検証市場' },
        { ...fixture.sales[0], id: 's2', targetNumber: 'TEST-11', sex: '去勢', marketName: '検証市場', salePrice: '600000' },
        { ...fixture.sales[0], id: 's3', targetNumber: 'TEST-12', sex: '去勢', marketName: '別市場', saleDate: '2025-10-03', salePrice: '800000' },
      ],
    };
    vi.mocked(getMaternalSnapshot).mockResolvedValue(data);
    const groups = buildMarketGroups(buildMaternalAnalysis(data, { today: '2026-11-09' }).observations.offspring);
    expect(groups).toHaveLength(2);
    const references: MarketBenchmark[] = groups.map(group => ({
      id: group.id, date: group.date, market: group.market, sex: group.sex, farmId: marketContext.farmId,
      revision: 1, averageYen: 650000, overallAverageYen: 600000, taxBasis: '税込',
      confirmedSaleKeys: group.sales.map(s => s.fingerprint),
    }));
    vi.mocked(getMarketBenchmarkSnapshot).mockResolvedValue({ context: marketContext, references, invalidCount: 0 });
    open('/analysis?scope=offspring');
    const panel = await screen.findByRole('region', { name: '市場相場比較' });
    const table = screen.getByRole('table', { name: '母牛別の産子販売成績' });
    expect(within(panel).getAllByRole('article')).toHaveLength(3);
    const a = within(panel).getByRole('article', { name: /検証母A.*検証子A/ });
    expect(within(a).getByText(/市場開催日：2025\/10\/02.*検証市場/)).toBeInTheDocument();
    expect(within(a).getByText(/母牛：検証母A（耳標 0123）/)).toBeInTheDocument();
    expect(within(a).getByText('700,000円')).toBeInTheDocument();
    expect(within(a).getByText('650,000円')).toBeInTheDocument();
    expect(within(a).getByText('+50,000円')).toBeInTheDocument();
    fireEvent.mouseDown(within(panel).getByRole('combobox', { name: '市場開催日' }));
    fireEvent.click(screen.getByRole('option', { name: '2025/10/02' }));
    expect(within(panel).getAllByRole('article')).toHaveLength(2);
    expect(within(panel).queryByRole('article', { name: /検証子C/ })).not.toBeInTheDocument();
    expect(within(panel).getAllByText('0円（税込）').length).toBeGreaterThan(0); // same-sex average difference
    fireEvent.mouseDown(within(panel).getByRole('combobox', { name: '比較する母牛' }));
    fireEvent.click(screen.getByRole('option', { name: '検証母B（耳標 0456）' }));
    expect(within(panel).getAllByRole('article')).toHaveLength(1);
    expect(within(panel).getByRole('article', { name: /検証母B.*検証子B/ })).toBeInTheDocument();
    expect(within(panel).getByText('−50,000円（税込）')).toBeInTheDocument();
    expect(within(table).getByText('検証母A')).toBeInTheDocument();
    expect(within(table).getByText('検証母B')).toBeInTheDocument();
    expect(saveMarketBenchmark).not.toHaveBeenCalled();
  });
  it('separates dated ledger totals from imported history and displays a recorded mother when the birth date is missing', async () => {
    vi.mocked(getMaternalSnapshot).mockResolvedValue({
      ...fixture,
      cattle: [{ ...fixture.cattle[0], importedOffspringHistory: [{ birthday: '2023-01-01', salePrice: '500000' }] }, fixture.cattle[1]],
      sales: [fixture.sales[0], { ...fixture.sales[0], id: 'legacy', targetNumber: 'LEGACY-2', birthday: '', motherName: '検証母B', marketName: '', shippingDate: '', sex: '雌', salePrice: '765000' }],
    });
    open('/analysis?scope=offspring');
    const panel = await screen.findByRole('region', { name: '市場相場比較' });
    expect(screen.getByRole('heading', { name: '出荷販売台帳の実績（全期間）' })).toBeInTheDocument();
    expect(screen.getByText(/別枠：表示中の母牛の販売日不明の取込価格 1件（合計 500,000円）/)).toBeInTheDocument();
    expect(screen.getByText('1,465,000円')).toBeInTheDocument();
    const legacy = within(panel).getByRole('article', { name: /検証母B/ });
    expect(within(legacy).getByText('母牛：検証母B（耳標 0456）')).toBeInTheDocument();
    expect(within(legacy).getByText(/未比較：市場名・生年月日/)).toBeInTheDocument();
  });
  it('keeps unmatched mothers in the farm summary without unnecessary warnings or diagnostic accordion', async () => {
    const data: MaternalSnapshot = {
      ...fixture,
      cattle: [...fixture.cattle, { id: 3, name: '検証母A', earTag: '0789', sex: '雌' }],
      calves: [...fixture.calves, { ...fixture.calves[0], id: 11, calfNumber: 'TEST-11', motherCowId: '', motherName: '検証母A' }],
      sales: [fixture.sales[0], { ...fixture.sales[0], id: 'unmatched-shipping', targetNumber: 'AGE-271', motherName: '未登録の母牛', shippingDate: '2025-09-29' }],
    };
    const diagnostics = buildMaternalAnalysis(data, { today: '2026-11-09' }).issues;
    expect(diagnostics.some(issue => issue.includes('母牛を一意に照合できない子牛'))).toBe(true);
    expect(diagnostics.some(issue => issue.includes('母牛や産子台帳を照合できない子牛販売'))).toBe(true);
    vi.mocked(getMaternalSnapshot).mockResolvedValue(data);
    open('/analysis?scope=offspring');
    const mothers = await screen.findByRole('table', { name: '母牛別の産子販売成績' });
    expect(screen.getByText('2頭（出荷日 2頭・販売日 0頭）')).toBeInTheDocument();
    expect(screen.getByText('272日')).toBeInTheDocument();
    expect(within(mothers).getByText('273日')).toBeInTheDocument();
    expect(screen.queryByText(/出荷・販売日齢の集計明細/)).not.toBeInTheDocument();
    expect(screen.queryByText(/確認が必要な記録/)).not.toBeInTheDocument();
  });
  it('retains warnings for duplicate completed sales', async () => {
    vi.mocked(getMaternalSnapshot).mockResolvedValue({
      ...fixture,
      sales: [fixture.sales[0], { ...fixture.sales[0], id: 'duplicate-sale' }],
    });
    open('/analysis?scope=offspring');
    await screen.findByRole('table', { name: '母牛別の産子販売成績' });
    const summary = screen.getByText('確認が必要な記録（1項目）');
    fireEvent.click(summary);
    expect(screen.getByText(/同じ産子に複数の完了済み出荷販売記録/)).toBeInTheDocument();
  });
  it('calculates 285 days from the sale when shipping is blank in the summary and mother table', async () => {
    vi.setSystemTime(new Date('2026-12-18T03:00:00Z'));
    vi.mocked(getMaternalSnapshot).mockResolvedValue({
      ...fixture, calves: [{ ...fixture.calves[0], birthday: '2026-02-06' }],
      sales: [{ ...fixture.sales[0], birthday: '2026-02-06', shippingDate: '', saleDate: '2026-11-18' }],
    });
    open('/analysis?scope=offspring');
    const mothers = await screen.findByRole('table', { name: '母牛別の産子販売成績' });
    expect(screen.getByText('1頭（出荷日 0頭・販売日 1頭）')).toBeInTheDocument();
    expect(within(mothers).getByText('285日')).toBeInTheDocument();
    expect(screen.queryByText(/出荷・販売日齢の集計明細/)).not.toBeInTheDocument();
  });
  it('includes legacy completed calf sales even when the mother is not matched, without inventing comparisons', async () => {
    const data: MaternalSnapshot = {
      ...fixture,
      sales: [
        { ...fixture.sales[0], sex: '去勢', marketName: '検証市場' },
        { ...fixture.sales[0], id: 'legacy', targetNumber: 'LEGACY-1', targetName: '', birthday: '', motherName: '', saleDate: '2025-09-17', salePrice: '765000', saleWeight: '312.5', sex: '', marketName: '' },
        { ...fixture.sales[0], id: 'adult', targetType: '成牛', targetNumber: 'ADULT-1', saleDate: '2025-08-20' },
        { ...fixture.sales[0], id: 'planned', status: '出荷予定', targetNumber: 'PLAN-1', saleDate: '2025-07-16' },
      ],
    };
    vi.mocked(getMaternalSnapshot).mockResolvedValue(data);
    open('/analysis?scope=offspring');
    const panel = await screen.findByRole('region', { name: '市場相場比較' });
    expect(within(panel).getAllByRole('article')).toHaveLength(2);
    fireEvent.mouseDown(within(panel).getByRole('combobox', { name: '市場開催日' }));
    expect(screen.getByRole('option', { name: '2025/10/02' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: '2025/08/20' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: '2025/07/16' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: '2025/09/17' }));
    const legacy = within(panel).getByRole('article', { name: /母牛未照合/ });
    expect(within(legacy).getByText(/母牛：未照合/)).toBeInTheDocument();
    expect(within(legacy).getByText(/LEGACY-1/)).toBeInTheDocument();
    expect(within(legacy).getByText('765,000円')).toBeInTheDocument();
    expect(within(legacy).getByText('312.5kg')).toBeInTheDocument();
    expect(within(legacy).getAllByText('未比較')).toHaveLength(3);
    expect(within(panel).getAllByText('比較済み 0頭 / 1頭')).toHaveLength(2);
    fireEvent.mouseDown(within(panel).getByRole('combobox', { name: '比較する母牛' }));
    expect(screen.getByRole('option', { name: '母牛未照合' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: '母牛未照合' }));
    expect(within(panel).getAllByRole('article')).toHaveLength(1);
    expect(saveMarketBenchmark).not.toHaveBeenCalled();
  });
});

describe('offspring performance period selector', () => {
  it('switches the summary, mother table and market details together without changing the registered market data', async () => {
    const data: MaternalSnapshot = {
      ...fixture,
      calves: [
        {...fixture.calves[0], birthday:'2022-01-01'},
        {...fixture.calves[0], id:11, calfNumber:'PERIOD-11', birthday:'2023-01-01'},
        {...fixture.calves[0], id:12, calfNumber:'PERIOD-12', birthday:'2024-01-01'},
        {...fixture.calves[0], id:13, calfNumber:'PERIOD-13', birthday:'2025-01-01'},
      ],
      calvings: [],
      sales: [2022,2023,2024,2025].map((year,index) => ({...fixture.sales[0], id:'period-'+year,
        targetNumber:index === 0 ? 'TEST-10' : 'PERIOD-'+(10+index), birthday:year+'-01-01',
        shippingDate:year+'-10-01',saleDate:year+'-10-02',salePrice:String((index+1)*100000)})),
    };
    vi.mocked(getMaternalSnapshot).mockResolvedValue(data);
    open('/analysis?scope=offspring');
    const market = await screen.findByRole('region', {name:'市場相場比較'});
    const mothers = screen.getByRole('table', {name:'母牛別の産子販売成績'});
    expect(within(mothers).getByText('250,000円')).toBeInTheDocument();
    expect(within(market).getAllByRole('article')).toHaveLength(4);
    fireEvent.mouseDown(screen.getByRole('combobox', {name:'集計期間'}));
    fireEvent.click(screen.getByRole('option', {name:'直近3産'}));
    expect(screen.getByRole('heading', {name:'出荷販売台帳の実績（直近3産）'})).toBeInTheDocument();
    expect(within(mothers).getByText('300,000円')).toBeInTheDocument();
    expect(within(market).getAllByRole('article')).toHaveLength(3);
    fireEvent.mouseDown(screen.getByRole('combobox', {name:'集計期間'}));
    fireEvent.click(screen.getByRole('option', {name:'2024年'}));
    expect(screen.getByRole('heading', {name:'出荷販売台帳の実績（2024年）'})).toBeInTheDocument();
    expect(within(market).getAllByRole('article')).toHaveLength(1);
    expect(within(market).getByText(/PERIOD-12/)).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('combobox', {name:'集計期間'}));
    fireEvent.click(screen.getByRole('option', {name:'生涯成績（全期間）'}));
    expect(within(market).getAllByRole('article')).toHaveLength(4);
    expect(saveMarketBenchmark).not.toHaveBeenCalled();
  });
});

const renewalFixture: MaternalSnapshot = {
  ...fixture,
  cattle: [
    {...fixture.cattle[0], stage: '繁殖牛'},
    {...fixture.cattle[1], stage: '繁殖牛'},
    {id: 3, name:'販売牛', earTag:'0555', sex:'雌', stage:'繁殖牛'},
    {id: 4, name:'検証育成', earTag:'0666', sex:'雌', stage:'育成牛', birthday:'2026-01-01'},
    {id: 5, name:'死亡牛', earTag:'0777', sex:'雌', managementStatus:'死亡・その他'},
  ],
  calves: [
    ...fixture.calves,
    {id: 11, name:'候補雌', calfNumber:'C11', sex:'雌', birthday:'2026-01-01', motherCowId:'0123', motherName:'検証母A', currentWeight:220, managementStatus:'繁殖候補として留保'},
    {id: 12, name:'販売子牛', calfNumber:'C12', sex:'雌', birthday:'2026-01-01'},
    {id: 13, name:'雄子牛', calfNumber:'C13', sex:'雄', birthday:'2026-01-01'},
    {id: 14, name:'旧状態のみ販売', calfNumber:'C14', sex:'雌', birthday:'2026-01-01', managementStatus:'販売済み'},
    {id: 15, name:'移行子牛', calfNumber:'0666', sex:'雌', birthday:'2026-01-01'},
    {id: 16, name:'ET雌', calfNumber:'C16', sex:'雌', birthday:'2026-02-01', breedingMethod:'受精卵移植', geneticMotherCowId:'0123', geneticMotherCowName:'検証母A', recipientCowId:'0456', recipientCowName:'検証母B'},
  ],
  sales: [...fixture.sales,
    {id:'s2', targetType:'子牛', targetNumber:'C12', calfId:11, status:'販売済み', saleDate:'2026-09-01', birthday:'2026-01-01'},
    {id:'s3', targetType:'成牛', targetNumber:'0555', status:'販売済み', saleDate:'2026-05-01'},
  ],
};
describe('renewal decision support (read only)', () => {
  it('keeps resident females, excludes confirmed sales and inactive cattle, and separates ET ancestry without editing data', () => {
    const before = JSON.stringify(renewalFixture);
    const today = '2026-11-09';
    const analysis = buildMaternalAnalysis(renewalFixture, {today, basis:'birth'});
    const result = buildMotherRenewalSupport(renewalFixture, analysis, today);
    expect(result.mothers.map(m=>m.id)).toEqual(['1','2']);
    expect(result.candidates.map(c=>c.key).sort()).toEqual(['calf:11','calf:14','calf:16','cattle:4']);
    const calf = result.candidates.find(c=>c.key==='calf:11')!;
    expect(calf.weight).toBe(220);
    expect(calf.geneticDam).toBe('検証母A（耳標 0123）');
    expect(calf.geneticDamSales?.averagePrice).toBe(700000);
    expect(result.candidates.find(c=>c.key==='calf:14')?.status).toBe('育成中');
    const et = result.candidates.find(c=>c.key==='calf:16')!;
    expect(et.geneticDam).toBe('検証母A（耳標 0123）');
    expect(et.birthDam).toBe('検証母B（耳標 0456）');
    expect(JSON.stringify(renewalFixture)).toBe(before);
  });
  it('opens the renewal tab and switches to candidate evidence without saving', async () => {
    vi.mocked(getMaternalSnapshot).mockResolvedValue(renewalFixture);
    open('/analysis?scope=renewal');
    const region = await screen.findByRole('region', {name:'母牛更新・後継牛選定'});
    expect(screen.getByRole('tab', {name:'母牛更新・後継牛'})).toHaveAttribute('aria-selected','true');
    expect(within(region).getByText('検証母A（耳標 0123）')).toBeInTheDocument();
    expect(within(region).queryByText(/販売牛（/)).not.toBeInTheDocument();
    fireEvent.click(within(region).getByRole('button',{name:'後継牛の検討（4頭）'}));
    expect(within(region).getByText('候補雌（耳標 C11）')).toBeInTheDocument();
    expect(within(region).getByText('220kg')).toBeInTheDocument();
    expect(within(region).getByText('分娩母：検証母B（耳標 0456）')).toBeInTheDocument();
    expect(within(region).queryByText(/販売子牛（/)).not.toBeInTheDocument();
    fireEvent.change(within(region).getByLabelText('名号・耳標番号で検索'), {target:{value:'C11'}});
    expect(within(region).getAllByRole('link')).toHaveLength(1);
    expect(within(region).getByRole('link',{name:'子牛カルテ'})).toHaveAttribute('href','/calves/11');
    expect(saveMarketBenchmark).not.toHaveBeenCalled();
  });
});
