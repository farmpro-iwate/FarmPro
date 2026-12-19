import { openFarmProDatabase } from '../storage/db';
import { assertAnimalSyncContext, getAnimalSyncContext, withAnimalSyncRequest, type AnimalSyncContext } from './animalRecordSyncSafety';
import { getMarketConfirmationSets, type MarketConfirmationSet } from './marketConfirmationSync';
import { refreshAuthUserForSync } from './authClient';
import { syncMarketReferences, type SyncableMarket } from './marketBenchmarkSync';
import { MARKET_REFERENCE_PREFIX, marketGroupId, validateMarketBenchmark, validateMarketBenchmarkInput,
  type MarketBenchmark, type MarketBenchmarkInput } from '../utils/marketComparison';

export type MarketBenchmarkSnapshot = { context: AnimalSyncContext; references: MarketBenchmark[]; invalidCount: number; syncIssueCount?: number; syncError?: string; confirmationSets?: MarketConfirmationSet[]; confirmationSyncError?: string };

function requireFarm(context: AnimalSyncContext): string {
  assertAnimalSyncContext(context);
  if (!context.farmId || !context.userId) throw new Error('農場のログイン情報を確認できません。');
  return context.farmId;
}

export async function getMarketBenchmarkSnapshot(options?: { verifySession?: boolean; includeConfirmations?: boolean }): Promise<MarketBenchmarkSnapshot> {
  let context = getAnimalSyncContext();
  const farmId = requireFarm(context);
  let syncIssueCount=0; let syncError: string | undefined;
  if (options?.verifySession) {
    const original = context;
    try { await withAnimalSyncRequest(signal => refreshAuthUserForSync(signal)); }
    catch (error) { syncError = error instanceof Error ? error.message : '契約情報を確認できませんでした。'; }
    context = getAnimalSyncContext();
    if (context.farmId !== original.farmId || context.userId !== original.userId || context.token !== original.token)
      throw new Error('ログインまたは農場の情報が変わりました。画面を開き直してください。');
    assertAnimalSyncContext(context);
  }
  if(context.cloudEnabled && !syncError) {
    try { syncIssueCount=(await syncMarketReferences(context)).length; }
    catch(error) { assertAnimalSyncContext(context); syncError=error instanceof Error?error.message:'市場平均の同期を保留しました。'; }
  }
  let confirmationSets: MarketConfirmationSet[] | undefined, confirmationSyncError: string | undefined;
  if (options?.includeConfirmations && context.cloudEnabled && !syncError && !syncIssueCount) {
    try { confirmationSets = await getMarketConfirmationSets(context); }
    catch(error) { assertAnimalSyncContext(context); confirmationSyncError = error instanceof Error ? error.message : '価格比較の共有確認を保留しました。'; }
  }
  const db = await openFarmProDatabase();
  assertAnimalSyncContext(context);
  return new Promise((resolve, reject) => {
    const tx = db.transaction('settings', 'readonly');
    const req = tx.objectStore('settings').getAll();
    tx.oncomplete = () => {
      try {
        assertAnimalSyncContext(context);
        const rows: unknown[] = req.result.filter(r => typeof r?.id === 'string' && r.id.startsWith(MARKET_REFERENCE_PREFIX));
        const references = rows.filter((r): r is MarketBenchmark => validateMarketBenchmark(r) && r.farmId === farmId);
        resolve({ context, references, invalidCount: rows.length - references.length, ...(syncIssueCount ? {syncIssueCount} : {}), ...(syncError ? {syncError} : {}), ...(confirmationSets ? {confirmationSets} : {}), ...(confirmationSyncError ? {confirmationSyncError} : {}) });
      } catch (error) { reject(error); }
    };
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('市場平均の読込に失敗しました。'));
  });
}

/** Save only this separate reference; never write to a sale, animal, expense or other setting. */
export async function saveMarketBenchmark(input: MarketBenchmarkInput, expectedRevision: number | null,
  context: AnimalSyncContext): Promise<MarketBenchmark> {
  const farmId = requireFarm(context);
  if (!validateMarketBenchmarkInput(input)) throw new Error('市場平均の入力内容を確認してください。');
  const id = marketGroupId(input);
  const db = await openFarmProDatabase();
  assertAnimalSyncContext(context);
  return new Promise((resolve, reject) => {
    const tx = db.transaction('settings', 'readwrite');
    const store = tx.objectStore('settings');
    const req = store.get(id);
    let saved: SyncableMarket;
    tx.oncomplete = () => {
      try { assertAnimalSyncContext(context); resolve(saved); } catch (error) { reject(error); }
    };
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('市場平均の保存が中断されました。'));
    req.onsuccess = () => {
      try {
        assertAnimalSyncContext(context);
        const old: unknown = req.result;
        if (old !== undefined && (!validateMarketBenchmark(old) || old.farmId !== farmId)) {
          throw new Error('保存済みの市場平均に確認が必要な記録があります。上書きしません。');
        }
        const previous = old as SyncableMarket | undefined;
        if ((previous?.revision ?? null) !== expectedRevision) throw new Error('別の画面で市場平均が更新されました。再集計してから編集してください。');
        const now = new Date().toISOString();
        saved = { id, market: input.market, date: input.date, sex: input.sex, averageYen: input.averageYen,
          overallAverageYen: input.overallAverageYen ?? null,
          averageWeightKg: input.averageWeightKg === undefined ? previous?.averageWeightKg ?? null : input.averageWeightKg,
          overallAverageWeightKg: input.overallAverageWeightKg === undefined ? previous?.overallAverageWeightKg ?? null : input.overallAverageWeightKg, taxBasis: input.taxBasis, source: input.source?.trim() || previous?.source || '',
          confirmedSaleKeys: [...input.confirmedSaleKeys].sort(), farmId,
          revision: (previous?.revision ?? 0) + 1, createdAt: previous?.createdAt || now, updatedAt: now,
          ...(previous?.marketCloudBase ? {marketCloudBase:previous.marketCloudBase} : {}),
          ...(context.cloudEnabled || previous?.marketSyncPending ? {marketSyncPending:true as const} : {}) };
        store.put(saved);
      } catch (error) { reject(error); tx.abort(); }
    };
  });
}
