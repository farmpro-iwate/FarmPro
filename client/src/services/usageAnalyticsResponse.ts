export const USAGE_NOTICE_VERSION = 1;
export type UsageConsent = {available:boolean; consentAvailable?:boolean; enabled:boolean; version:number; generation:string|null};
export const metricKeys = [
  'freeRegistered','cattleRegistered','recordedLast7Days','atLimit','standardViews',
  'standardViewers','standardConversions','consentingFree','snapshotCoverage','recordCohort','viewCohort',
] as const;
export type MetricKey = typeof metricKeys[number];
export type Metric = {status:'unmeasured';value:null}|{status:'measured';value:number};
export type UsageSummary = {
  available:boolean; startDay:number|null; coverageStartDay?:number|null; day:number; periodDays:number; unknownFree:number;
  consentReceptionCount?:number|null;
  metrics:Record<MetricKey,Metric>;
};
const object = (v:unknown):v is Record<string,unknown> => !!v && typeof v==='object' && !Array.isArray(v);
const count = (v:unknown):v is number => typeof v==='number' && Number.isSafeInteger(v) && v>=0;
const invalid = ():never => {throw new Error('利用状況の応答を確認できません');};
export function parseConsent(v:unknown):UsageConsent {
  if (!object(v) || typeof v.available!=='boolean' || typeof v.enabled!=='boolean' ||
      (v.consentAvailable!==undefined && typeof v.consentAvailable!=='boolean') ||
      (v.available && v.consentAvailable===false) ||
      v.version!==USAGE_NOTICE_VERSION || !(v.generation===null ||
        (typeof v.generation==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v.generation))) ||
      (v.enabled && v.available && v.generation===null) ||
      ((!v.enabled || !v.available) && v.generation!==null)) return invalid();
  return {available:v.available,consentAvailable:typeof v.consentAvailable==='boolean'?v.consentAvailable:v.available,enabled:v.enabled,version:v.version,generation:v.generation};
}
function metric(v:unknown):Metric {
  if (!object(v)) return invalid();
  if (v.status==='unmeasured' && v.value===null) return {status:'unmeasured',value:null};
  if (v.status==='measured' && count(v.value)) return {status:'measured',value:v.value};
  return invalid();
}
export function parseSummary(v:unknown,periodDays:number):UsageSummary {
  if (!object(v) || typeof v.available!=='boolean' || !count(v.day) || v.day>100000000 || v.periodDays!==periodDays ||
      !count(v.unknownFree) || !(v.startDay===null || (count(v.startDay) && v.startDay<=v.day)) ||
      !(v.consentReceptionCount===undefined || v.consentReceptionCount===null || (!v.available && count(v.consentReceptionCount))) ||
      !(v.coverageStartDay===undefined || v.coverageStartDay===null || (count(v.coverageStartDay) && v.coverageStartDay<=v.day+1)) ||
      !object(v.metrics)) return invalid();
  const raw=v.metrics;
  const metrics=Object.fromEntries(metricKeys.map(k=>[k,metric(raw[k])])) as Record<MetricKey,Metric>;
  if (!v.available && metricKeys.some(k=>metrics[k].status==='measured')) return invalid();
  if (v.unknownFree>0 && metrics.freeRegistered.status==='measured') return invalid();
  return {available:v.available,startDay:v.startDay,coverageStartDay:v.coverageStartDay??null,day:v.day,periodDays,unknownFree:v.unknownFree,consentReceptionCount:typeof v.consentReceptionCount==='number'?v.consentReceptionCount:null,metrics};
}
export function formatMetric(value:Metric|undefined):string {
  return value?.status==='measured'?value.value.toLocaleString('ja-JP'):'―';
}
export function formatJstDay(day:number|null):string {
  return day===null?'未開始':new Date(day*86400000).toISOString().slice(0,10);
}
