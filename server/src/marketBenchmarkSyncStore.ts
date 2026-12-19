import fs from 'node:fs/promises';
import path from 'node:path';
import { currentFarmId } from './farmContext';
import { atomicWrite, lifecycleLock, safeId, strictRead, withdrawalCompletions } from './accountLifecycle';

const prefix = 'maternal-market-average:v1:';
const file = 'market-benchmark-sync.json';
export type MarketReferenceValues = {
  id: string; market: string; date: string; sex: '雄' | '去勢' | '雌';
  averageYen: number | null; overallAverageYen: number | null;
  averageWeightKg: number | null; overallAverageWeightKg: number | null;
  taxBasis: '税込' | '税抜' | null; source: string;
};
export type CloudMarketReference = MarketReferenceValues & { revision: number };

const validNumber = (v: unknown, integer: boolean) => v === null ||
  (typeof v === 'number' && Number.isFinite(v) && v > 0 && (!integer || Number.isSafeInteger(v)));
const validDate = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
const normalizeMarket = (v: string) => v.normalize('NFKC').trim().replace(/\s+/g, ' ');
function parseValues(input: unknown): MarketReferenceValues {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('MARKET_INVALID');
  const r = input as MarketReferenceValues;
  const keys = ['id','market','date','sex','averageYen','overallAverageYen','averageWeightKg','overallAverageWeightKg','taxBasis','source'];
  if (Object.keys(r).length !== keys.length || Object.keys(r).some(k => !keys.includes(k)) ||
      typeof r.market !== 'string' || !r.market || r.market.length > 200 || normalizeMarket(r.market) !== r.market ||
      !validDate(r.date) || !['雄','去勢','雌'].includes(r.sex) ||
      r.id !== prefix + JSON.stringify([r.date,r.market,r.sex]) ||
      !validNumber(r.averageYen,true) || !validNumber(r.overallAverageYen,true) ||
      !validNumber(r.averageWeightKg,false) || !validNumber(r.overallAverageWeightKg,false) ||
      [r.averageYen,r.overallAverageYen,r.averageWeightKg,r.overallAverageWeightKg].every(v=>v===null) ||
      !['税込','税抜',null].includes(r.taxBasis) ||
      ((r.averageYen !== null || r.overallAverageYen !== null) && r.taxBasis === null) ||
      typeof r.source !== 'string' || r.source.length > 200) throw new Error('MARKET_INVALID');
  // Explicit projection: never send or persist a device-local sale confirmation.
  return {id:r.id,market:r.market,date:r.date,sex:r.sex,averageYen:r.averageYen,
    overallAverageYen:r.overallAverageYen,averageWeightKg:r.averageWeightKg,
    overallAverageWeightKg:r.overallAverageWeightKg,taxBasis:r.taxBasis,source:r.source};
}

async function safeDir(root: string, relative: string, create: boolean) {
  const dir=path.join(root,relative);
  try { const stat=await fs.lstat(dir); if(!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('MARKET_STORAGE'); }
  catch(error) {
    if((error as NodeJS.ErrnoException).code!=='ENOENT') throw error;
    if(create) await fs.mkdir(dir,{recursive:false,mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});
    else return;
    const stat=await fs.lstat(dir); if(!stat.isDirectory()||stat.isSymbolicLink()) throw new Error('MARKET_STORAGE');
  }
}
async function inFarm<T>(farmId:string, action:(root:string, relative:string, rows:CloudMarketReference[])=>Promise<T>) {
  if(!safeId(farmId)||farmId!==currentFarmId()) throw new Error('MARKET_FARM_MISMATCH');
  return lifecycleLock(async root=>{
    if((await withdrawalCompletions(root)).some(r=>r.farmId===farmId)) throw new Error('MARKET_FARM_MISMATCH');
    await safeDir(root,'farms',false); await safeDir(root,'farms/'+farmId,false);
    const relative='farms/'+farmId+'/'+file;
    const raw:unknown=await strictRead(root,relative,true);
    if(raw!==undefined && !Array.isArray(raw)) throw new Error('MARKET_STORAGE');
    const rows:CloudMarketReference[]=[]; const ids=new Set<string>();
    for(const row of (raw??[]) as unknown[]) {
      if(!row||typeof row!=='object'||Array.isArray(row))throw new Error('MARKET_STORAGE');
      const {revision,...values}=row as CloudMarketReference;
      if(!Number.isSafeInteger(revision)||revision<1) throw new Error('MARKET_STORAGE');
      let parsed:MarketReferenceValues; try{parsed=parseValues(values);}catch{throw new Error('MARKET_STORAGE');}
      if(ids.has(parsed.id))throw new Error('MARKET_STORAGE');
      ids.add(parsed.id); rows.push({...parsed,revision});
    }
    return action(root,relative,rows);
  });
}
export function listMarketReferences(farmId:string) {
  return inFarm(farmId,async(_root,_relative,rows)=>rows);
}
export async function saveMarketReference(farmId:string, input:unknown, expectedRevision:unknown) {
  const values=parseValues(input);
  if(expectedRevision!==null && (typeof expectedRevision!=='number'||!Number.isSafeInteger(expectedRevision)||expectedRevision<1)) throw new Error('MARKET_INVALID');
  return inFarm(farmId,async(root,relative,rows)=>{
    const index=rows.findIndex(row=>row.id===values.id);
    const old=rows[index];
    if(old) {
      const {revision,...oldValues}=old;
      // Retry after a lost ACK: identical values are already saved; no new revision.
      if(JSON.stringify(oldValues)===JSON.stringify(values))return old;
    }
    if((old?.revision??null)!==expectedRevision)throw new Error('MARKET_CONFLICT');
    if(old?.revision===Number.MAX_SAFE_INTEGER)throw new Error('MARKET_STORAGE');
    const saved={...values,revision:(old?.revision??0)+1};
    if(index<0)rows.push(saved);else rows[index]=saved;
    await fs.mkdir(root,{recursive:true});
    await safeDir(root,'farms',true); await safeDir(root,'farms/'+farmId,true);
    await atomicWrite(root,relative,rows);
    return saved;
  });
}

/** Separate v2 confirmation sets. v1 reference payload and file stay unchanged.
 * A set is a farm-scoped replacement with CAS; an empty set preserves revocation. */
export type MarketConfirmationProof = {
  version: 1; saleSyncId: string; targetNumber: string; birthday: string;
  date: string; market: string; sex: MarketReferenceValues['sex']; price: number;
  taxBasis: '税込' | '税抜'; averageYen: number | null; overallAverageYen: number | null;
};
export type MarketConfirmationSet = {
  id: string; referenceRevision: number; revision: number; proofs: MarketConfirmationProof[];
};
const confirmationFile = 'market-confirmation-sync-v2.json';
const validRevision = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const boundedText = (v: unknown, max: number): v is string =>
  typeof v === 'string' && !!v && v.trim() === v && v.length <= max;
const exactKeys = (v: object, keys: string[]) =>
  Object.keys(v).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(v,k));
function parseProof(input: unknown, id: string): MarketConfirmationProof {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      !exactKeys(input,['version','saleSyncId','targetNumber','birthday','date','market','sex','price','taxBasis','averageYen','overallAverageYen']))
    throw new Error('MARKET_INVALID');
  const p = input as MarketConfirmationProof;
  if (p.version !== 1 || !boundedText(p.saleSyncId,300) || !boundedText(p.targetNumber,128) ||
      !validDate(p.birthday) || !validDate(p.date) || p.birthday > p.date ||
      !boundedText(p.market,200) || normalizeMarket(p.market) !== p.market ||
      !['雄','去勢','雌'].includes(p.sex) || id !== prefix + JSON.stringify([p.date,p.market,p.sex]) ||
      !Number.isSafeInteger(p.price) || p.price < 0 || !['税込','税抜'].includes(p.taxBasis) ||
      !validNumber(p.averageYen,true) || !validNumber(p.overallAverageYen,true) ||
      p.averageYen === null && p.overallAverageYen === null) throw new Error('MARKET_INVALID');
  return {version:1,saleSyncId:p.saleSyncId,targetNumber:p.targetNumber,birthday:p.birthday,date:p.date,
    market:p.market,sex:p.sex,price:p.price,taxBasis:p.taxBasis,averageYen:p.averageYen,overallAverageYen:p.overallAverageYen};
}
function parseProofs(raw: unknown, id: string): MarketConfirmationProof[] {
  if (!Array.isArray(raw) || raw.length > 1000) throw new Error('MARKET_INVALID');
  const proofs = raw.map(p => parseProof(p,id)).sort((a,b)=>a.saleSyncId < b.saleSyncId ? -1 : a.saleSyncId > b.saleSyncId ? 1 : 0);
  if (new Set(proofs.map(p=>p.saleSyncId)).size !== proofs.length) throw new Error('MARKET_INVALID');
  return proofs;
}
function matchesReference(set: MarketConfirmationSet, ref: CloudMarketReference) {
  return set.referenceRevision === ref.revision && set.proofs.every(p =>
    p.taxBasis === ref.taxBasis && p.averageYen === ref.averageYen && p.overallAverageYen === ref.overallAverageYen);
}
async function readConfirmationSets(root: string, farmId: string, refs: CloudMarketReference[]): Promise<MarketConfirmationSet[]> {
  const raw: unknown = await strictRead(root,'farms/'+farmId+'/'+confirmationFile,true);
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error('MARKET_STORAGE');
  const ids = new Set<string>(), sets: MarketConfirmationSet[] = [];
  for (const value of raw) {
    try {
      if (!value || typeof value !== 'object' || Array.isArray(value) ||
          !exactKeys(value,['id','referenceRevision','revision','proofs'])) throw new Error();
      const {id,referenceRevision,revision,proofs} = value as MarketConfirmationSet;
      const ref=refs.find(r=>r.id===id);
      if (!ref || ids.has(id) || !validRevision(referenceRevision) || !validRevision(revision) || referenceRevision>ref.revision) throw new Error();
      const set={id,referenceRevision,revision,proofs:parseProofs(proofs,id)};
      if (referenceRevision===ref.revision && !matchesReference(set,ref)) throw new Error();
      ids.add(id); sets.push(set);
    } catch { throw new Error('MARKET_STORAGE'); }
  }
  return sets;
}
export function listMarketConfirmationSets(farmId: string) {
  return inFarm(farmId, async(root,_relative,refs)=>
    (await readConfirmationSets(root,farmId,refs)).map(set=>{
      const current=refs.find(ref=>ref.id===set.id)!;
      // Old revisions are invalidated even if a new v1 client has not shared a set.
      return set.referenceRevision===current.revision ? set : {...set,referenceRevision:current.revision,proofs:[]};
    }));
}
export function saveMarketConfirmationSet(farmId: string, input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      !exactKeys(input,['id','referenceRevision','expectedRevision','proofs'])) throw new Error('MARKET_INVALID');
  const {id,referenceRevision,expectedRevision,proofs:raw} = input as Record<string,unknown>;
  if (!boundedText(id,500) || !validRevision(referenceRevision) ||
      expectedRevision!==null && !validRevision(expectedRevision)) throw new Error('MARKET_INVALID');
  const proofs=parseProofs(raw,id);
  return inFarm(farmId,async(root,_relative,refs)=>{
    const ref=refs.find(r=>r.id===id);
    if (!ref || ref.revision!==referenceRevision) throw new Error('MARKET_CONFLICT');
    const sets=await readConfirmationSets(root,farmId,refs);
    const index=sets.findIndex(s=>s.id===id), old=sets[index];
    const next:MarketConfirmationSet={id,referenceRevision,revision:(old?.revision??0)+1,proofs};
    if (!matchesReference(next,ref)) throw new Error('MARKET_INVALID');
    // Lost ACK retry is safe only for the identical current state.
    if (old?.referenceRevision===referenceRevision && JSON.stringify(old.proofs)===JSON.stringify(proofs)) return old;
    if ((old?.revision??null)!==expectedRevision) throw new Error('MARKET_CONFLICT');
    if (!validRevision(next.revision)) throw new Error('MARKET_STORAGE');
    // Reference must already exist, so the farm directory is present under the same lifecycle lock.
    if(index<0)sets.push(next);else sets[index]=next;
    await atomicWrite(root,'farms/'+farmId+'/'+confirmationFile,sets);
    return next;
  });
}
