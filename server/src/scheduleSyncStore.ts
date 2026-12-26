import { guardRecordMutation, storedRecordRevision, nextRecordRevision, type RecordRevisionConditions } from './recordRevisionGuard';
import { isPendingSchedule, scheduleAction, type HistoricalScheduleEvidence } from './shared/scheduleCompletion';
import { currentFarmId } from './farmContext';
import { readJson, writeJson } from './jsonStore';

export type SyncedScheduleRecord = {
  id: string;
  scheduleType?: string;
  title?: string;
  targetNumber?: string;
  targetName?: string;
  targetAnimalKind?: 'cattle' | 'calf';
  targetAnimalUid?: string;
  targetAnimalSyncId?: string;
  targetBirthday?: string;
  historicalEvidence?: HistoricalScheduleEvidence | null;
  dueDate?: string;
  status?: string;
  note?: string;
  synchronizationProgramId?: string;
  synchronizationProgramName?: string;
  synchronizationPurpose?: string;
  synchronizationStartDate?: string;
  synchronizationStep?: string;
  createdAt?: string;
  updatedAt?: string;
  cloudUpdatedAt?: string;
  deletedAt?: string;
};

const fileName = 'schedules-sync.json';

function normalizeRecord(
  input: SyncedScheduleRecord,
  existing?: SyncedScheduleRecord,
): SyncedScheduleRecord {
  const previous = Date.parse(existing?.cloudUpdatedAt || '');
  const now = new Date(Math.max(Date.now(), Number.isFinite(previous) ? previous+1 : 0)).toISOString();

  return {
    ...existing,
    ...input,
    id: String(input.id || existing?.id || ''),
    scheduleType: input.scheduleType ?? existing?.scheduleType ?? 'その他',
    title: input.title ?? existing?.title ?? '',
    targetNumber: input.targetNumber ?? existing?.targetNumber ?? '',
    targetName: input.targetName ?? existing?.targetName ?? '',
    dueDate: input.dueDate ?? existing?.dueDate ?? '',
    status: input.status ?? existing?.status ?? '未完了',
    note: input.note ?? existing?.note ?? '',
    synchronizationProgramId: input.synchronizationProgramId ?? existing?.synchronizationProgramId,
    synchronizationProgramName: input.synchronizationProgramName ?? existing?.synchronizationProgramName,
    synchronizationPurpose: input.synchronizationPurpose ?? existing?.synchronizationPurpose,
    synchronizationStartDate: input.synchronizationStartDate ?? existing?.synchronizationStartDate,
    synchronizationStep: input.synchronizationStep ?? existing?.synchronizationStep,
    createdAt: input.createdAt ?? existing?.createdAt ?? now,
    updatedAt: input.updatedAt ?? existing?.updatedAt ?? now,
    deletedAt: input.deletedAt ?? existing?.deletedAt,
    cloudUpdatedAt: now,
  };
}

export async function listSyncedSchedules() {
  const records = await readJson<SyncedScheduleRecord[]>(fileName, []);
  return records
    .map((record) => ({ ...normalizeRecord(record, record), cloudUpdatedAt: storedRecordRevision(record) }))
    .sort((a, b) =>
      String(b.cloudUpdatedAt ?? '').localeCompare(String(a.cloudUpdatedAt ?? '')),
    );
}

const locks = new Map<string, Promise<unknown>>();
async function withScheduleLock<T>(work: () => Promise<T>): Promise<T> {
  const key = currentFarmId() || 'farm-demo';
  const prior = locks.get(key) || Promise.resolve();
  const next = prior.catch(()=>undefined).then(work);
  locks.set(key,next);
  try { return await next; } finally { if (locks.get(key)===next) locks.delete(key); }
}

export async function syncSchedule(id: string, input: SyncedScheduleRecord, conditions: RecordRevisionConditions = {}) {
  if (!id.trim()) throw new Error('INVALID_SCHEDULE_ID');

  return withScheduleLock(async()=>{
  const records = await readJson<SyncedScheduleRecord[]>(fileName, []);
  const index = records.findIndex((record) => String(record.id) === id);
  const existing = index >= 0 ? records[index] : undefined;
  const synced = normalizeRecord({ ...input, id }, existing);
  if (existing && ['title','scheduleType','targetNumber','targetAnimalUid','targetAnimalSyncId','targetAnimalKind','targetBirthday','dueDate','note'].some(k=>(synced as Record<string,unknown>)[k] !== (existing as Record<string,unknown>)[k])) synced.historicalEvidence=null;

  const unchanged = guardRecordMutation(existing, { ...synced, deletedAt: input.deletedAt }, conditions);
  if (unchanged) return { ...unchanged, cloudUpdatedAt: storedRecordRevision(unchanged) };
  synced.cloudUpdatedAt = nextRecordRevision(existing);
  if (index >= 0) records[index] = synced;
  else records.push(synced);

  await writeJson(fileName, records);
  return synced;
  });
}


/** A reconciliation changes only the plan's reference, with revision checking.
 * Existing actual records and other plan fields are never replaced. */
export async function syncHistoricalEvidence(id: string, revision: string, reference: HistoricalScheduleEvidence | null) {
  return withScheduleLock(async()=>{
    const records = await readJson<SyncedScheduleRecord[]>(fileName, []);
    const index = records.findIndex(row=>row.id===id && !row.deletedAt);
    const existing = records[index];
    if (!existing || !revision || existing.cloudUpdatedAt!==revision) throw new Error('SCHEDULE_CONFLICT');
    if (reference && (existing.synchronizationProgramId || !isPendingSchedule(existing) ||
      scheduleAction(existing)!==reference.action || existing.dueDate!==reference.dueDate ||
      String(existing.note||'').trim()!==reference.note || !reference.recordKey || !/^\d{4}-\d{2}-\d{2}$/.test(reference.date))) throw new Error('SCHEDULE_CONFLICT');
    if (reference && records.some(row=>row.id!==id && !row.deletedAt &&
      !['中止','取消','取消済み','キャンセル','停止'].includes(String(row.status)) &&
      row.historicalEvidence?.action===reference.action && row.historicalEvidence.recordKey===reference.recordKey &&
      row.historicalEvidence.date===reference.date)) throw new Error('SCHEDULE_CONFLICT');
    const now = new Date(Math.max(Date.now(),Date.parse(revision)+1)).toISOString();
    const synced = {...existing,historicalEvidence:reference,updatedAt:now,cloudUpdatedAt:now};
    records[index]=synced;
    await writeJson(fileName,records);
    return synced;
  });
}
