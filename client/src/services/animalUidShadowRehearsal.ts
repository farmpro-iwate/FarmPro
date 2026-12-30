import { previewExtendedAnimalHistory } from './animalUidExtendedHistoryPreview';
import { auditAnimalUidLegacyRevision, type FullMigrationSnapshot } from './animalUidLegacyRevisionAudit';
import { planAnimalUidMigration, type MigrationLedger, type MigrationSource, type MigrationRef } from './animalUidMigrationPlan';
import { validAnimalUid } from './animalUidIdentity';
import { auditAnimalUidRelatedReferences } from './animalUidRelatedReferenceAudit';

type Row = Record<string, unknown>;
type Selection = { ledger: MigrationLedger; syncId: string; proposedUid: string };
type ShadowEntry = Readonly<Selection & { source: MigrationSource; localId: string | number; revision: string }>;
type LocalHistory = Readonly<Record<string, readonly Row[]>> & { sales: readonly Row[]; calvings: readonly Row[] };
export type ShadowRehearsalState = {
  scope: 'synthetic-shadow-rehearsal-only';
  farmId: string;
  snapshots: readonly FullMigrationSnapshot[];
  histories: Readonly<Record<MigrationSource, LocalHistory>>;
  shadow: readonly ShadowEntry[];
};

const sources = ['pc', 'phone', 'cloud'] as const;
const ledgerKeys = ['cattle','calves'] as const;
const metadata = new Set(['id','syncId','syncRecordId','legacyId','cloudUpdatedAt','cloudSyncPending',
  'syncWarning','animalSyncOrigin','animalSyncBase','animalSyncAttempt']);
const requiredHistory = ['sales','calvings','breeding','treatments','expenses','feedInventory','activityRecords','vaccines'];
const fail = (): never => { throw new Error('仮移行の安全条件を満たしていません。元の記録は変更していません。'); };
// Reject non-JSON, sparse arrays and missing/undefined ambiguity instead of
// silently normalizing any evidence. Full raw fixture equality is checked.
function canonical(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' ||
      typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) {
    if (Object.keys(value).length !== value.length) return fail();
    return '[' + Array.from(value, canonical).join(',') + ']';
  }
  if (value && typeof value === 'object' &&
      (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    const row = value as Row;
    return '{' + Object.keys(row).sort().map(k => JSON.stringify(k) + ':' + canonical(row[k])).join(',') + '}';
  }
  return fail();
}
const copy = <T>(value: T): T => JSON.parse(canonical(value)) as T;
function rowAt(state: ShadowRehearsalState, ref: MigrationRef) {
  return state.snapshots.find(s => s.source === ref.source)![ref.ledger][ref.rowIndex];
}
function syncId(row: Row, source: MigrationSource, ledger: MigrationLedger) {
  return source === 'cloud' ? row.id : ledger === 'calves' ? row.syncRecordId : row.syncId;
}
const validStable = (ledger: MigrationLedger, id: string) =>
  ledger === 'cattle' ? /^idn:\d{10}$/.test(id) : /^(?:manual-calf:|calving:)\S+$/.test(id);
const validTime = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));
const business = (row: Row) => canonical(Object.fromEntries(Object.entries(row).filter(([k]) => !metadata.has(k))));
function strictGroup(state: ShadowRehearsalState, refs: readonly MigrationRef[], selection: Selection) {
  if (refs.length !== 3 || new Set(refs.map(r => r.source)).size !== 3 ||
      refs.some(r => r.ledger !== selection.ledger)) return fail();
  const rows = refs.map(ref => ({ ref, row: rowAt(state,ref), captured: state.snapshots.find(s=>s.source===ref.source)!.capturedAt }));
  const first = rows[0].row;
  const birth = first.birthday ?? first.birthDate;
  if (typeof first.identificationNumber !== 'string' || !/^\d{10}$/.test(first.identificationNumber) ||
      typeof birth !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(birth) || !validTime(birth) ||
      new Date(birth+'T00:00:00Z').toISOString().slice(0,10)!==birth ||
      !validTime(first.cloudUpdatedAt) || !validTime(first.createdAt) || !validTime(first.updatedAt)) return fail();
  for (const {ref,row,captured} of rows) {
    if (syncId(row,ref.source,ref.ledger) !== selection.syncId || row.animalUid !== undefined ||
        row.deletedAt !== undefined && row.deletedAt !== '' ||
        row.identificationNumber !== first.identificationNumber || (row.birthday ?? row.birthDate) !== birth ||
        row.cloudUpdatedAt !== first.cloudUpdatedAt || row.updatedAt !== first.updatedAt ||
        Date.parse(first.cloudUpdatedAt) > Date.parse(captured) || Date.parse(first.updatedAt) > Date.parse(captured) ||
        Date.parse(first.updatedAt) > Date.parse(first.cloudUpdatedAt) ||
        row.cloudSyncPending !== undefined && row.cloudSyncPending !== false ||
        ['animalSyncOrigin','animalSyncBase','animalSyncAttempt','syncWarning','sourceCalfId','promotedCattleId','sourceCalfSyncId'].some(k=>row[k]!==undefined) ||
        business(row) !== business(first)) return fail();
  }
  return rows.map(({ref,row}):ShadowEntry=>({
    ledger:selection.ledger,syncId:selection.syncId,proposedUid:selection.proposedUid.toLowerCase(),
    source:ref.source,localId:ref.id,revision:row.cloudUpdatedAt as string,
  }));
}

/**
 * Off-line rehearsal ONLY. No database, storage, fetch, UID generation, existing
 * row edits or ACK repair. Accept only explicitly named synthetic fixtures.
 * The sidecar has a separate namespace; no production reader is attached.
 * A whole-snapshot compare-and-swap models stale-data rejection; real storage
 * atomicity, authentication and server/device coordination are NOT implied.
 */
export function prepareAnimalUidShadowRehearsal(initial: ShadowRehearsalState, selected: readonly Selection[]) {
  if (initial.scope !== 'synthetic-shadow-rehearsal-only' ||
      !/^synthetic-[a-z0-9-]+$/.test(initial.farmId) || initial.shadow.length ||
      !selected.length || initial.snapshots.some(s=>s.farmId!==initial.farmId)) return fail();
  const original = copy(initial);
  for (const source of sources) {
    const history = original.histories[source];
    if (!history || requiredHistory.some(k=>!Array.isArray(history[k]))) return fail();
    // Local IDs in cloud history are sender-local and never interpreted.
    if (source !== 'cloud') {
      const snapshot = original.snapshots.find(s=>s.source===source);
      if (!snapshot || auditAnimalUidRelatedReferences({cattle:snapshot.cattle,calves:snapshot.calves,
        sales:history.sales,calvings:history.calvings}).requiresReview) return fail();
    }
  }
  const plan = planAnimalUidMigration(initial.farmId,original.snapshots);
  const legacy = auditAnimalUidLegacyRevision(initial.farmId,original.snapshots);
  const seenIds = new Set<string>(), seenUids = new Set<string>(), entries: ShadowEntry[]=[];
  const existingUids = new Set(original.snapshots.flatMap(s=>ledgerKeys.flatMap(k=>s[k].map(r=>r.animalUid)))
    .filter(validAnimalUid).map(uid=>uid.toLowerCase()));
  for (const selection of selected) {
    if (!ledgerKeys.includes(selection.ledger) || !validStable(selection.ledger,selection.syncId) ||
        !validAnimalUid(selection.proposedUid)) return fail();
    const key = selection.ledger+':'+selection.syncId, uid = selection.proposedUid.toLowerCase();
    if (seenIds.has(key)||seenUids.has(uid)||existingUids.has(uid)) return fail();
    seenIds.add(key);seenUids.add(uid);
    const groups=plan.groups.map((g,i)=>({g,i})).filter(({g})=>g.refs.some(r=>r.source==='cloud'&&r.ledger===selection.ledger&&r.id===selection.syncId));
    if (groups.length!==1) return fail();
    const {g,i}=groups[0];
    // The missing-ACK corroboration is evidence only. Explicit ACK candidates
    // must also pass strictGroup; no conflicting original group is promoted.
    if (!(g.status==='review-candidate' && g.reasons.length===0 ||
        g.status==='blocked' && legacy.findings[i].status==='corroborated-review-only')) return fail();
    entries.push(...strictGroup(original,g.refs,selection));
  }
  const after = copy({...original,shadow:entries});
  const beforeText=canonical(original),afterText=canonical(after);
  function preview(current:ShadowRehearsalState,source:MigrationSource,ledger:MigrationLedger) {
      if (canonical(current)!==afterText || !sources.includes(source) || !ledgerKeys.includes(ledger)) return fail();
      const snapshot=current.snapshots.find(s=>s.source===source)!;
      return snapshot[ledger].map(row=>{
        const match=entries.find(e=>e.source===source&&e.ledger===ledger&&e.localId===row.id&&
          e.syncId===syncId(row,source,ledger)&&e.revision===row.cloudUpdatedAt);
        // Only a preview clone; existing histories and source rows never gain UID.
        return copy(match?{...row,animalUid:match.proposedUid}:row);
      });
    }
  return {
    scope:'synthetic-shadow-rehearsal-only' as const, canWriteProduction:false as const,
    groupCount:selected.length, aliasCount:entries.length,
    // Prepare all entries before exposing a result. Throwing midway does not
    // modify input, and retry derives the same proposal without duplicates.
    apply(current:ShadowRehearsalState, failAfter?:number):ShadowRehearsalState {
      if (canonical(current)===afterText) return copy(after); // idempotent retry
      if (canonical(current)!==beforeText) return fail();
      const staged:ShadowEntry[]=[];
      for (const entry of entries) {
        if (failAfter!==undefined && staged.length===failAfter) return fail();
        staged.push(entry);
      }
      return copy({...current,shadow:staged});
    },
    preview,
    previewExtendedHistory(current:ShadowRehearsalState,source:MigrationSource) {
      const cattle=preview(current,source,'cattle'),calves=preview(current,source,'calves');
      return previewExtendedAnimalHistory({source,cattle,calves,histories:current.histories[source],
        selected:new Set(entries.filter(e=>e.source===source).map(e=>e.proposedUid))});
    },
    restore(current:ShadowRehearsalState):ShadowRehearsalState {
      if (canonical(current)===beforeText) return copy(original);
      if (canonical(current)!==afterText) return fail(); // never overwrite intervening edits
      return copy(original);
    },
  };
}
