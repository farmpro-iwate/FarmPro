import {appendPregnancyRecheck,restorePreviousPregnancyCheck} from '../../../server/src/shared/pregnancyCheckHistory';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearStore, getAllRecords, saveRecordPreservingTimestamps } from '../storage/repository';
import { createBreeding, getBreedingSyncContext, updateBreeding } from './breedingApi';
import type { BreedingInput } from '../types/breeding';
import { createExpense, expenseSyncContext, updateExpense, type ExpenseRecord } from './expensesApi';

const freePlanFixture = vi.hoisted(() => ({ token: '', plan: 'free' as 'free' | 'standard' | 'pro' }));

vi.mock('./authClient', () => ({
  getAuthToken: () => freePlanFixture.token,
  getStoredAuthUser: () => ({ id: 'fixture-et-expense-user', farmId: 'fixture-et-expense-farm' }),
}));
vi.mock('../plans/current-plan', () => ({ getCurrentFarmProPlanId: () => freePlanFixture.plan }));

const input = (changes: Partial<BreedingInput> = {}): BreedingInput => ({
  cowEarTag: 'TEST-001', cowName: 'テスト牛', heatDate: '2026-10-01',
  breedingMethod: '受精卵移植', breedingStatus: '移植実施',
  transferDate: '2026-10-08', transferPlannedDate: '', transferCancelReason: '',
  embryoCost: '30000', transferProcedureCost: '10000', transferOtherCost: '',
  transferCost: '', inseminationDate: '', bullName: '', inseminatorName: '',
  embryoNumber: '', collectionDate: '', embryoType: '', donorCowName: '',
  donorCowEarTag: '', embryoSireName: '', embryoGrade: '', strawNumber: '',
  supplierName: '', transferTechnician: '', nextHeatExpectedDate: '',
  pregnancyCheckExpectedDate: '', pregnancyCheckDate: '', pregnancyResult: '',
  recheckExpectedDate: '', expectedCalvingDate: '', note: '', ...changes,
});

async function expensesByDetail() {
  return new Map((await getAllRecords<ExpenseRecord>('expenses')).map(record => [record.sourceDetail, record]));
}

beforeEach(async () => {
  freePlanFixture.token = '';
  freePlanFixture.plan = 'free';
  window.localStorage.clear();
  window.sessionStorage.clear();
  for (const store of ['breedings', 'expenses', 'metadata', 'masters'] as const) await clearStore(store);
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Free fixture must not use the network'); }));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('ET費用と経費同期の回帰テスト', () => {
  it('新規ETの移植料と受精卵代を別々に同期する', async () => {
    const saved = await createBreeding(input());
    const expenses = await expensesByDetail();
    expect(expenses.get('embryo')).toMatchObject({ amount: '30000', sourceType: 'breeding', sourceId: String(saved.id) });
    expect(expenses.get('transfer-procedure')?.amount).toBe('10000');
    expect(expenses.has('transfer')).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('同じ記録の編集では同じ費用区分を更新する', async () => {
    const saved = await createBreeding(input());
    const before = await expensesByDetail();
    await updateBreeding(saved.id, input({ embryoCost: '32000' }));
    const expenses = await expensesByDetail();
    expect(expenses.size).toBe(2);
    expect(expenses.get('embryo')).toMatchObject({ id: before.get('embryo')!.id, amount: '32000' });
    expect(expenses.get('transfer-procedure')!.id).toBe(before.get('transfer-procedure')!.id);
  });
  it('旧ET費と新内訳が混在する記録を保存前に拒否する', async () => {
    await expect(createBreeding(input({ transferCost: '11000' }))).rejects.toThrow('旧ET費');
    expect(await getAllRecords('breedings')).toEqual([]);
    expect(await getAllRecords('expenses')).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('旧ET費だけの記録は従来の経費として扱う', async () => {
    await createBreeding(input({ transferCost: '11000', embryoCost: '', transferProcedureCost: '' }));
    const expenses = await expensesByDetail();
    expect(expenses.get('transfer')?.amount).toBe('11000');
    expect(expenses.has('embryo')).toBe(false);
  });
});

describe('Freeと有料プランのクラウド境界', () => {
  it('Freeの保存は通信不要で、Standard/Proの同期機能は無効にならない', () => {
    freePlanFixture.token = 'fixture-plan-token';
    expect(getBreedingSyncContext()).toMatchObject({ planId: 'free', cloudEnabled: false });
    expect(expenseSyncContext()).toMatchObject({ token: 'fixture-plan-token', cloudEnabled: false });
    for (const plan of ['standard', 'pro'] as const) {
      freePlanFixture.plan = plan;
      expect(getBreedingSyncContext()).toMatchObject({ planId: plan, cloudEnabled: true });
      expect(expenseSyncContext()).toMatchObject({ token: 'fixture-plan-token', cloudEnabled: true });
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});


describe('Standard・Proの経費クラウド送信境界（通信モック）', () => {
  for (const plan of ['standard', 'pro'] as const) {
    it(`${plan}の新規経費はクラウドへ送信し、確認済み状態を保持する`, async () => {
      freePlanFixture.plan = plan;
      freePlanFixture.token = 'fixture-paid-plan-token';
      const fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
        expect(path.startsWith('/api/expenses/record-sync/expense%3A')).toBe(true);
        expect(init?.method).toBe('PUT');
        expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer fixture-paid-plan-token');
        const payload = JSON.parse(String(init?.body)) as ExpenseRecord;
        expect(payload.amount).toBe('');
        expect(payload.category).toBe('診療費');
        return new Response(JSON.stringify({
          ...payload, cloudUpdatedAt: '2026-12-06T00:00:00.000Z',
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      });
      vi.stubGlobal('fetch', fetchMock);
      const saved = await createExpense({
        paymentDate: '2026-12-05', category: '診療費', description: '模擬妊娠鑑定',
        vendor: '', amount: '', paymentMethod: '', target: 'TEST-001 テスト牛',
        sourceType: 'manual', memo: '',
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const local = (await getAllRecords<ExpenseRecord>('expenses')).find(row => row.id === saved.id);
      expect(local).toMatchObject({
        id: saved.id, amount: '', cloudSyncPending: false,
        cloudUpdatedAt: '2026-12-06T00:00:00.000Z',
      });
    });
  }
});

describe('妊娠鑑定費を経費管理で後日確定する回帰テスト', () => {
  const diagnosis = (changes: Partial<BreedingInput> = {}): BreedingInput =>
    input({
      pregnancyCheckExpectedDate: '2026-11-03',
      pregnancyCheckDate: '2026-11-05',
      pregnancyCheckCost: '',
      pregnancyResult: '受胎',
      ...changes,
    });

  const fees = async () => (await getAllRecords<ExpenseRecord>('expenses'))
    .filter(row => row.sourceDetail === 'pregnancy-check' && row.category === '診療費');

  it('Free版はログイン済みでも妊娠鑑定と経費編集を端末内だけで完結する', async () => {
    // A valid login token must not turn on Standard/Pro cloud sync in Free.
    freePlanFixture.token = 'fixture-auth-token-for-free-user';
    const saved = await createBreeding(diagnosis());
    const fee = (await fees())[0];
    expect(fee).toMatchObject({
      sourceType: 'breeding', sourceId: String(saved.id),
      amount: '', cloudSyncPending: false,
    });
    expect((await getAllRecords('breedings')).find(row => row.id === saved.id))
      .toMatchObject({ pregnancyCheckDate: '2026-11-05', cloudSyncPending: false });
    await updateExpense(fee.id, { ...fee, amount: '2700' });
    await updateBreeding(saved.id, diagnosis({ note: 'Free端末内の再保存' }));
    expect(await fees()).toMatchObject([{ id: fee.id, amount: '2700', cloudSyncPending: false }]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('鑑定予定日だけでは経費を作らず、実施後に金額未確定の1件を登録する', async () => {
    const saved = await createBreeding(diagnosis({ pregnancyCheckDate: '', pregnancyResult: '未鑑定' }));
    expect(await fees()).toHaveLength(0);
    await updateBreeding(saved.id, diagnosis());
    expect(await fees()).toMatchObject([{
      sourceType: 'breeding', sourceId: String(saved.id),
      amount: '', paymentDate: '2026-11-05', description: '妊娠鑑定（診療費）',
    }]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('過去から存在する鑑定済み記録を再保存しても新しい経費を作らない', async () => {
    const saved = await createBreeding(diagnosis({ pregnancyCheckDate: '', pregnancyResult: '未鑑定' }));
    await saveRecordPreservingTimestamps('breedings', {
      ...saved, pregnancyCheckDate: '2026-11-05', pregnancyResult: '受胎',
    });
    expect(await fees()).toHaveLength(0);
    await updateBreeding(saved.id, diagnosis({ note: '以前の鑑定記録の修正' }));
    expect(await fees()).toHaveLength(0);
    expect((await getAllRecords('breedings')).find(row => row.id === saved.id)).toMatchObject({
      cowEarTag: 'TEST-001', pregnancyCheckDate: '2026-11-05', note: '以前の鑑定記録の修正',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('経費管理で後日確定した金額・経費IDを繁殖の再保存でも保持し、重複作成しない', async () => {
    const saved = await createBreeding(diagnosis());
    const originalFee = (await fees())[0];
    expect(originalFee.amount).toBe('');
    await updateExpense(originalFee.id, { ...originalFee, amount: '3000' });
    await updateBreeding(saved.id, diagnosis({ note: '後日の結果確認' }));
    await updateBreeding(saved.id, diagnosis({ note: '再度確認' }));
    expect(await fees()).toMatchObject([{
      id: originalFee.id, amount: '3000', sourceId: String(saved.id),
    }]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('確定0円も未確定と混同せず、鑑定結果の再保存で変更しない', async () => {
    const saved = await createBreeding(diagnosis());
    const originalFee = (await fees())[0];
    await updateExpense(originalFee.id, { ...originalFee, amount: '0' });
    await updateBreeding(saved.id, diagnosis({ pregnancyResult: '不受胎' }));
    expect(await fees()).toMatchObject([{ id: originalFee.id, amount: '0' }]);
  });

  it('既存の経費を鑑定取消で勝手に削除せず、元の繁殖記録を保持する', async () => {
    const saved = await createBreeding(diagnosis());
    const originalFee = (await fees())[0];
    await updateExpense(originalFee.id, { ...originalFee, amount: '2500' });
    await updateBreeding(saved.id, diagnosis({ pregnancyCheckDate: '', pregnancyResult: '未鑑定' }));
    expect(await fees()).toMatchObject([{ id: originalFee.id, amount: '2500' }]);
    expect((await getAllRecords('breedings')).find(row => row.id === saved.id)).toMatchObject({
      cowEarTag: 'TEST-001', pregnancyCheckDate: '', pregnancyResult: '未鑑定',
    });
  });
  it('妊娠鑑定の連動経費が既に複数ある場合は既存のID・金額を保護し自動統合しない', async () => {
    const saved = await createBreeding(diagnosis());
    const originalFee = (await fees())[0];
    const duplicateFee: ExpenseRecord = {
      ...originalFee,
      id: 'fixture-duplicate-diagnosis',
      syncRecordId: 'expense:fixture-duplicate-diagnosis',
      amount: '3200',
      memo: '既存の手入力金額を保護する',
    };
    await saveRecordPreservingTimestamps('expenses', duplicateFee);
    const before = await fees();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await updateBreeding(saved.id, diagnosis({ note: '鑑定内容の再確認' }));
      expect(await fees()).toEqual(before);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('経費が複数存在'),
        expect.objectContaining({ sourceId: String(saved.id) }),
      );
    } finally {
      warn.mockRestore();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

});

it('再鑑定を別費用として登録し、前回の確定金額と取消時の既存経費を保持する',async()=>{
  const first=await createBreeding(input({pregnancyCheckDate:'2026-11-01',pregnancyResult:'再鑑定予定',recheckExpectedDate:'2026-11-15',pregnancyScheduleId:'schedule:1'}));
  const original=(await expensesByDetail()).get('pregnancy-check')!;
  await updateExpense(original.id,{...original,amount:'2800'});
  const next={...first,pregnancyCheckDate:'2026-11-16',pregnancyResult:'空胎',recheckExpectedDate:''};
  const saved=await updateBreeding(first.id,{...next,...appendPregnancyRecheck(first,next,'recheck-test','2026-12-24','schedule:2')},first.updatedAt);
  let fees=await expensesByDetail();
  expect(fees.get('pregnancy-check')).toMatchObject({id:original.id,amount:'2800',paymentDate:'2026-11-01'});
  const second=fees.get('pregnancy-check:recheck-test')!;
  expect(second).toMatchObject({amount:'',paymentDate:'2026-11-16',description:'再鑑定（診療費）'});
  await updateExpense(second.id,{...second,amount:'0'});
  await updateBreeding(saved.id,{...saved,note:'備考修正'});
  fees=await expensesByDetail();
  expect(fees.get('pregnancy-check:recheck-test')).toMatchObject({id:second.id,amount:'0'});
  const restored=await updateBreeding(saved.id,{...saved,...restorePreviousPregnancyCheck(saved)});
  expect(restored).toMatchObject({pregnancyCheckDate:'2026-11-01',pregnancyResult:'再鑑定予定',pregnancyScheduleId:'schedule:1'});
  fees=await expensesByDetail();
  expect(fees.get('pregnancy-check')).toMatchObject({id:original.id,amount:'2800'});
  expect(fees.get('pregnancy-check:recheck-test')).toMatchObject({id:second.id,amount:'0'});
  expect(fetch).not.toHaveBeenCalled();
});
