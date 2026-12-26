import { guardRecordMutation, storedRecordRevision, nextRecordRevision, type RecordRevisionConditions } from './recordRevisionGuard';
import { readJson, writeJson } from './jsonStore';
import { currentFarmId } from './farmContext';
import { withFarmRequest } from './farmRequestGate';

export type SyncedFeedingRecord = {
  id: string;
  feedingDate?: string;
  target?: string;
  feedName?: string;
  amount?: string;
  unit?: string;
  unitPrice?: string;
  totalPrice?: string;
  purpose?: string;
  memo?: string;
  createdAt?: string;
  updatedAt?: string;
  cloudUpdatedAt?: string;
  deletedAt?: string;
  pairOperation?: string;
  pairDigest?: string;
};

import { feedingFile as fileName, recoverFeedingPair } from './feedingPairJournal';

export function normalizeFeedingRecord(
  input: SyncedFeedingRecord,
  existing?: SyncedFeedingRecord,
): SyncedFeedingRecord {
  return {
    ...existing,
    ...input,
    id: String(input.id || existing?.id || ''),
    feedingDate: input.feedingDate ?? existing?.feedingDate ?? '',
    target: input.target ?? existing?.target ?? '',
    feedName: input.feedName ?? existing?.feedName ?? '',
    amount: input.amount ?? existing?.amount ?? '',
    unit: input.unit ?? existing?.unit ?? 'kg',
    unitPrice: input.unitPrice ?? existing?.unitPrice ?? '',
    totalPrice: input.totalPrice ?? existing?.totalPrice ?? '',
    purpose: input.purpose ?? existing?.purpose ?? '維持',
    memo: input.memo ?? existing?.memo ?? '',
    createdAt: input.createdAt ?? existing?.createdAt ?? '',
    updatedAt: input.updatedAt ?? existing?.updatedAt ?? '',
    deletedAt: input.deletedAt ?? existing?.deletedAt,
    cloudUpdatedAt: storedRecordRevision(existing ?? input),
  };
}

export async function listSyncedFeedings() {
  return withFarmRequest(currentFarmId() || 'farm-demo', async () => {
  await recoverFeedingPair();
  const records = await readJson<SyncedFeedingRecord[]>(fileName, []);
  return records
    .map((record) => normalizeFeedingRecord(record, record))
    .sort((a, b) =>
      String(b.cloudUpdatedAt ?? '').localeCompare(String(a.cloudUpdatedAt ?? '')),
    );
  });
}

export async function syncFeeding(id: string, input: SyncedFeedingRecord, conditions: RecordRevisionConditions = {}) {
  if (!id.trim()) throw new Error('INVALID_FEEDING_ID');

  return withFarmRequest(currentFarmId() || 'farm-demo', async () => {
    await recoverFeedingPair();
    const records = await readJson<SyncedFeedingRecord[]>(fileName, []);
    const index = records.findIndex((record) => String(record.id) === id);
    const existing = index >= 0 ? records[index] : undefined;
    if (existing?.pairOperation || input.pairOperation || input.pairDigest) throw new Error('RECORD_REVISION_CONFLICT');
    const now = new Date().toISOString();
    const synced = normalizeFeedingRecord({ ...input, id, createdAt: input.createdAt ?? existing?.createdAt ?? now, updatedAt: input.updatedAt ?? existing?.updatedAt ?? now }, existing);

    const unchanged = guardRecordMutation(existing, { ...synced, deletedAt: input.deletedAt }, conditions);
    if (unchanged) return { ...unchanged, cloudUpdatedAt: storedRecordRevision(unchanged) };
    synced.cloudUpdatedAt = nextRecordRevision(existing);
    if (index >= 0) records[index] = synced;
    else records.push(synced);

    await writeJson(fileName, records);
    return synced;
  });
}
