import { validAnimalUid, sameAnimalUid } from './animalUidIdentity';

type Row = Readonly<Record<string, unknown>>;
type Source = 'pc' | 'phone' | 'cloud';
type Kind = 'cattle' | 'calf';
const stores = ['activityRecords', 'vaccines', 'blvTests', 'feedingAlertActions',
  'fatteningTransitions', 'schedules', 'feedings'] as const;
type Store = typeof stores[number];
type Finding = { store: Store; rowIndex: number; status: 'shadow-linked' | 'needs-review' | 'not-individual' | 'deleted';
  reason?: string; kind?: Kind; animalUid?: string };
type Candidate = { kind: Kind; row: Row };
type Evidence = { kind?: Kind; uid?: unknown; sync?: unknown; number?: unknown; name?: unknown;
  birth?: unknown; ear?: unknown; localId?: unknown };
const txt = (v: unknown) => typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : '';
const official = (v: unknown) => typeof v === 'string' && /^\d{10}$/.test(v);
const stable = (kind: Kind, v: unknown) => typeof v === 'string' && (kind === 'cattle' ?
  /^idn:\d{10}$/.test(v) : /^(?:manual-calf:|calving:)(?!\d+$)\S+$/.test(v));
const date = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v)) && new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const kindFrom = (v: unknown): Kind | undefined => v === '子牛' ? 'calf' : v === '成牛' || v === '繁殖牛' || v === '育成牛' ? 'cattle' : undefined;
const numberAlias = (c: Candidate, num: string) => [c.row.identificationNumber,c.row.earTag,c.row.calfNumber,c.row.temporaryCalfNumber].some(v=>txt(v)===num);

function resolve(e: Evidence, all: readonly Candidate[], source: Source, selected: ReadonlySet<string>): Candidate | undefined {
  if ([e.name,e.birth,e.ear,e.localId].some(v=>v!==undefined && typeof v!=='string' &&
      !(typeof v==='number' && Number.isSafeInteger(v) && v===e.localId))) return;
  const uidProvided = e.uid !== undefined;
  const syncProvided = e.sync !== undefined && e.sync !== '';
  if (uidProvided && !validAnimalUid(e.uid) || syncProvided && (!e.kind || !stable(e.kind,e.sync))) return;
  if (e.number !== undefined && e.number !== '' && !official(e.number)) return;
  // A raw number is only useful if it is a full official number, never a
  // local ID, short ear tag or temporary alias. No matching by name alone.
  const number = official(e.number) ? e.number as string : '';
  if (!uidProvided && !syncProvided && !number) return;
  // Collect all plausible aliases, including other ledgers and tombstones.
  // Do not filter deceased/deleted/ambiguous candidates away before counting.
  const syncOf = (c: Candidate) => source === 'cloud' ? c.row.id :
    c.kind === 'cattle' ? c.row.syncId : c.row.syncRecordId;
  const candidates = all.filter(c =>
    (uidProvided && sameAnimalUid(c.row.animalUid,e.uid)) ||
    (syncProvided && syncOf(c)===e.sync) ||
    (number && numberAlias(c,number)));
  if (candidates.length !== 1) return;
  const c=candidates[0], r=c.row;
  if (e.kind && c.kind!==e.kind || r.deletedAt || r.promotedAt || r.promotedCattleId ||
      r.sourceCalfId !== undefined || r.sourceCalfSyncId !== undefined ||
      r.cloudSyncPending === true || !validAnimalUid(r.animalUid) ||
      !selected.has(r.animalUid.toLowerCase()) ||
      all.filter(other=>sameAnimalUid(other.row.animalUid,r.animalUid)).length!==1 ||
      all.filter(other=>other.kind===c.kind && txt(other.row.id)===txt(r.id)).length!==1) return;
  if (uidProvided && !sameAnimalUid(r.animalUid,e.uid) ||
      syncProvided && syncOf(c)!==e.sync ||
      number && r.identificationNumber!==number ||
      txt(e.name) && txt(r.name)!==txt(e.name) ||
      txt(e.ear) && !numberAlias(c,txt(e.ear)) ||
      txt(e.birth) && (!date(e.birth)|| (r.birthday??r.birthDate)!==e.birth) ||
      source!=='cloud' && txt(e.localId) && txt(r.id)!==txt(e.localId)) return;
  // Historical legacy-only evidence needs corroboration, even when the
  // ten-digit number is unique. A portable sync ID or explicit UID is stronger.
  if (!uidProvided && !syncProvided && !txt(e.name) && !txt(e.birth)) return;
  return c;
}

/**
 * Preview related-record links ONLY against a previously validated synthetic
 * shadow proposal. Returns separate findings, not modified records.
 * No persistence, no production reader, no inferred mappings from numeric IDs.
 * `selected` is supplied by the caller from the verified shadow entries.
 */
export function previewExtendedAnimalHistory(input: {
  source: Source; cattle: readonly Row[]; calves: readonly Row[];
  histories: Readonly<Record<string, readonly Row[]>>; selected: ReadonlySet<string>;
}) {
  const all: Candidate[]=[...input.cattle.map(row=>({kind:'cattle' as const,row})),
    ...input.calves.map(row=>({kind:'calf' as const,row}))];
  const findings: Finding[]=[];
  const missingStores=stores.filter(store=>!Array.isArray(input.histories[store]));
  for (const store of stores) {
    const rows=input.histories[store];
    if (!Array.isArray(rows)) continue;
    rows.forEach((row,rowIndex)=>{
      const add=(status:Finding['status'],reason?:string)=>findings.push({store,rowIndex,status,...(reason?{reason}:{})});
      if (row.deletedAt) return add('deleted');
      if (row.cloudSyncPending === true || Object.keys(row).some(k=>/Sync(?:Blocked|DeletePending)$/.test(k)&&row[k]===true))
        return add('needs-review','pending-record');
      const unexpected=['animalUid','targetAnimalUid','targetAnimalSyncId','targetAnimalKind','animalSyncId','animalIdentificationNumber'];
      if (store!=='activityRecords' && store!=='schedules' && unexpected.some(k=>row[k]!==undefined))
        return add('needs-review','unrecognized-portable-reference');
      let e: Evidence|undefined;
      switch(store) {
        case 'activityRecords':
          if (row.activityType==='farm' && !['animalKind','animalId','animalSyncId','animalIdentificationNumber','animalEarTag','animalName','animalBirthday','animalUid'].some(k=>row[k]!==undefined && row[k]!==''))
            return add('not-individual');
          if (row.activityType==='animal' && (row.animalKind==='cattle'||row.animalKind==='calf'))
            e={kind:row.animalKind,uid:row.animalUid,sync:row.animalSyncId,number:row.animalIdentificationNumber,
              name:row.animalName,birth:row.animalBirthday,ear:row.animalEarTag,localId:row.animalId};
          break;
        case 'vaccines':
          if (kindFrom(row.targetType)) e={kind:kindFrom(row.targetType),number:row.targetNumber,name:row.targetName};
          break;
        case 'blvTests':
          e={kind:'cattle',number:row.cowEarTag,name:row.cowName};break;
        case 'feedingAlertActions':
          // Sender-local IDs and name snapshots are not identity evidence.
          if (row.calfAnimalUid === undefined && row.calfSyncRecordId === undefined)
            return add('needs-review','sender-local-calf-id');
          if (row.calfSyncRecordId === '') return add('needs-review','invalid-portable-reference');
          e={kind:'calf',uid:row.calfAnimalUid,sync:row.calfSyncRecordId};
          break;
        case 'fatteningTransitions':
          e={number:row.targetNumber,name:row.targetName};break;
        case 'schedules':
          if (row.recordType==='synchronization-program-template') {
            if (!txt(row.targetNumber)&&!txt(row.targetName)&&row.targetAnimalUid===undefined&&row.targetAnimalSyncId===undefined&&row.targetAnimalKind===undefined&&row.targetBirthday===undefined)
              return add('not-individual');
            break;
          }
          if (row.targetAnimalKind!==undefined && row.targetAnimalKind!=='cattle' && row.targetAnimalKind!=='calf') break;
          e={kind:row.targetAnimalKind as Kind|undefined,uid:row.targetAnimalUid,sync:row.targetAnimalSyncId,
            number:official(row.targetNumber)?row.targetNumber:undefined,ear:official(row.targetNumber)?undefined:row.targetNumber,
            name:row.targetName,birth:row.targetBirthday};
          break;
        case 'feedings':
          // Free-form target may be a herd/group, not an individual. Keep
          // linked inventory and monetary data untouched; require classification.
          return add('needs-review','unstructured-feeding-target');
      }
      const candidate=e&&resolve(e,all,input.source,input.selected);
      if (!candidate) return add('needs-review','identity-evidence-insufficient-or-conflicting');
      findings.push({store,rowIndex,status:'shadow-linked',kind:candidate.kind,animalUid:(candidate.row.animalUid as string).toLowerCase()});
    });
  }
  return {scope:'extended-history-shadow-preview-only' as const,canWrite:false as const,
    missingStores,findings,requiresReview:missingStores.length>0||findings.some(f=>f.status==='needs-review')};
}
