// Shared wire format for the isolated migration experiment, not a live UID writer.
export type ShadowLedger = 'cattle' | 'calves';
export type ShadowRow = Record<string, unknown>;
export type ShadowCloudEntry = { ledger: ShadowLedger; syncId: string; proposedUid: string; revision: string };
export type ShadowManifest = { operationId: string; cloudDigest: string; entries: ShadowCloudEntry[] };
export type ShadowReceipt = { version: 1; farmId: string; generation: number; manifest: ShadowManifest | null;
  lastOperationId: string | null; lastClearTarget?: string };
export type ShadowStatus = ShadowReceipt & { cloudDigest: string; current: boolean };
export const shadowUuid = (v: unknown): v is string => typeof v === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
export const shadowDigest = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
export const syntheticShadowFarm = (v: unknown): v is string => typeof v === 'string' && /^synthetic-[a-z0-9-]{1,90}$/.test(v);
export const shadowStable = (ledger: ShadowLedger,v: unknown): v is string => typeof v==='string' && (ledger==='cattle'?
  /^idn:\d{10}$/.test(v):/^(?:manual-calf:|calving:)(?!\d+$)[A-Za-z0-9_-]{1,128}$/.test(v));
const bad = (): never => { throw new Error('SHADOW_INVALID'); };
export function shadowCanonical(value: unknown): string {
  if (value===null || typeof value==='string' || typeof value==='boolean' ||
      typeof value==='number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) {
    if (Object.keys(value).length!==value.length) return bad();
    return '['+Array.from(value,shadowCanonical).join(',')+']';
  }
  if (value && typeof value==='object' &&
      (Object.getPrototypeOf(value)===Object.prototype || Object.getPrototypeOf(value)===null)) {
    const row=value as ShadowRow;
    return '{'+Object.keys(row).sort().map(k=>JSON.stringify(k)+':'+shadowCanonical(row[k])).join(',')+'}';
  }
  return bad();
}
// IDB getAll has key order; JSON record-sync files may have insertion order.
export function shadowRowsCanonical(rows: readonly ShadowRow[]): string {
  if (!Array.isArray(rows)) return bad();
  return '['+rows.map(row=>{
    if (!row || typeof row!=='object'||Array.isArray(row)||
        !(typeof row.id==='string'&&row.id.length>0||typeof row.id==='number'&&Number.isSafeInteger(row.id))) return bad();
    return shadowCanonical(row);
  }).sort().join(',')+']';
}
// Exact current cloud record stores; legacy files and attachments are not
// interpreted. The isolation fixture must explicitly seed each source.
export const shadowCloudHistoryFiles={
  sales:'sales-sync.json',calvings:'calvings.json',breeding:'breedings.json',treatments:'treatments-sync.json',
  expenses:'expenses-sync.json',feedInventory:'feed-inventory-sync.json',activityRecords:'activity-records-sync.json',
  vaccines:'vaccines-sync.json',blvTests:'blv-tests-sync.json',feedingAlertActions:'feeding-alert-actions-sync.json',
  fatteningTransitions:'fattening-transitions-sync.json',schedules:'schedules-sync.json',feedings:'feedings-sync.json',
  settlements:'settlement-sync.json',
} as const;
export function shadowCloudCanonical(cattle:readonly ShadowRow[],calves:readonly ShadowRow[],
  histories:Readonly<Record<string,readonly ShadowRow[]>>) {
  const parts=Object.keys(shadowCloudHistoryFiles).sort().map(k=>{
    const rows=histories[k];
    if (!Array.isArray(rows)) return bad();
    // Settlement bundles have no top-level id. Preserve the entire bundle,
    // including nested expense order; all other stores have record IDs.
    const value=k==='settlements'?'['+rows.map(shadowCanonical).sort().join(',')+']':shadowRowsCanonical(rows);
    return JSON.stringify(k)+':'+value;
  });
  return '{"calves":'+shadowRowsCanonical(calves)+',"cattle":'+shadowRowsCanonical(cattle)+',"histories":{'+parts.join(',')+'}}';
}
export function validShadowManifest(v: unknown): v is ShadowManifest {
  if (!v||typeof v!=='object'||Array.isArray(v)) return false;
  const m=v as ShadowManifest;
  if (Object.keys(m).sort().join(',')!=='cloudDigest,entries,operationId'||!shadowUuid(m.operationId)||
      !shadowDigest(m.cloudDigest)||!Array.isArray(m.entries)||!m.entries.length||m.entries.length>100) return false;
  const keys=new Set<string>(),uids=new Set<string>();
  return m.entries.every(e=>{
    if (!e||typeof e!=='object'||Object.keys(e).sort().join(',')!=='ledger,proposedUid,revision,syncId'||
        !['cattle','calves'].includes(e.ledger)||!shadowStable(e.ledger,e.syncId)||!shadowUuid(e.proposedUid)||
        typeof e.revision!=='string'||!Number.isFinite(Date.parse(e.revision))||keys.has(e.ledger+':'+e.syncId)||uids.has(e.proposedUid)) return false;
    keys.add(e.ledger+':'+e.syncId);uids.add(e.proposedUid);return true;
  });
}
export function validShadowReceipt(v: unknown,farmId:string): v is ShadowReceipt {
  if (!v||typeof v!=='object'||Array.isArray(v)) return false;
  const s=v as ShadowReceipt;
  return s.version===1&&s.farmId===farmId&&Number.isSafeInteger(s.generation)&&s.generation>=0&&
    (s.generation===0?s.lastOperationId===null&&s.manifest===null&&s.lastClearTarget===undefined:
      shadowUuid(s.lastOperationId)&&(s.manifest===null?shadowUuid(s.lastClearTarget)&&s.lastClearTarget!==s.lastOperationId:
      s.lastClearTarget===undefined&&validShadowManifest(s.manifest)&&s.manifest.operationId===s.lastOperationId));
}
