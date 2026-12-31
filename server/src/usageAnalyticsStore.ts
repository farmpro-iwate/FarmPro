import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  aggregateUsage, applyUsageEvent, CONSENT_VERSION, grantUsageConsent,
  parseUsageEvent, pruneUsage, RETENTION_DAYS, type EligibleAccount, type UsageState,
} from './usageAnalyticsCore';

const FILE = 'usage-v1.json';
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_DAILY_VIEWS = 100;
const DAY_MS = 86400000;
export const jstDay = (now: number) => Math.floor((now + 9 * 3600000) / DAY_MS);
const isDay = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
const isUuid = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
const isKey = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
function exact(v: unknown, required: string[], optional: string[] = []): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v) &&
    required.every(k => Object.prototype.hasOwnProperty.call(v,k)) &&
    Object.keys(v).every(k => required.includes(k) || optional.includes(k));
}
function validState(v: unknown): v is UsageState {
  if (!exact(v,['consent','views'],['snapshot','recordDay','conversionDays']) ||
      !exact(v.consent,['version','generation','day']) ||
      v.consent.version !== CONSENT_VERSION || !isUuid(v.consent.generation) || !isDay(v.consent.day) ||
      !Array.isArray(v.views)) return false;
  const day = v.consent.day;
  if (v.recordDay !== undefined && (!isDay(v.recordDay) || v.recordDay < day)) return false;
  if (v.snapshot !== undefined && (!exact(v.snapshot,['day','hasCattle','atLimit']) ||
      !isDay(v.snapshot.day) || v.snapshot.day < day ||
      typeof v.snapshot.hasCattle !== 'boolean' || typeof v.snapshot.atLimit !== 'boolean' ||
      (v.snapshot.atLimit && !v.snapshot.hasCattle))) return false;
  if (v.conversionDays !== undefined && (!Array.isArray(v.conversionDays) ||
      v.conversionDays.some(d=>!isDay(d) || d<day) ||
      new Set(v.conversionDays).size!==v.conversionDays.length)) return false;
  const ids = new Set<string>();
  for (const row of v.views) {
    if (!exact(row,['id','day']) || !isUuid(row.id) || !isDay(row.day) || row.day < day || ids.has(row.id)) return false;
    ids.add(row.id);
  }
  return true;
}
type Ledger = { version: 1; startDay: number | null; states: Record<string, UsageState>;
  coverageStartDay?:number|null; lastActiveDay?:number };
function validLedger(v: unknown): v is Ledger {
  return exact(v,['version','startDay','states'],['coverageStartDay','lastActiveDay']) && v.version === 1 &&
    (v.coverageStartDay===undefined || v.coverageStartDay===null || isDay(v.coverageStartDay)) &&
    (v.lastActiveDay===undefined || isDay(v.lastActiveDay)) &&
    (v.startDay === null || isDay(v.startDay)) && !!v.states && typeof v.states === 'object' &&
    !Array.isArray(v.states) && (v.startDay !== null || ((v.coverageStartDay===undefined || v.coverageStartDay===null) && v.lastActiveDay===undefined)) &&
    Object.entries(v.states).every(([k,s]) => isKey(k) && validState(s) && (v.startDay!==null ||
      (s.views.length===0 && s.snapshot===undefined && s.recordDay===undefined && (s.conversionDays?.length??0)===0)));
}
function beginMeasurement(ledger:Ledger,day:number,fullDay=false) {
  if(ledger.startDay!==null) return;
  ledger.startDay=day;
  ledger.coverageStartDay=fullDay?day:day+1;
  ledger.lastActiveDay=day;
}
function validAccounts(accounts:readonly EligibleAccount[]) {
  return Array.isArray(accounts) &&
    accounts.every(a=>a && isKey(a.key) && typeof a.active==='boolean' && typeof a.excluded==='boolean' && ['free','standard','pro'].includes(a.plan)) &&
    new Set(accounts.map(a=>a.key)).size===accounts.length;
}
/** No user ID is persisted. Dedicated secret must not be shared with auth or billing. */
export function usageKey(secret: string, userId: string) {
  if (secret.length < 32 || !/^[a-zA-Z0-9_-]{1,128}$/.test(userId))
    throw new Error('USAGE_CONFIGURATION_INVALID');
  return crypto.createHmac('sha256',secret).update('farmpro-usage-v1\0'+userId).digest('hex');
}
/** This adapter is single-process only; never point it at a farm or sync directory.
 * A shared per-path queue serializes all read-modify-write operations.
 */
const queues = new Map<string, Promise<void>>();
export class UsageAnalyticsStore {
  private readonly dir: string;
  constructor(directory: string) {
    if (!path.isAbsolute(directory)) throw new Error('USAGE_CONFIGURATION_INVALID');
    this.dir = path.resolve(directory);
    if (path.basename(this.dir) !== 'usage-analytics') throw new Error('USAGE_CONFIGURATION_INVALID');
  }
  private async lock<T>(action: () => Promise<T>): Promise<T> {
    const prior = queues.get(this.dir) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>(resolve => { release = resolve; });
    const tail = prior.then(() => next);
    queues.set(this.dir,tail);
    await prior;
    try { return await action(); }
    finally { release(); if (queues.get(this.dir) === tail) queues.delete(this.dir); }
  }
  private async read(): Promise<Ledger> {
    try {
      const parent = await fs.realpath(path.dirname(this.dir));
      if (parent !== path.dirname(this.dir)) throw new Error('USAGE_STORAGE_UNAVAILABLE');
      const dir = await fs.lstat(this.dir);
      if (!dir.isDirectory() || dir.isSymbolicLink() || (dir.mode & 0o077)) throw new Error('USAGE_STORAGE_UNAVAILABLE');
      const stat = await fs.lstat(path.join(this.dir,FILE));
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES || (stat.mode & 0o077))
        throw new Error('USAGE_STORAGE_UNAVAILABLE');
      const value: unknown = JSON.parse(await fs.readFile(path.join(this.dir,FILE),'utf8'));
      if (!validLedger(value)) throw new Error('USAGE_STORAGE_UNAVAILABLE');
      return value;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {version:1,startDay:null,states:{}};
      throw new Error('USAGE_STORAGE_UNAVAILABLE');
    }
  }
  private async write(value: Ledger) {
    const serialized = JSON.stringify(value);
    if (Buffer.byteLength(serialized) > MAX_BYTES || !validLedger(value)) throw new Error('USAGE_STORAGE_UNAVAILABLE');
    const parent = await fs.realpath(path.dirname(this.dir));
    if (parent !== path.dirname(this.dir)) throw new Error('USAGE_STORAGE_UNAVAILABLE');
    await fs.mkdir(this.dir,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});
    const dir = await fs.lstat(this.dir);
    if (!dir.isDirectory() || dir.isSymbolicLink() || (dir.mode & 0o077)) throw new Error('USAGE_STORAGE_UNAVAILABLE');
    const temp = path.join(this.dir,crypto.randomUUID()+'.tmp');
    try {
      await fs.writeFile(temp,serialized,{flag:'wx',mode:0o600});
      await fs.rename(temp,path.join(this.dir,FILE));
    } finally { await fs.unlink(temp).catch(e=>{if(e.code!=='ENOENT')throw e;}); }
  }
  async status(key: string) {
    if (!isKey(key)) throw new Error('USAGE_KEY_INVALID');
    return this.lock(async()=>{
      const row = (await this.read()).states[key];
      return {enabled: !!row, version: CONSENT_VERSION, generation: row?.consent.generation ?? null};
    });
  }
  /** Explicit opt-in, not an automatic event. Existing grant is idempotent.
   * Caller must validate current explanation version and eligibility before calling.
   */
  async consent(key: string, on: boolean, day: number, eligible: boolean, collecting=true) {
    if (!isKey(key) || !isDay(day)) throw new Error('USAGE_KEY_INVALID');
    return this.lock(async()=>{
      const ledger = await this.read();
      const old = ledger.states[key];
      if (on) {
        if (!eligible) throw new Error('USAGE_NOT_ELIGIBLE');
        const starting=collecting && ledger.startDay===null;
        const firstGrant=Object.keys(ledger.states).length===0;
        if (!old) ledger.states[key] = grantUsageConsent(day,crypto.randomUUID());
        if(starting) beginMeasurement(ledger,day,firstGrant);
        if(!old || starting) await this.write(ledger);
      } else if (old) {
        delete ledger.states[key];
        await this.write(ledger);
      }
      return {enabled: on, version: CONSENT_VERSION,
        generation: on ? ledger.states[key].consent.generation : null};
    });
  }
  async record(key: string, event: unknown, day: number, generation: string, eligible: boolean) {
    if (!isKey(key) || !isDay(day) || !isUuid(generation)) throw new Error('USAGE_EVENT_INVALID');
    const parsed = parseUsageEvent(event);
    if (!parsed) throw new Error('USAGE_EVENT_INVALID');
    return this.lock(async()=>{
      const ledger = await this.read();
      const old = ledger.states[key];
      if (!eligible || !old || old.consent.generation !== generation || day < old.consent.day) return false;
      const next = applyUsageEvent(old,parsed,{day,generation,eligible,enabled:true});
      if (!next) return false;
      if (next.views.filter(v=>v.day===day).length > MAX_DAILY_VIEWS) throw new Error('USAGE_RATE_LIMIT');
      beginMeasurement(ledger,day);
      ledger.states[key] = next;
      await this.write(ledger);
      return true;
    });
  }
  /** Server-only, called after a confirmed plan write. No public event type.
   * Revocation and expiry use the same independent store and queue. */
  async recordConversion(key:string, day:number, eligible:boolean) {
    if (!isKey(key) || !isDay(day)) throw new Error('USAGE_EVENT_INVALID');
    return this.lock(async()=>{
      const ledger=await this.read();
      const old=ledger.states[key];
      if(!eligible || !old || day<old.consent.day) return false;
      const next=pruneUsage(old,day);
      next.conversionDays=[...new Set([...(next.conversionDays??[]),day])].sort((a,b)=>a-b);
      beginMeasurement(ledger,day);
      ledger.states[key]=next;
      await this.write(ledger);
      return true;
    });
  }
  /** Independent retention/coverage maintenance; no creation before consent.
   * A restart, pause or missing calendar day breaks the observation window.
   * A failed roster read leaves membership untouched but expires observations.
   */
  async maintain(day:number,enabled:boolean,restarted:boolean,
    readAccounts?:()=>Promise<readonly EligibleAccount[]>):Promise<void>{
    if(!isDay(day)) throw new Error('USAGE_PERIOD_INVALID');
    await this.lock(async()=>{
      const ledger=await this.read();
      if(ledger.startDay===null && Object.keys(ledger.states).length===0) return;
      const before=JSON.stringify(ledger);
      let keep:Set<string>|undefined;
      if(readAccounts){
        try{
          const accounts=await readAccounts();
          if(!validAccounts(accounts)) throw new Error('USAGE_ROSTER_INVALID');
          keep=new Set(accounts.filter(a=>a.active&&!a.excluded).map(a=>a.key));
        }catch{/* only expiry is safe with unavailable roster */}
      }
      for(const key of Object.keys(ledger.states)){
        if(keep && !keep.has(key)) delete ledger.states[key];
        else ledger.states[key]=pruneUsage(ledger.states[key],day);
      }
      if(!enabled){ledger.coverageStartDay=null;delete ledger.lastActiveDay;}
      else if(ledger.startDay!==null || Object.keys(ledger.states).length>0){
        beginMeasurement(ledger,day);
        if(restarted || ledger.coverageStartDay==null || ledger.lastActiveDay===undefined ||
           ledger.lastActiveDay<day-1 || ledger.lastActiveDay>day) ledger.coverageStartDay=day+1;
        ledger.lastActiveDay=day;
      }
      if(before!==JSON.stringify(ledger)) await this.write(ledger);
    });
  }
  /** Consent receipt count only. Read-only; no observation, coverage or file creation. */
  async countConsentingFree(accounts:readonly EligibleAccount[],day:number):Promise<number>{
    if(!isDay(day) || !validAccounts(accounts)) throw new Error('USAGE_ROSTER_INVALID');
    return this.lock(async()=>{
      const ledger=await this.read();
      return accounts.filter(a=>a.active&&!a.excluded&&a.plan==='free'&&
        ledger.states[a.key]&&ledger.states[a.key].consent.day<=day).length;
    });
  }
  /** Caller must provide a complete, validated account roster including inactive
   * and paid accounts. Missing roster means fail closed, never delete from partial data.
   */
  async summary(accounts: readonly EligibleAccount[], day: number, periodDays: number) {
    if (!isDay(day) || !Number.isInteger(periodDays) || periodDays < 1 || periodDays > RETENTION_DAYS ||
        !validAccounts(accounts)) throw new Error('USAGE_ROSTER_INVALID');
    return this.lock(async()=>{
      const ledger = await this.read();
      const keep = new Set(accounts.filter(a=>!a.excluded && a.active).map(a=>a.key));
      for (const key of Object.keys(ledger.states)) {
        if (!keep.has(key)) delete ledger.states[key];
        else ledger.states[key] = pruneUsage(ledger.states[key],day);
      }
      // Consent-only grants do not establish a measurement date. This method
      // is reached only after collection activation; begin with a conservative coverage window.
      if(ledger.startDay===null && Object.keys(ledger.states).length>0) beginMeasurement(ledger,day);
      // No file creation on a mere read before the first grant.
      if (ledger.startDay !== null) await this.write(ledger);
      const coverageStartDay=ledger.lastActiveDay!==undefined && ledger.lastActiveDay>=day-1 &&
        ledger.lastActiveDay<=day?ledger.coverageStartDay??null:null;
      return {startDay:ledger.startDay,coverageStartDay,day,periodDays,
        metrics:aggregateUsage(accounts,new Map(Object.entries(ledger.states)),
          {enabled:true,day,startDay:ledger.startDay,coverageStartDay,periodDays})};
    });
  }
}
