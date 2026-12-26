import {
  aggregateUsage, CONSENT_VERSION, parseUsageEvent, RETENTION_DAYS,
  type EligibleAccount,
} from './usageAnalyticsCore';
import {jstDay, UsageAnalyticsStore, usageKey} from './usageAnalyticsStore';
import {isUsageClassification,type UsageClassification,type UsageRosterEntry,type UsageRosterStore} from './usageAnalyticsRosterStore';

const validId = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(v);
const uuid = (v: unknown): v is string => typeof v === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
function exact(v: unknown, keys: string[]): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v) &&
    Object.keys(v).length === keys.length && keys.every(k=>Object.prototype.hasOwnProperty.call(v,k));
}
export type UsageConfig = {
  enabled: boolean;
  consentReception?: boolean;
  secret: string;
  reviewed: ReadonlySet<string>;
  excluded: ReadonlySet<string>;
};
export function readUsageConfig(env: Record<string,string|undefined>): UsageConfig | null {
  const secret = env.FARMPRO_USAGE_ANALYTICS_SECRET?.trim();
  if (!secret || secret.length < 32 || secret === env.FARMPRO_AUTH_SECRET?.trim()) return null;
  const parse = (value: string|undefined): Set<string>|null => {
    if (value === undefined) return null;
    const items = value.trim() === '' ? [] : value.split(',').map(s=>s.trim());
    if (items.some(v=>!validId(v)) || new Set(items).size !== items.length) return null;
    return new Set(items);
  };
  const reviewed = parse(env.FARMPRO_USAGE_REVIEWED_IDS);
  const excluded = parse(env.FARMPRO_USAGE_EXCLUDED_IDS);
  if (!reviewed || !excluded || [...excluded].some(id=>reviewed.has(id))) return null;
  const announced = env.FARMPRO_USAGE_NOTICE_VERSION === String(CONSENT_VERSION);
  const enabled = announced && env.FARMPRO_USAGE_ANALYTICS_ENABLED === 'true';
  return {enabled, consentReception: announced && (enabled || env.FARMPRO_USAGE_CONSENT_RECEPTION_ENABLED === 'true'), secret, reviewed, excluded};
}
type AccountRow = { id: string; farmId: string; active: boolean; plan?: 'free'|'standard'|'pro'; email?: string };
type Classified = { accounts: EligibleAccount[]; unknownFree: number; eligible: Set<string>; classifications:UsageRosterEntry[] };
/** Only trusted server-side account rows, never request data. The caller must
 * remove withdrawal-in-progress accounts before this projection. Do not persist
 * the source rows or return them to the analytics UI.
 */
export function classifyUsageAccounts(raw: unknown, config: UsageConfig,
  isOperator: (email: string)=>boolean, managed:ReadonlyMap<string,UsageClassification>=new Map()): Classified {
  if (!Array.isArray(raw)) throw new Error('USAGE_ROSTER_INVALID');
  const seen = new Set<string>();
  const result: Classified = {accounts:[],unknownFree:0,eligible:new Set(),classifications:[]};
  for (const row of raw) {
    if (!row || !validId(row.id) || !validId(row.farmId) || typeof row.active !== 'boolean' ||
        (row.plan !== undefined && !['free','standard','pro'].includes(row.plan)) ||
        seen.has(row.id)) throw new Error('USAGE_ROSTER_INVALID');
    seen.add(row.id);
    const a = row as AccountRow;
    const plan = a.plan ?? 'free';
    const knownExcluded = config.excluded.has(a.id) || a.farmId === 'farm-demo' ||
      (typeof a.email === 'string' && a.email.trim().length > 0 && isOperator(a.email));
    const key = usageKey(config.secret,a.id);
    // Explicit environment classifications are immutable safety pins.
    // Use an empty reviewed list for managed operation; missing managed state
    // can then only fall back to unreviewed, never to general.
    const pinnedGeneral=!knownExcluded && config.reviewed.has(a.id);
    const kind:UsageClassification=knownExcluded?'test':pinnedGeneral?'general':managed.get(key)??'unreviewed';
    if(!isUsageClassification(kind))throw Error('USAGE_ROSTER_INVALID');
    const unknown=kind==='unreviewed';
    if (unknown && a.active && plan === 'free') result.unknownFree++;
    const excluded=kind!=='general';
    result.classifications.push({accountId:a.id,kind,locked:knownExcluded||pinnedGeneral});
    result.accounts.push({key,active:a.active,plan,excluded});
    if (a.active && !excluded && plan === 'free') result.eligible.add(a.id);
  }
  return result;
}
export class UsageApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) { super(code); this.status=status; this.code=code; }
}
export type UsageActor = {id: string; operator: boolean};
type Deps = {config: UsageConfig|null; store: UsageAnalyticsStore; roster: ()=>Promise<Classified>; now: ()=>number; rosterStore?:UsageRosterStore};
const fail = (status:number, code:string): never => {throw new UsageApiError(status,code);};
export function createUsageApi(deps: Deps) {
  const config = deps.config;
  const day = ()=>jstDay(deps.now());
  const actorKey = (actor: UsageActor|null) => {
    if (!actor || !validId(actor.id)) return fail(401,'USAGE_AUTH_REQUIRED');
    if (!config) return fail(503,'USAGE_CONFIGURATION_UNAVAILABLE');
    return usageKey(config.secret,actor.id);
  };
  const consentReceptionOpen = () => config?.enabled === true || config?.consentReception === true;
  const requireEnabled = () => {
    if (!config?.enabled) return fail(503,'USAGE_COLLECTION_DISABLED');
  };
  const requireRosterOperator=(actor:UsageActor|null)=>{
    actorKey(actor);
    if(!actor!.operator)return fail(403,'USAGE_OPERATOR_REQUIRED');
    if(!deps.rosterStore)return fail(503,'USAGE_CONFIGURATION_UNAVAILABLE');
    return deps.rosterStore;
  };
  return {
    async classifications(actor:UsageActor|null){
      requireRosterOperator(actor);
      return {entries:(await deps.roster()).classifications};
    },
    async classify(actor:UsageActor|null,body:unknown){
      const store=requireRosterOperator(actor);
      if(!exact(body,['accountId','kind','expected'])||!validId(body.accountId)||
        !isUsageClassification(body.kind)||!isUsageClassification(body.expected))return fail(400,'USAGE_CLASSIFICATION_INVALID');
      const entry=(await deps.roster()).classifications.find(e=>e.accountId===body.accountId);
      if(!entry||entry.locked)return fail(403,'USAGE_CLASSIFICATION_LOCKED');
      if(entry.kind!==body.expected)return fail(409,'USAGE_CLASSIFICATION_CONFLICT');
      if(entry.kind===body.kind)return {entry};
      const key=usageKey(config!.secret,entry.accountId);
      // Under the shared operation gate, purge BEFORE changing eligibility.
      // If persistence of the new classification fails, consent may be gone
      // but no old observation or consent can be resurrected by this action.
      await deps.store.consent(key,false,day(),false);
      await store.set(key,body.kind);
      return {entry:{...entry,kind:body.kind}};
    },
    async status(actor: UsageActor|null) {
      const key = actorKey(actor);
      // Separate reception from event acceptance. Never issue a measurement
      // generation while collection is stopped, even after explicit consent.
      const eligible = consentReceptionOpen() && (await deps.roster()).eligible.has(actor!.id);
      const available = config!.enabled && eligible;
      const status = await deps.store.status(key);
      return {available, consentAvailable:eligible, ...status, generation:available ? status.generation : null};
    },
    async consent(actor: UsageActor|null, body: unknown) {
      const key = actorKey(actor);
      if (!exact(body,['enabled','version']) || typeof body.enabled !== 'boolean' ||
          body.version !== CONSENT_VERSION) return fail(400,'USAGE_CONSENT_INVALID');
      if (body.enabled) {
        if (!consentReceptionOpen()) return fail(503,'USAGE_COLLECTION_DISABLED');
        if (!(await deps.roster()).eligible.has(actor!.id)) return fail(403,'USAGE_NOT_ELIGIBLE');
      }
      const status=await deps.store.consent(key,body.enabled,day(),body.enabled,config!.enabled);
      return {...status,generation:config!.enabled?status.generation:null};
    },
    async event(actor: UsageActor|null, body: unknown) {
      const key = actorKey(actor);
      requireEnabled();
      if (!exact(body,['generation','event']) || !uuid(body.generation) ||
          !parseUsageEvent(body.event)) return fail(400,'USAGE_EVENT_INVALID');
      if (!(await deps.roster()).eligible.has(actor!.id)) return fail(403,'USAGE_NOT_ELIGIBLE');
      const accepted = await deps.store.record(key,body.event,day(),body.generation,true);
      if (!accepted) return fail(409,'USAGE_CONSENT_REQUIRED');
      return {accepted:true};
    },
    async summary(actor: UsageActor|null, periodDays: unknown) {
      actorKey(actor);
      if (!actor!.operator) return fail(403,'USAGE_OPERATOR_REQUIRED');
      if (typeof periodDays !== 'number' || !Number.isInteger(periodDays) ||
          periodDays < 1 || periodDays > RETENTION_DAYS) return fail(400,'USAGE_PERIOD_INVALID');
      const roster = await deps.roster();
      const now = day();
      // No aggregate nor maintenance writes before activation. A disabled
      // collection period must never look like a complete measured interval.
      if (!config!.enabled) return {available:false, startDay:null, day:now, periodDays,
        unknownFree:roster.unknownFree,
        consentReceptionCount:consentReceptionOpen()?await deps.store.countConsentingFree(roster.accounts,now):null,
        metrics:aggregateUsage(null,new Map(),{enabled:false,day:now,startDay:null,periodDays})};
      const result = await deps.store.summary(roster.accounts,now,periodDays);
      // A partial reviewed roster is not an exact Free registration total.
      if (roster.unknownFree) result.metrics.freeRegistered = {status:'unmeasured',value:null};
      return {...result,available:true,unknownFree:roster.unknownFree,
        scope:'reviewed-current-free-observed-only' as const};
    }
  };
}
