import type { Cattle } from '../types/cattle';
import type { Calf } from '../types/calf';
import type { QrPenAnimal } from '../components/QrPenAnimalSelector';

export type QrServerAnimal = { id: string; syncId: string; animalUid?: string;
  kind: 'cattle' | 'calf'; earTag: string; name: string; birthday: string; sex: string; identificationNumber?: string };
type Local = (Cattle | Calf) & { syncId?: string; syncRecordId?: string; deletedAt?: string; cloudSyncPending?: boolean };
const clean = (v: unknown) => typeof v === 'string' ? v.trim() : '';
const real = (v: string) => Boolean(v && !/^TEMP-/i.test(v));
export function isQrServerAnimal(value: unknown): value is QrServerAnimal {
  if (!value || typeof value !== 'object') return false;
  const r = value as QrServerAnimal;
  return (r.kind === 'cattle' || r.kind === 'calf') && typeof r.id === 'string' && /^qra1_[a-f0-9]{64}$/.test(r.id) &&
    typeof r.syncId === 'string' && r.syncId.length <= 200 && /^[a-zA-Z][a-zA-Z0-9_-]*:.+/.test(r.syncId) &&
    (r.animalUid === undefined || typeof r.animalUid === 'string' && Boolean(r.animalUid)) &&
    [r.name,r.earTag,r.birthday,r.sex].every(v => typeof v === 'string' && v === v.trim()) &&
    (r.identificationNumber === undefined || typeof r.identificationNumber === 'string') &&
    !!r.name && /^\d{4}-\d{2}-\d{2}$/.test(r.birthday) && ['雌','雄','去勢'].includes(r.sex) &&
    (real(r.earTag) || real(clean(r.identificationNumber)));
}
const syncKey = (kind: QrServerAnimal['kind'], r: Local) => clean(kind === 'cattle' ? r.syncId : r.syncRecordId);
const tag = (kind: QrServerAnimal['kind'], r: Local) => clean(kind === 'cattle' ? (r as Cattle).earTag : (r as Calf).calfNumber);
export function resolveQrPenAnimalsForDevice(serverAnimals: readonly QrServerAnimal[], cattle: readonly Cattle[], calves: readonly Calf[], allowTerminal = false):
  { animals: QrPenAnimal[]; unavailableCount: number } {
  const animals: QrPenAnimal[] = []; let unavailableCount = 0;
  const selected = new Set<string>();
  for (const r of serverAnimals) {
    if (!isQrServerAnimal(r)) { unavailableCount++; continue; }
    const rows = (r.kind === 'cattle' ? cattle : calves) as readonly Local[];
    const official = clean(r.identificationNumber);
    // Count conflicts before filtering deleted or pending rows. Never navigate
    // by a server number or infer a stable record key from the local number.
    const candidates = rows.filter(l => syncKey(r.kind,l) === r.syncId ||
      (real(r.earTag) && tag(r.kind,l) === r.earTag) ||
      (real(official) && clean(l.identificationNumber) === official) ||
      (r.animalUid && l.animalUid === r.animalUid));
    const l = candidates[0];
    if (candidates.length !== 1 || !l || l.deletedAt || l.cloudSyncPending || (!allowTerminal && l.lifecycle?.death) ||
      syncKey(r.kind,l) !== r.syncId || clean(l.animalUid) !== clean(r.animalUid) ||
      tag(r.kind,l) !== r.earTag || clean(l.identificationNumber) !== official ||
      clean(l.name) !== r.name || l.birthday !== r.birthday || l.sex !== r.sex ||
      !Number.isSafeInteger(l.id) || l.id <= 0 ||
      (!allowTerminal && r.kind === 'calf' && (!['販売予定','育成中','繁殖候補として留保'].includes((l as Calf).managementStatus) ||
        (l as Calf).promotedCattleId || (l as Calf).promotedAt))) { unavailableCount++; continue; }
    const key = r.kind + ':' + l.id;
    if (selected.has(key)) { unavailableCount++; continue; }
    selected.add(key);
    animals.push({kind:r.kind,id:l.id,earTag:tag(r.kind,l),name:l.name,birthday:l.birthday,sex:l.sex});
  }
  return {animals,unavailableCount};
}
