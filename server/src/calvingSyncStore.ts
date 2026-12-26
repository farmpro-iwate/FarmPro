import { isDeepStrictEqual } from 'node:util';
import { currentFarmId } from './farmContext';
import { validateTreatmentAnimalLink } from './treatmentAnimalLink';
import { runtimeRoot, safeId, strictRead } from './accountLifecycle';
import { readJson, writeJson } from './jsonStore';

export type SyncedCalvingRecord = {
  id: string;
  cowId?: string;
  sourceScheduleId?: string;
  cattleId?: string;
  targetAnimalUid?:string;
  targetAnimalSyncId?:string;
  targetAnimalKind?:'cattle';
  calfAnimalUid?:string;
  calfSyncRecordId?:string;
  parentageAtCalving?:{method:string;geneticMotherCowId:string;geneticMotherCowName:string;sireName:string};
  cloudUpdatedAt?:string;
  cowName?: string;
  expectedCalvingDate?: string;
  actualCalvingDate?: string;
  calfName?: string;
  calfSex?: string;
  birthWeightKg?: number | string;
  calvingResult?: string;
  colostrumStatus?: string;
  memo?: string;
  registeredToCalfLedger?: boolean;
  calfId?: string;
  calfRecoveryDismissedAt?: string;
  breedingId?: string;
  breedingLinked?: boolean;
  breedingLinkedAt?: string;
  createdAt?: string;
  updatedAt?: string;
  deletedAt?: string;
};

const fileName = 'calvings.json';

function validIsoDate(value?: string) {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function normalizeCalvingResult(result?: string) {
  if (!result) return '自然分娩';
  if (result === '正常') return '自然分娩';
  if (result === '介助分娩' || result === '要確認') return '難産';
  if (result === '中止') return '死産';
  return result;
}

function normalizeRecord(input: SyncedCalvingRecord, existing?: SyncedCalvingRecord): SyncedCalvingRecord {
  const now = new Date().toISOString();
  const birthWeight =
    input.birthWeightKg === undefined ? existing?.birthWeightKg??'' : input.birthWeightKg === '' || input.birthWeightKg === null ? '' : Number(input.birthWeightKg);

  return {
    ...existing,
    ...input,
    id: String(input.id || existing?.id || ''),
    cowId: input.cowId ?? existing?.cowId ?? '',
    cattleId: (input.targetAnimalUid??existing?.targetAnimalUid) ? '' : input.cattleId ?? existing?.cattleId ?? '',
    cowName: input.cowName ?? existing?.cowName ?? '',
    expectedCalvingDate: input.expectedCalvingDate ?? existing?.expectedCalvingDate ?? '',
    actualCalvingDate: input.actualCalvingDate ?? existing?.actualCalvingDate ?? '',
    calfName: input.calfName ?? existing?.calfName ?? '',
    calfSex: input.calfSex ?? existing?.calfSex ?? '不明',
    birthWeightKg: Number.isNaN(birthWeight) ? '' : birthWeight,
    calvingResult: normalizeCalvingResult(input.calvingResult ?? existing?.calvingResult),
    colostrumStatus: input.colostrumStatus ?? existing?.colostrumStatus ?? '未確認',
    memo: input.memo ?? existing?.memo ?? '',
    registeredToCalfLedger: Boolean(input.registeredToCalfLedger ?? existing?.registeredToCalfLedger),
    calfId: (input.calfAnimalUid??existing?.calfAnimalUid) ? '' : input.calfId ?? existing?.calfId ?? '',
    calfRecoveryDismissedAt: input.calfRecoveryDismissedAt ?? existing?.calfRecoveryDismissedAt ?? '',
    breedingId: input.breedingId ?? existing?.breedingId ?? '',
    breedingLinked: Boolean(input.breedingLinked ?? existing?.breedingLinked),
    breedingLinkedAt: input.breedingLinkedAt ?? existing?.breedingLinkedAt ?? '',
    createdAt: validIsoDate(input.createdAt) ? input.createdAt : existing?.createdAt ?? now,
    updatedAt: validIsoDate(input.updatedAt) ? input.updatedAt : now,
    cloudUpdatedAt:existing?.cloudUpdatedAt??existing?.updatedAt??now,
    deletedAt: input.deletedAt ?? existing?.deletedAt,
  };
}

export async function listSyncedCalvings() {
  const records = await readJson<SyncedCalvingRecord[]>(fileName, []);
  return records
    .map((record) => normalizeRecord(record, record))
    .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
}

type Conditions={ifMatch?:string;ifNoneMatch?:string};
const locks=new Map<string,Promise<void>>();
async function withFarmLock<T>(action:()=>Promise<T>):Promise<T> {
  const farm=currentFarmId()||'farm-demo';
  const previous=locks.get(farm)??Promise.resolve();
  const work=previous.then(action);
  const settled=work.then(()=>undefined,()=>undefined);
  locks.set(farm,settled);
  try{return await work;}finally{if(locks.get(farm)===settled)locks.delete(farm);}
}
const childKeys=['calfAnimalUid','calfSyncRecordId'] as const;
const hasChild=(r:SyncedCalvingRecord|undefined)=>!!r&&childKeys.some(k=>r[k]!==undefined);
const portable=(r:SyncedCalvingRecord|undefined)=>!!r&&(hasChild(r)||r.targetAnimalUid!==undefined||r.targetAnimalKind!==undefined||r.targetAnimalSyncId!==undefined);
function content(r:SyncedCalvingRecord) {
  const {cloudUpdatedAt:_rev,...fields}=r;
  return JSON.parse(JSON.stringify(fields));
}
async function validateLinks(id:string,input:SyncedCalvingRecord,existing?:SyncedCalvingRecord) {
  if(input.targetAnimalKind!==undefined&&input.targetAnimalKind!=='cattle')throw new Error('CALVING_LINK_CONFLICT');
  await validateTreatmentAnimalLink({...input,targetNumber:input.cowId,targetName:input.cowName},existing?{...existing,targetNumber:existing.cowId,targetName:existing.cowName}:undefined);
  if(existing&&input.parentageAtCalving!==undefined&&!isDeepStrictEqual(input.parentageAtCalving,existing.parentageAtCalving))throw new Error('CALVING_LINK_CONFLICT');
  if(hasChild(existing)) {
    if(childKeys.some(k=>input[k]!==undefined&&input[k]!==existing![k])||input.registeredToCalfLedger===false)throw new Error('CALVING_LINK_CONFLICT');
    return;
  }
  if(!hasChild(input))return;
  if(existing?.registeredToCalfLedger||input.calfSyncRecordId!==`calving:${id}`||input.registeredToCalfLedger!==true)throw new Error('CALVING_LINK_CONFLICT');
  await validateTreatmentAnimalLink({targetAnimalUid:input.calfAnimalUid,targetAnimalSyncId:input.calfSyncRecordId,targetAnimalKind:'calf'});
  const farm=currentFarmId()||'farm-demo';
  if(!safeId(farm))throw new Error('CALVING_LINK_CONFLICT');
  const rows=await strictRead(runtimeRoot(),`farms/${farm}/calves-sync.json`,true);
  if(!Array.isArray(rows)||rows.filter(row=>row.id===input.calfSyncRecordId&&row.calvingId===id&&row.animalUid===input.calfAnimalUid&&!row.deletedAt).length!==1)throw new Error('CALVING_LINK_CONFLICT');
}
export async function syncCalving(id:string,input:SyncedCalvingRecord,conditions:Conditions={}) {
  if(!id.trim())throw new Error('INVALID_CALVING_ID');
  return withFarmLock(async()=>{
    const records=await readJson<SyncedCalvingRecord[]>(fileName,[]);
    const index=records.findIndex(record=>String(record.id)===id);
    const existing=index>=0?records[index]:undefined;
    if(existing?.deletedAt&&!input.deletedAt)throw new Error('CALVING_RECORD_DELETED');
    await validateLinks(id,input,existing);
    const synced=normalizeRecord({...input,id},existing);
    // An exact lost-ACK replay can safely return the committed revision.
    if(existing&&isDeepStrictEqual(content(normalizeRecord(existing,existing)),content(synced)))return normalizeRecord(existing,existing);
    const revision=existing?.cloudUpdatedAt??existing?.updatedAt;
    if(conditions.ifNoneMatch!==undefined&&existing||conditions.ifMatch!==undefined&&(!existing||conditions.ifMatch!==JSON.stringify(revision)))throw new Error('CALVING_SYNC_CONFLICT');
    if(portable(input)&&!existing&&!conditions.ifNoneMatch)throw new Error('CALVING_SYNC_CONFLICT');
    // Older writers may not overwrite a portable record except an exact replay.
    if(existing&&(portable(existing)||portable(input))&&!conditions.ifMatch)throw new Error('CALVING_SYNC_CONFLICT');
    if(existing&&validIsoDate(input.updatedAt)&&validIsoDate(existing.updatedAt)&&!conditions.ifMatch&&Date.parse(input.updatedAt!)<Date.parse(existing.updatedAt!))throw new Error('CALVING_SYNC_CONFLICT');
    synced.cloudUpdatedAt=new Date(Math.max(Date.now(),(Date.parse(revision||'')||0)+1)).toISOString();
    if(index>=0)records[index]=synced;else records.push(synced);
    await writeJson(fileName,records);
    return synced;
  });
}
