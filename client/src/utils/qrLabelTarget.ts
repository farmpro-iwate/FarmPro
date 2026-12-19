import type { QrPenManagementSnapshot } from '../services/qrPenManagementApi';

type AnimalKind = 'cattle' | 'calf';
export type QrLabelTarget = { kind: 'pen'; id: string; name: string } |
  { kind: AnimalKind; localId: number; syncId: string; animalUid: string; tag: string;
    identificationNumber: string; name: string; birthday: string; sex: string };
const clean = (v: unknown) => typeof v === 'string' ? v.trim() : '';

export function qrAnimalLabelTarget(kind: AnimalKind, animal: object): QrLabelTarget | null {
  const r = animal as Record<string, unknown>;
  if (typeof r.id !== 'number' || !Number.isSafeInteger(r.id) || r.id <= 0) return null;
  return { kind, localId: r.id, syncId: clean(kind === 'cattle' ? r.syncId : r.syncRecordId),
    animalUid: clean(r.animalUid), tag: clean(kind === 'cattle' ? r.earTag : r.calfNumber),
    identificationNumber: clean(r.identificationNumber), name: clean(r.name),
    birthday: clean(r.birthday), sex: clean(r.sex) };
}

/** Navigation state selects only an already server/device-verified candidate.
 * A reused local number, edited identity, or absent stable key must not select
 * another animal, even if it is otherwise eligible for a QR.
 */
export function matchQrLabelTarget(target: QrLabelTarget, snapshot: QrPenManagementSnapshot): string {
  if (target.kind === 'pen') {
    const pens = snapshot.pens.filter(p => p.id === target.id && p.name === target.name);
    return pens.length === 1 ? pens[0].id : '';
  }
  if (!target.syncId) return '';
  const animals = snapshot.animals.filter(a => a.kind === target.kind && a.localId === target.localId &&
    a.canPlace && a.syncId === target.syncId && clean(a.animalUid) === target.animalUid &&
    a.earTag === target.tag && a.identificationNumber === target.identificationNumber && a.name === target.name &&
    a.birthday === target.birthday && a.sex === target.sex);
  return animals.length === 1 ? animals[0].id : '';
}

export function qrLabelReturnPath(target: QrLabelTarget | null): string {
  if (target && target.kind !== 'pen' && Number.isSafeInteger(target.localId) && target.localId > 0)
    return (target.kind === 'cattle' ? '/cattle/' : '/calves/') + target.localId;
  return '/qr-management';
}
