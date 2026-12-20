import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { currentFarmId, runWithFarm } from './farmContext';
import { withFarmRequest } from './farmRequestGate';
import { withAnimalLedgerWriteLock } from './animalPromotionIdentity';
import { dataPath, writeJson } from './jsonStore';
import { projectQrAnimals, isUnambiguous, isQrAnimalId } from './qrCloudAnimals';
import { samePenAnimalIdentity, validPenAnimalIdentity, assertPenRoster, EMPTY_PEN_ROSTER, type PenRoster } from './qrPenRoster';
import { currentFarmIssuedQrSubjects } from './qrTokenStore';
import type { SyncedCattleRecord } from './cattleRecordSyncStore';
import type { SyncedCalfRecord } from './calfSyncStore';
import type { SyncedSaleRecord } from './salesSyncStore';

// One-off, opt-in operational recovery for a reviewed legacy promotion.
// No endpoint, no migration on ordinary startups, no identity adoption.
// An independently reviewed backup proves both stable records and the original
// promotion date. The preview logs only an opaque current-state revision.
// Applying requires that exact revision and the same farm-scoped proof.
const HASH = /^[a-f0-9]{64}$/;
const STABLE = /^[a-zA-Z][a-zA-Z0-9_-]*:.+$/;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const clean = (v: unknown) => typeof v === 'string' ? v.trim() : '';
const validTime = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
type Config = { proof: string; promotedAt: string; mode: 'preview' | 'apply'; revision?: string };
type Result = { status: 'disabled' | 'invalid-config' | 'not-confirmed' | 'preview' | 'stale-preview' | 'applied' | 'already-applied' | 'failed'; revision?: string };
const FILE = 'calves-sync.json';

async function strictRows<T extends {id: string}>(file: string): Promise<T[]> {
  const raw: unknown = JSON.parse(await fs.readFile(dataPath(file), 'utf8'));
  if (!Array.isArray(raw) || raw.some(row => !row || typeof row !== 'object' || Array.isArray(row) || typeof row.id !== 'string' || !row.id.trim()))
    throw new Error('QR_LEGACY_REPAIR_INVALID_LEDGER');
  return raw as T[];
}
async function strictRoster(): Promise<PenRoster> {
  try {
    const raw = JSON.parse(await fs.readFile(dataPath('qr-pen-roster.json'), 'utf8')) as PenRoster;
    assertPenRoster(raw);
    return raw;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return EMPTY_PEN_ROSTER;
    throw error;
  }
}
function parseConfig(env: NodeJS.ProcessEnv): { farmId: string; config: Config } | null {
  const farmId = env.FARMPRO_QR_PILOT_FARM_ID || '';
  if (!/^[a-zA-Z0-9_-]+$/.test(farmId) || farmId === 'farm-demo' ||
      !validTime(env.FARMPRO_QR_PILOT_UNTIL) || Date.parse(env.FARMPRO_QR_PILOT_UNTIL) <= Date.now()) return null;
  try {
    const config = JSON.parse(env.FARMPRO_QR_LEGACY_PROMOTION_REPAIR || '') as Config;
    if (!config || typeof config.proof !== 'string' || !HASH.test(config.proof) || !validTime(config.promotedAt) ||
        !['preview','apply'].includes(config.mode) ||
        (config.mode === 'apply' && (typeof config.revision !== 'string' || !HASH.test(config.revision))) ||
        (config.mode === 'preview' && config.revision !== undefined)) return null;
    return { farmId, config };
  } catch { return null; }
}
export function legacyPromotionProof(farmId: string, cow: SyncedCattleRecord, calf: SyncedCalfRecord, promotedAt: string): string {
  return digest([farmId, cow.id, calf.id, cow.createdAt, calf.createdAt,
    [clean(cow.earTag), clean(cow.identificationNumber), clean(cow.name), clean(cow.birthday), clean(cow.sex)], promotedAt]);
}

async function evaluate(config: Config): Promise<Result> {
  const farmId = currentFarmId();
  if (!farmId) return {status:'not-confirmed'};
  const [cattle, calves, sales, roster, issued] = await Promise.all([
    strictRows<SyncedCattleRecord>('cattle-record-sync.json'),
    strictRows<SyncedCalfRecord>(FILE),
    strictRows<SyncedSaleRecord>('sales-sync.json'),
    strictRoster(), currentFarmIssuedQrSubjects(),
  ]);
  const rows = projectQrAnimals(cattle, calves, sales);
  // Only a retained growing female recorded as such independently on the server
  // and an original legacy calf with identical immutable identity can qualify.
  const pairs: Array<{cow:SyncedCattleRecord; calf:SyncedCalfRecord; cowIndex:number; calfIndex:number}> = [];
  for (let cowIndex = 0; cowIndex < cattle.length; cowIndex++) {
    const cow = cattle[cowIndex];
    if (cow.stage !== '育成牛' || cow.acquisitionMethod !== 'retained' ||
        cow.animalUid !== undefined || cow.sourceCalfSyncId !== undefined || cow.deletedAt || cow.lifecycle?.death ||
        !STABLE.test(cow.id) || cow.id.length > 200 || !validTime(cow.createdAt) || !validTime(cow.cloudUpdatedAt)) continue;
    const a = rows[cowIndex];
    if (!a.active || !validPenAnimalIdentity(a.identity) || !/^\d{10}$/.test(a.identity.identificationNumber) ||
        !a.identity.earTag || /^TEMP-/i.test(a.identity.earTag) || a.identity.sex !== '雌' ||
        Math.abs(Date.parse(cow.createdAt) - Date.parse(config.promotedAt)) > 5000) continue;
    for (let calfIndex = 0; calfIndex < calves.length; calfIndex++) {
      const calf = calves[calfIndex], b = rows[cattle.length + calfIndex];
      if (calf.animalUid !== undefined || calf.deletedAt || calf.lifecycle?.death ||
          !STABLE.test(calf.id) || calf.id.length > 200 || !validTime(calf.createdAt) ||
          !validTime(calf.cloudUpdatedAt) || Date.parse(calf.createdAt) > Date.parse(config.promotedAt) ||
          !samePenAnimalIdentity(a.identity,b.identity) ||
          legacyPromotionProof(farmId,cow,calf,config.promotedAt) !== config.proof) continue;
      // Count deleted/terminal records too; do not infer a match from a reused
      // ear tag or a numeric device-local ID. No third row may share this identity.
      if (rows.some(r => r !== a && r !== b &&
          (r.identity.identificationNumber === a.identity.identificationNumber ||
            r.identity.earTag === a.identity.earTag ||
            (r.kind === 'cattle' && r.syncId === a.syncId) || (r.kind === 'calf' && r.syncId === b.syncId)))) continue;
      if (sales.some(s => !s.deletedAt && s.status !== '取消' &&
          (s.targetAnimalSyncId === a.syncId || s.targetAnimalSyncId === b.syncId ||
            [a.identity.earTag,a.identity.identificationNumber].includes(clean(s.targetNumber)) ||
            (calf.calvingId && s.calvingId === calf.calvingId) ||
            (clean(s.targetName) === a.identity.name && clean(s.birthday).slice(0,10) === a.identity.birthday)))) continue;
      if (roster.placements.some(p => p.kind === 'calf' &&
          (p.recordId === b.id || !p.identity || p.identity.identificationNumber === b.identity.identificationNumber ||
            p.identity.earTag === b.identity.earTag)) ||
          issued.some(s => s.kind === 'calf' && (s.recordId === b.id || !isQrAnimalId(s.recordId)))) continue;
      pairs.push({cow,calf,cowIndex,calfIndex});
    }
  }
  if (pairs.length !== 1) return {status:'not-confirmed'};
  const {cow,calf,cowIndex,calfIndex} = pairs[0];
  if (calf.managementStatus === '牛台帳へ移行済み' && calf.promotedAt === config.promotedAt &&
      isUnambiguous(rows[cowIndex],rows) && !rows[cattle.length+calfIndex].active) return {status:'already-applied'};
  if (calf.managementStatus !== '育成中' || calf.promotedAt || calf.promotedCattleId ||
      !rows[cattle.length+calfIndex].active || isUnambiguous(rows[cowIndex], rows)) return {status:'not-confirmed'};
  const revision = digest([farmId,config.proof,cattle,calves,sales,roster,issued]);
  const previousTimes = [cow.updatedAt,calf.updatedAt,calf.cloudUpdatedAt].filter(validTime).map(v=>Date.parse(v));
  const now = new Date(Math.max(Date.now(),...previousTimes.map(t=>t+1))).toISOString();
  const repaired: SyncedCalfRecord = { ...calf, managementStatus:'牛台帳へ移行済み',
    promotedAt:config.promotedAt, updatedAt:now, cloudUpdatedAt:now };
  const nextCalves = calves.map((row,i)=>i === calfIndex ? repaired : row);
  const nextRows = projectQrAnimals(cattle,nextCalves,sales);
  if (!nextRows[cowIndex].active || !isUnambiguous(nextRows[cowIndex],nextRows) ||
      nextRows[cowIndex].id !== rows[cowIndex].id || nextRows[cattle.length+calfIndex].active ||
      nextRows.some((r,i)=>i!==cattle.length+calfIndex && digest(r)!==digest(rows[i])))
    return {status:'not-confirmed'};
  if (config.mode === 'preview') return {status:'preview', revision};
  if (revision !== config.revision) return {status:'stale-preview'};
  // One farm-gated, atomic replacement of the existing calf ledger. No other
  // file, record, stable key, QR token, numeric link or history is rewritten.
  await writeJson(FILE,nextCalves);
  const saved = await strictRows<SyncedCalfRecord>(FILE);
  if (digest(saved) !== digest(nextCalves)) throw new Error('QR_LEGACY_REPAIR_VERIFY_FAILED');
  return {status:'applied'};
}

export async function runQrLegacyPromotionRepair(env: NodeJS.ProcessEnv = process.env): Promise<Result> {
  if (!env.FARMPRO_QR_LEGACY_PROMOTION_REPAIR) return {status:'disabled'};
  const parsed = parseConfig(env);
  if (!parsed) return {status:'invalid-config'};
  try {
    return await runWithFarm(parsed.farmId,()=>withFarmRequest(parsed.farmId,()=>withAnimalLedgerWriteLock(()=>evaluate(parsed.config))));
  } catch { return {status:'failed'}; }
}
