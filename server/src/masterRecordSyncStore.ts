import { parseFeedBarcode } from './feedBarcode';
import { readJson, writeJson } from './jsonStore';
import { currentFarmId } from './farmContext';
import { withFarmRequest } from './farmRequestGate';

export type MasterCategory =
  | 'sire'
  | 'feed'
  | 'medicine'
  | 'partner'
  | 'veterinarian'
  | 'inseminator'
  | 'expenseCategory'
  | 'disease'
  | 'treatmentProcedure';

export type SyncedMasterRecord = {
  id: string;
  legacyId?: number;
  category: MasterCategory;
  name: string;
  code?: string;
  barcode?: string;
  earTag?: string;
  note?: string;
  meatWithdrawalDays?: number;
  milkWithdrawalHours?: number;
  withdrawalNote?: string;
  autoCalculateWithdrawal?: boolean;
  active: boolean;
  createdAt?: string;
  updatedAt?: string;
  cloudUpdatedAt?: string;
  deletedAt?: string;
};

const fileName = 'master-record-sync.json';
const revision = (...values: (string | undefined)[]) => values.find(value => !!value && Number.isFinite(Date.parse(value))) ?? '1970-01-01T00:00:00.000Z';
const categories = new Set<MasterCategory>(['sire','feed','medicine','partner','veterinarian','inseminator','expenseCategory','disease','treatmentProcedure']);
const nameKey = (record: SyncedMasterRecord) => `${record.category}:${String(record.name ?? '').trim().toLocaleLowerCase()}`;
function nextRevision(existing?: SyncedMasterRecord) {
  return new Date(Math.max(Date.now(), Date.parse(revision(existing?.cloudUpdatedAt, existing?.deletedAt, existing?.updatedAt, existing?.createdAt)) + 1)).toISOString();
}

function normalizeRecord(
  input: SyncedMasterRecord,
  existing?: SyncedMasterRecord,
): SyncedMasterRecord {
  return {
    ...existing,
    ...input,
    id: String(input.id || existing?.id || '').trim(),
    legacyId: input.legacyId ?? existing?.legacyId,
    category: input.category ?? existing?.category ?? 'partner',
    name: String(input.name ?? existing?.name ?? '').trim(),
    code: input.code ?? existing?.code,
    ...(input.barcode !== undefined || existing?.barcode !== undefined ? { barcode: input.barcode ?? existing?.barcode } : {}),
    earTag: input.earTag ?? existing?.earTag,
    note: input.note ?? existing?.note,
    meatWithdrawalDays: input.meatWithdrawalDays ?? existing?.meatWithdrawalDays,
    milkWithdrawalHours: input.milkWithdrawalHours ?? existing?.milkWithdrawalHours,
    withdrawalNote: input.withdrawalNote ?? existing?.withdrawalNote,
    autoCalculateWithdrawal:
      input.autoCalculateWithdrawal ?? existing?.autoCalculateWithdrawal,
    active: input.active ?? existing?.active ?? true,
    createdAt: input.createdAt ?? existing?.createdAt ?? '',
    updatedAt: input.updatedAt ?? existing?.updatedAt ?? '',
    deletedAt: input.deletedAt ?? existing?.deletedAt,
    cloudUpdatedAt: revision(input.cloudUpdatedAt, existing?.cloudUpdatedAt, input.deletedAt, existing?.deletedAt, input.updatedAt, existing?.updatedAt, input.createdAt, existing?.createdAt),
  };
}

export async function listSyncedMasterRecords() {
  return withFarmRequest(currentFarmId() || 'farm-demo', async () => {
    const records = await readJson<SyncedMasterRecord[]>(fileName, []);
    return records.map(record => normalizeRecord(record, record))
      .sort((a, b) => String(b.cloudUpdatedAt ?? '').localeCompare(String(a.cloudUpdatedAt ?? '')));
  });
}

export async function syncMasterRecord(
  id: string,
  input: SyncedMasterRecord,
  options: { createOnly?: boolean } = {},
) {
  if (!id.trim()) throw new Error('INVALID_MASTER_RECORD_ID');

  // Serialize the entire read-check-write operation with deletes and other
  // saves in this farm. Never overwrite a record added by a concurrent request.
  return withFarmRequest(currentFarmId() || 'farm-demo', async () => {
    const records = await readJson<SyncedMasterRecord[]>(fileName, []);
    const index = records.findIndex(record => String(record.id) === id);
    const existing = index >= 0 ? records[index] : undefined;
    if (records.filter(record => String(record.id) === id).length > 1) throw new Error('MASTER_RECORD_CONFLICT');

    if (options.createOnly) {
      // Recovery is an explicit create-only action. Even a tombstone or a
      // different ID with the same name is evidence that must not be replaced.
      if (input.id !== id || !categories.has(input.category) || input.active !== true ||
          !String(input.name ?? '').trim() || input.deletedAt ||
          !Number.isFinite(Date.parse(input.cloudUpdatedAt ?? ''))) throw new Error('INVALID_MASTER_RECOVERY');
      if (existing || records.some(record => nameKey(record) === nameKey(input))) {
        throw new Error('MASTER_RECOVERY_CONFLICT');
      }
    }
    if (!input.deletedAt) {
      if (!String(input.name ?? '').trim()) throw new Error('INVALID_MASTER_NAME');
      if (records.some(record => !record.deletedAt && String(record.id) !== id &&
          nameKey(record) === nameKey(input))) throw new Error('DUPLICATED_MASTER');
    }
    // Validate the newly assigned code inside the same farm write gate.
    // Omission by an older client preserves the existing assignment.
    if (!input.deletedAt && input.barcode !== undefined && input.barcode !== existing?.barcode) {
      if (input.category !== 'feed') throw new Error('INVALID_FEED_BARCODE');
      if (input.barcode !== '') {
        const barcode = parseFeedBarcode(input.barcode);
        if (!barcode || barcode !== input.barcode) throw new Error('INVALID_FEED_BARCODE');
        if (records.some(record => !record.deletedAt && record.category === 'feed' &&
            String(record.id) !== id && parseFeedBarcode(record.barcode) === barcode)) {
          throw new Error('DUPLICATED_FEED_BARCODE');
        }
      }
    }
    const now = nextRevision(existing);
    const synced = normalizeRecord({ ...input, id,
      createdAt: input.createdAt ?? existing?.createdAt ?? now,
      updatedAt: input.updatedAt ?? existing?.updatedAt ?? now,
      cloudUpdatedAt: now,
    }, existing);
    if (index >= 0) records[index] = synced;
    else records.push(synced);

    await writeJson(fileName, records);
    return synced;
  });
}

export async function tombstoneMasterRecord(id: string) {
  if (!id.trim()) throw new Error('INVALID_MASTER_RECORD_ID');

  return withFarmRequest(currentFarmId() || 'farm-demo', async () => {
    const records = await readJson<SyncedMasterRecord[]>(fileName, []);
    const index = records.findIndex(record => String(record.id) === id);
    const existing = index >= 0 ? records[index] : undefined;
    if (!existing) throw new Error('MASTER_RECORD_NOT_FOUND');
    if (records.filter(record => String(record.id) === id).length > 1) throw new Error('MASTER_RECORD_CONFLICT');
    const now = nextRevision(existing);
    const deleted = normalizeRecord({ ...existing, id, deletedAt: now, updatedAt: now, cloudUpdatedAt: now }, existing);
    records[index] = deleted;
    await writeJson(fileName, records);
    return deleted;
  });
}
