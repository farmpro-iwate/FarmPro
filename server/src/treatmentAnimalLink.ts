import { currentFarmId } from './farmContext';
import { runtimeRoot, safeId, strictRead } from './accountLifecycle';
type Row = Record<string, any>;
const keys = ['targetAnimalUid','targetAnimalSyncId','targetAnimalKind'] as const;
const hasLink = (r:Row|undefined) => !!r && keys.some(k=>r[k]!==undefined);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const uid = (v:unknown) => typeof v==='string' && uuid.test(v) ? v.toLowerCase():'';
/** Validate new binding against the same farm's original ledger, not a numeric ID.
 * Existing bindings are immutable; missing old-client fields preserve them.
 * A missing source can be an offline upload order issue: keep the retry pending.
 */
export async function validateTreatmentAnimalLink(input:Row,existing?:Row):Promise<void> {
  if (hasLink(existing)) {
    if (keys.some(k=>input[k]!==undefined && input[k]!==existing![k]) ||
        ['targetNumber','targetName'].some(k=>input[k]!==undefined && input[k]!==existing![k])) {
      throw new Error('TREATMENT_ANIMAL_LINK_CONFLICT');
    }
    return;
  }
  if (!hasLink(input)) return;
  if (existing || !uid(input.targetAnimalUid) || !['calf','cattle'].includes(input.targetAnimalKind) ||
      typeof input.targetAnimalSyncId!=='string' ||
      !(input.targetAnimalKind==='calf'?/^(?:manual-calf:|calving:)\S+$/:/^(?:idn:|ear:)\S+$/).test(input.targetAnimalSyncId)) {
    throw new Error('TREATMENT_ANIMAL_LINK_CONFLICT');
  }
  const farm = currentFarmId() || 'farm-demo';
  if (!safeId(farm)) throw new Error('TREATMENT_ANIMAL_LINK_CONFLICT');
  const file = input.targetAnimalKind==='calf'?'calves-sync.json':'cattle-record-sync.json';
  const rows = await strictRead(runtimeRoot(),`farms/${farm}/${file}`,true);
  if (rows===undefined) throw new Error('TREATMENT_ANIMAL_SOURCE_PENDING');
  if (!Array.isArray(rows) || rows.some(r=>!r || typeof r.id!=='string')) throw new Error('TREATMENT_ANIMAL_LINK_CONFLICT');
  const matches = rows.filter(r=>r.id===input.targetAnimalSyncId || uid(r.animalUid)===uid(input.targetAnimalUid));
  if (!matches.length) throw new Error('TREATMENT_ANIMAL_SOURCE_PENDING');
  if (matches.length!==1 || matches[0].id!==input.targetAnimalSyncId || uid(matches[0].animalUid)!==uid(input.targetAnimalUid)) {
    throw new Error('TREATMENT_ANIMAL_LINK_CONFLICT');
  }
  // Historical care can still be stored against an exact tombstone. It is
  // never reassigned to a replacement animal.
}
