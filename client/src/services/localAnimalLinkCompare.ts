import { compareLocalAnimalLinkSnapshots, type LocalAnimalLinkSnapshot, type LocalCalfLink } from './localAnimalLinkSnapshot';

type AuditFile = { format: string; version: number; calves: LocalCalfLink[]; calvings: LocalAnimalLinkSnapshot['calvings'] };
export type DeviceAuditComparison = {
  pcCount: number;
  phoneCount: number;
  pendingPc: string[];
  pendingPhone: string[];
  differing: { key: string; pcEarTag: string; phoneEarTag: string }[];
  onlyPc: string[];
  onlyPhone: string[];
  unverifiedPc: string[];
  unverifiedPhone: string[];
  repeatedPcKeys: string[];
  repeatedPhoneKeys: string[];
  matched: number;
  localLinkWarningsPc: string[];
  localLinkWarningsPhone: string[];
};

const keyOf = (c: LocalCalfLink): string =>
  c.syncRecordId.startsWith('calving:') || c.syncRecordId.startsWith('local-calf:') ? '' : c.syncRecordId;
const nameOf = (c: LocalCalfLink): string => c.calfNumber || `内部ID ${c.id}`;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === 'string';

export function parseLocalAnimalAudit(text: string): LocalAnimalLinkSnapshot {
  if (text.length > 3_000_000) throw new Error('診断ファイルが大きすぎます。');
  let doc: unknown;
  try { doc = JSON.parse(text); } catch { throw new Error('JSONファイルを読み取れません。'); }
  if (!object(doc) || doc.format !== 'farmpro-local-animal-link-audit' || doc.version !== 1 ||
      !Array.isArray(doc.calves) || !Array.isArray(doc.calvings) ||
      doc.calves.length > 10_000 || doc.calvings.length > 10_000 ||
      !doc.calves.every(c => object(c) && Number.isSafeInteger(c.id) &&
        isString(c.calfNumber) && isString(c.calvingId) && isString(c.syncRecordId) &&
        isString(c.identificationNumber) && typeof c.cloudSyncPending === 'boolean') ||
      !doc.calvings.every(c => object(c) && isString(c.id) && isString(c.calfId) &&
        typeof c.registeredToCalfLedger === 'boolean')) {
    throw new Error('FarmProの端末内ID診断ファイルではありません。バックアップ用JSONは読み込めません。');
  }
  // Restrict to the fields needed for local audit; never persist or transmit the file.
  return {
    calves: (doc as AuditFile).calves.map(c => ({
      id: c.id, calfNumber: c.calfNumber, identificationNumber: c.identificationNumber,
      calvingId: c.calvingId, syncRecordId: c.syncRecordId,
      animalUid: isString(c.animalUid) ? c.animalUid : '',
      cloudSyncPending: c.cloudSyncPending,
      milkEndDate: isString(c.milkEndDate) ? c.milkEndDate : '',
      managementStatus: isString(c.managementStatus) ? c.managementStatus : '',
      cloudUpdatedAt: isString(c.cloudUpdatedAt) ? c.cloudUpdatedAt : '',
      updatedAt: isString(c.updatedAt) ? c.updatedAt : '',
    })),
    calvings: (doc as AuditFile).calvings.map(c => ({
      id: c.id, calfId: c.calfId, registeredToCalfLedger: c.registeredToCalfLedger,
      actualCalvingDate: isString(c.actualCalvingDate) ? c.actualCalvingDate : '',
      cowId: isString(c.cowId) ? c.cowId : '',
    })),
  };
}

function byKey(rows: LocalCalfLink[]): Map<string, LocalCalfLink[]> {
  const map = new Map<string, LocalCalfLink[]>();
  for (const c of rows) {
    const key = keyOf(c);
    if (key) map.set(key, [...(map.get(key) ?? []), c]);
  }
  return map;
}
function localLinkWarnings(snapshot: LocalAnimalLinkSnapshot): string[] {
  const calvings = new Map(snapshot.calvings.map(c => [c.id, c]));
  const calves = new Map(snapshot.calves.map(c => [String(c.id), c]));
  const warnings: string[] = [];
  for (const calving of snapshot.calvings) {
    if (!calving.registeredToCalfLedger && !calving.calfId) continue;
    const calf = calves.get(calving.calfId);
    if (!calf || calf.calvingId !== calving.id)
      warnings.push(`分娩 ${calving.actualCalvingDate || calving.id}（母牛 ${calving.cowId || '-'}）：子牛との相互ID未一致`);
  }
  for (const calf of snapshot.calves) {
    if (calf.calvingId && calvings.get(calf.calvingId)?.calfId !== String(calf.id))
      warnings.push(`子牛 ${nameOf(calf)}：分娩との相互ID未一致`);
  }
  return warnings;
}

export function compareDeviceAuditFiles(pc: LocalAnimalLinkSnapshot, phone: LocalAnimalLinkSnapshot): DeviceAuditComparison {
  const p = byKey(pc.calves), q = byKey(phone.calves);
  const repeatedPcKeys = [...p].filter(([, rows]) => rows.length !== 1).map(([key]) => key).sort();
  const repeatedPhoneKeys = [...q].filter(([, rows]) => rows.length !== 1).map(([key]) => key).sort();
  const unique = (map: Map<string, LocalCalfLink[]>, key: string) =>
    map.get(key)?.length === 1 ? map.get(key)![0] : undefined;
  const matched = compareLocalAnimalLinkSnapshots(pc, phone);
  const differing = matched.contentDifferences.map(key => ({
    key, pcEarTag: nameOf(unique(p, key)!), phoneEarTag: nameOf(unique(q, key)!),
  }));
  return {
    pcCount: pc.calves.length,
    phoneCount: phone.calves.length,
    pendingPc: pc.calves.filter(c => c.cloudSyncPending).map(nameOf),
    pendingPhone: phone.calves.filter(c => c.cloudSyncPending).map(nameOf),
    differing,
    onlyPc: [...p.keys()].filter(key => !q.has(key) && !!unique(p, key)).map(key => nameOf(unique(p, key)!)),
    onlyPhone: [...q.keys()].filter(key => !p.has(key) && !!unique(q, key)).map(key => nameOf(unique(q, key)!)),
    unverifiedPc: pc.calves.filter(c => !keyOf(c)).map(nameOf),
    unverifiedPhone: phone.calves.filter(c => !keyOf(c)).map(nameOf),
    repeatedPcKeys, repeatedPhoneKeys,
    matched: matched.sameSyncKey.length - matched.contentDifferences.length,
    localLinkWarningsPc: localLinkWarnings(pc),
    localLinkWarningsPhone: localLinkWarnings(phone),
  };
}
