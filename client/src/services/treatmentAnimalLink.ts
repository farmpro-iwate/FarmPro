import { validAnimalUid, sameAnimalUid } from './animalUidIdentity';
import { matchingPromotionSource, promotionSourceSyncId } from './animalPromotionIdentity';
import { formatTemporaryCalfNumber } from '../utils/temporaryCalfNumber';

type Row = Readonly<Record<string, any>>;
type Ledger = {cattle:readonly Row[];calves:readonly Row[];unavailable?:readonly string[]};
export type TreatmentAnimalLink = {
  targetAnimalUid?: string; targetAnimalSyncId?: string; targetAnimalKind?: 'cattle'|'calf';
};
const keys = ['targetAnimalUid','targetAnimalSyncId','targetAnimalKind'] as const;
const text = (v:unknown) => String(v??'').trim();
export function hasTreatmentAnimalLink(row: Row) { return keys.some(k=>row[k]!==undefined); }
function stableId(row: Row,kind:'cattle'|'calf') {
  return kind === 'calf' ? promotionSourceSyncId(row as any) : typeof row.syncId === 'string' && /^(?:idn:|ear:)\S+$/.test(row.syncId) ? row.syncId : undefined;
}
export function makeTreatmentAnimalLink(row: Row,kind:'cattle'|'calf'): TreatmentAnimalLink {
  if (row.animalUid === undefined) return {};
  const id = stableId(row,kind);
  if (!validAnimalUid(row.animalUid) || !id) throw new Error('対象牛の共通IDを確認できません。台帳を確認してください。');
  return {targetAnimalUid:row.animalUid,targetAnimalSyncId:id,targetAnimalKind:kind};
}

/** Strict portable historical link, never a device-local pointer or display label. */
export function resolveTreatmentAnimalLink(row: Row,ledger: Ledger): {kind:'calf'|'cattle';animal:Row}|null {
  const kind = row.targetAnimalKind;
  if (!validAnimalUid(row.targetAnimalUid) || (kind!=='calf' && kind!=='cattle') ||
      typeof row.targetAnimalSyncId!=='string' || ledger.unavailable?.length) return null;
  const sourceRows = kind==='calf'?ledger.calves:ledger.cattle;
  const matches = sourceRows.filter(a=>sameAnimalUid(a.animalUid,row.targetAnimalUid) || stableId(a,kind)===row.targetAnimalSyncId);
  const source = matches.length===1?matches[0]:undefined;
  if (!source || source.deletedAt || !sameAnimalUid(source.animalUid,row.targetAnimalUid) ||
      stableId(source,kind)!==row.targetAnimalSyncId) return null;
  if (kind==='cattle') {
    const proof = matchingPromotionSource(ledger.calves as any[],source as any);
    if (proof.conflict) return null;
    return {kind,animal:source};
  }
  const cows = ledger.cattle.filter(cow=>sameAnimalUid(cow.animalUid,source.animalUid) ||
    cow.sourceCalfSyncId===row.targetAnimalSyncId);
  if (!cows.length) return {kind,animal:source};
  const cow = cows.length===1?cows[0]:undefined;
  const proof = cow && matchingPromotionSource(ledger.calves as any[],cow as any);
  if (!cow || !proof || proof.conflict || proof.source?.id!==source.id) return null;
  return source.managementStatus==='牛台帳へ移行済み' && !cow.deletedAt
    ? {kind:'cattle',animal:cow} : {kind,animal:source};
}

/** The form already verified an explicit calf card or a cattle selection.
 * Do not invent links for older number-only records or resolve via name alone. */
export function bindNewTreatmentAnimal(input: Row,ledger: Ledger): TreatmentAnimalLink {
  if (hasTreatmentAnimalLink(input)) {
    const match = resolveTreatmentAnimalLink(input,ledger);
    if (!match) throw new Error('対象牛の共通IDが一致しません。');
    // Confirm the original ledger row as well as the user-facing selection.
    const rows = input.targetAnimalKind==='calf'?ledger.calves:ledger.cattle;
    const original = rows.find(a=>stableId(a,input.targetAnimalKind)===input.targetAnimalSyncId &&
      sameAnimalUid(a.animalUid,input.targetAnimalUid));
    if (!original || (input.targetAnimalKind==='cattle' &&
        (text(original.earTag)!==text(input.targetNumber) || text(original.name)!==text(input.targetName)))) {
      throw new Error('選択した対象牛が変更されました。');
    }
    return makeTreatmentAnimalLink(original,input.targetAnimalKind);
  }
  if (input.targetCalfId && input.targetCalfNumber) {
    const matches = ledger.calves.filter(a=>!a.deletedAt && text(a.id)===text(input.targetCalfId) &&
      [a.calfNumber,a.temporaryCalfNumber].some(n=>text(n)===text(input.targetCalfNumber)) &&
      (text(input.targetNumber)===text(input.targetCalfNumber) ||
       text(input.targetNumber)===formatTemporaryCalfNumber(text(input.targetCalfNumber),text(a.birthday))) &&
      text(a.name)===text(input.targetName));
    // Legacy callers may not have the original calf on this device. Keep
    // their existing display-only behavior; never produce a guessed UID.
    if (matches.length!==1) {
      if (ledger.calves.some(a=>text(a.id)===text(input.targetCalfId) && a.animalUid!==undefined)) throw new Error('選択した子牛と台帳の共通IDを照合できません。');
      return {};
    }
    const link = makeTreatmentAnimalLink(matches[0],'calf');
    if (hasTreatmentAnimalLink(link) && !resolveTreatmentAnimalLink(link,ledger)) throw new Error('対象子牛の共通IDが重複しています。');
    return link;
  }
  if (input.targetType==='成牛' && input.targetBirthday && input.targetIdentificationNumber) {
    const matches = ledger.cattle.filter(a=>!a.deletedAt && text(a.earTag)===text(input.targetNumber) &&
      text(a.name)===text(input.targetName) && text(a.birthday).slice(0,10)===text(input.targetBirthday).slice(0,10) &&
      text(a.identificationNumber)===text(input.targetIdentificationNumber));
    if (matches.length!==1) return {};
    const link = makeTreatmentAnimalLink(matches[0],'cattle');
    if (hasTreatmentAnimalLink(link) && !resolveTreatmentAnimalLink(link,ledger)) throw new Error('対象牛の共通IDが重複しています。');
    return link;
  }
  return {};
}
export function retainTreatmentAnimalLink(current: Row,input: Row): TreatmentAnimalLink {
  if (!hasTreatmentAnimalLink(current)) {
    if (hasTreatmentAnimalLink(input)) throw new Error('既存の治療記録の共通IDは自動で変更できません。');
    return {};
  }
  if (keys.some(k=>input[k]!==undefined && input[k]!==current[k]) ||
      text(input.targetNumber)!==text(current.targetNumber) || text(input.targetName)!==text(current.targetName) ||
      (input.targetCalfId!==undefined && text(input.targetCalfId)!==text(current.targetCalfId))) {
    throw new Error('共通ID付き治療記録の対象牛は編集で変更できません。');
  }
  return {targetAnimalUid:current.targetAnimalUid,targetAnimalSyncId:current.targetAnimalSyncId,targetAnimalKind:current.targetAnimalKind};
}
