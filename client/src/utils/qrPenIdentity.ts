import type { Cattle } from '../types/cattle';
import type { Calf } from '../types/calf';
import type { QrPenAnimal } from '../components/QrPenAnimalSelector';

export type QrServerAnimal = {
  id: number;
  kind: 'cattle' | 'calf';
  earTag: string;
  name: string;
  birthday: string;
  sex: string;
  identificationNumber?: string;
};

/**
 * Local IndexedDB IDs can differ from server record IDs, even within a farm.
 * Never navigate by the server's numeric ID. Match a unique, documented animal
 * identity against the CURRENT device and require name/birth date consistency.
 */
export function resolveQrPenAnimalsForDevice(
  serverAnimals: readonly QrServerAnimal[],
  cattle: readonly Cattle[],
  calves: readonly Calf[],
): { animals: QrPenAnimal[]; unavailableCount: number } {
  const result: QrPenAnimal[] = [];
  let unavailableCount = 0;
  const selected = new Set<string>();
  for (const remote of serverAnimals) {
    const candidates = remote.kind === 'cattle' ? cattle : calves;
    const exactId = String(remote.identificationNumber || '').trim();
    const tag = String(remote.earTag || '').trim();
    // Only a real ear tag or official identification number may establish identity.
    // TEMP-* values are internal transport placeholders, not physical identity.
    const goodTag = tag && !tag.startsWith('TEMP-');
    const matches = candidates.filter(local => {
      const localName = String(local.name || '').trim();
      const remoteSex = String(remote.sex || '').trim();
      const localSex = String(local.sex || '').trim();
      if (!localName || localName !== String(remote.name || '').trim()
        || local.birthday !== remote.birthday
        || !remoteSex || !localSex || localSex !== remoteSex) return false;
      const localOfficial = String(local.identificationNumber || '').trim();
      // A missing local official ID cannot confirm a remote official ID.
      // Never fall back to a matching ear tag in that case.
      if (exactId) return Boolean(localOfficial && localOfficial === exactId);
      const localTag = remote.kind === 'cattle'
        ? (local as Cattle).earTag
        : (local as Calf).calfNumber;
      return Boolean(goodTag && String(localTag || '').trim() === tag);
    });
    if (matches.length !== 1) { unavailableCount++; continue; }
    const match = matches[0];
    const key = `${remote.kind}:${match.id}`;
    if (selected.has(key)) { unavailableCount++; continue; }
    selected.add(key);
    result.push({
      kind: remote.kind, id: match.id,
      earTag: remote.kind === 'cattle' ? (match as Cattle).earTag : (match as Calf).calfNumber,
      name: match.name, birthday: match.birthday, sex: match.sex,
    });
  }
  return { animals: result, unavailableCount };
}
