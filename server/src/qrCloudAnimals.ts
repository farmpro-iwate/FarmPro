import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { dataPath } from './jsonStore';
import { currentFarmId } from './farmContext';
import type { SyncedCattleRecord } from './cattleRecordSyncStore';
import type { SyncedCalfRecord } from './calfSyncStore';
import type { SyncedSaleRecord } from './salesSyncStore';
import { validPenAnimalIdentity, type PenAnimalIdentity } from './qrPenRoster';

export type LedgerAnimal = { kind: 'cattle' | 'calf'; id: string; syncId: string; animalUid?: string; identity: PenAnimalIdentity; active: boolean };
const text = (v: unknown) => typeof v === 'string' ? v.trim() : '';
const physical = (v: string) => Boolean(v && !/^TEMP-/i.test(v));
export const isQrAnimalId = (v: unknown): v is string => typeof v === 'string' && /^qra1_[a-f0-9]{64}$/.test(v);
const stable = (v: string) => v.length <= 200 && /^[a-zA-Z][a-zA-Z0-9_-]*:.+/.test(v);
async function readRows<T>(file: string): Promise<T[]> {
  if (!currentFarmId()) throw new Error('QR_FARM_CONTEXT_REQUIRED');
  try {
    const value: unknown = JSON.parse(await fs.readFile(dataPath(file), 'utf8'));
    if (!Array.isArray(value) || value.some(row => !row || typeof row !== 'object' || Array.isArray(row))) throw new Error('QR_LEDGER_INVALID');
    return value as T[];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}
export function projectQrAnimals(cattle: SyncedCattleRecord[], calves: SyncedCalfRecord[], sales: SyncedSaleRecord[]): LedgerAnimal[] {
  function project(kind: LedgerAnimal['kind'], row: SyncedCattleRecord | SyncedCalfRecord): LedgerAnimal {
    const identity = { earTag: text(kind === 'cattle' ? (row as SyncedCattleRecord).earTag : (row as SyncedCalfRecord).calfNumber),
      identificationNumber: text(row.identificationNumber), name: text(row.name), birthday: text(row.birthday), sex: text(row.sex) };
    const syncId = text(row.id), animalUid = text(row.animalUid) || undefined;
    const active = !row.deletedAt && !row.lifecycle?.death && (kind === 'cattle' ||
      (['販売予定','育成中','繁殖候補として留保'].includes((row as SyncedCalfRecord).managementStatus || '') &&
       !(row as SyncedCalfRecord).promotedCattleId && !(row as SyncedCalfRecord).promotedAt)) &&
      !sales.some(s => !s.deletedAt && (s.status === '販売済み' || s.status === '出荷済み') &&
        (s.targetAnimalKind ? s.targetAnimalKind === kind : s.targetType === (kind === 'cattle' ? '成牛' : '子牛')) &&
        (Boolean(animalUid && s.targetAnimalUid === animalUid) || s.targetAnimalSyncId === syncId ||
          Boolean(physical(text(s.targetNumber)) && [identity.earTag, identity.identificationNumber].includes(text(s.targetNumber)) &&
            (!s.birthday || s.birthday.slice(0,10) === identity.birthday))));
    // Include the immutable record key AND the verified identity; stale labels
    // fail closed on a changed/reused record rather than opening another cow.
    const id = 'qra1_' + createHash('sha256').update(JSON.stringify([kind, syncId, animalUid || '', text(row.createdAt), identity])).digest('hex');
    return {kind, id, syncId, animalUid, identity, active};
  }
  return [...cattle.map(r=>project('cattle',r)),...calves.map(r=>project('calf',r))];
}
export function isUnambiguous(row: LedgerAnimal, rows: readonly LedgerAnimal[]): boolean {
  const i = row.identity;
  return stable(row.syncId) && validPenAnimalIdentity(i) && !rows.some(other => other !== row && (
    (other.kind === row.kind && (other.syncId === row.syncId || other.id === row.id ||
      Boolean(physical(i.earTag) && i.earTag === other.identity.earTag))) ||
    (other.active && row.active && (Boolean(row.animalUid && row.animalUid === other.animalUid) ||
      Boolean(physical(i.identificationNumber) && i.identificationNumber === other.identity.identificationNumber)))));
}
export async function readLedgerAnimals(): Promise<LedgerAnimal[]> {
  const [cattle, calves, sales] = await Promise.all([
    readRows<SyncedCattleRecord>('cattle-record-sync.json'), readRows<SyncedCalfRecord>('calves-sync.json'), readRows<SyncedSaleRecord>('sales-sync.json')]);
  return projectQrAnimals(cattle, calves, sales);
}
