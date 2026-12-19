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
