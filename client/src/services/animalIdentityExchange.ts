/**
 * Issue #947: explicit, in-memory identity-only interchange between devices.
 * No storage, file download, upload, sync, automatic capture or mutation.
 * The serialized payload still contains farm and animal identifiers: operators
 * must use a private, explicitly approved transfer channel, never CI/issues.
 */
import { prepareAnimalIdentitySnapshot, type SnapshotPreparation } from './animalSnapshotPreparation';
import { compareThreeSnapshotsWithProvenance, type ProvenanceAudit,
  type SnapshotWithProvenance } from './animalSnapshotProvenanceAudit';
import type { AnimalSnapshotSource } from './animalCrossSnapshotAudit';

export type IdentityExchange = {
  version: 1;
  collectionId: string;
  capturedAt: string;
  preparation: SnapshotPreparation;
};
const SOURCES: readonly AnimalSnapshotSource[] = ['pc', 'phone', 'cloud'];
const MAX_BYTES = 1_000_000;
const MAX_ROWS = 10_000;
const FIELDS = ['id', 'animalUid', 'identificationNumber', 'calfNumber', 'earTag',
  'calvingId', 'sourceCalfId', 'birthday', 'syncRecordId'] as const;
const ID_REGEX = /^[a-zA-Z0-9_-]{4,64}$/;
const utcMillis = (value: unknown): number => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))
    throw new Error('取得時刻の形式が不正です。');
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== value)
    throw new Error('取得時刻が不正です。');
  return time;
};
const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const requiredString = (v: unknown): string => {
  if (typeof v !== 'string' || !v.trim()) throw new Error('農場情報を確認できません。');
  return v.trim();
};
const checkRows = (value: unknown, expected: unknown): Array<Record<string, unknown> & { id: string | number }> => {
  if (!Array.isArray(value) || value.length > MAX_ROWS ||
      !Number.isSafeInteger(expected) || Number(expected) !== value.length)
    throw new Error('原本件数が一致しません。');
  return value.map(row => {
    if (!isObject(row) || (typeof row.id !== 'string' && typeof row.id !== 'number') ||
        !Object.keys(row).every(key => (FIELDS as readonly string[]).includes(key)) ||
        Object.entries(row).some(([key, v]) => key !== 'id' && typeof v !== 'string') ||
        (typeof row.id === 'number' && !Number.isSafeInteger(row.id)))
      throw new Error('診断記録に不正な項目があります。');
    return row as Record<string, unknown> & { id: string | number };
  });
};

/** Explicit caller-supplied snapshot; strips unknown fields before transfer. */
export function serializeIdentityExchange(
  preparation: SnapshotPreparation, capturedAt: string, collectionId: string,
): string {
  if (!ID_REGEX.test(collectionId)) throw new Error('取得記録の識別子が不正です。');
  utcMillis(capturedAt);
  const source = preparation?.snapshot?.source;
  if (!SOURCES.includes(source)) throw new Error('取得元が不正です。');
  const farmId = requiredString(preparation.snapshot.farmId);
  const calves = checkRows(preparation.snapshot.calves, preparation.rawCounts.calves);
  const cattle = checkRows(preparation.snapshot.cattle, preparation.rawCounts.cattle);
  const clean = prepareAnimalIdentitySnapshot(farmId, source, calves, cattle);
  // A malformed caller cannot hide duplicate local keys.
  if (JSON.stringify(clean.duplicateLocalKeys) !== JSON.stringify(preparation.duplicateLocalKeys))
    throw new Error('端末内IDの重複情報が一致しません。');
  const output = JSON.stringify({ version: 1, collectionId, capturedAt, preparation: clean });
  if (output.length > MAX_BYTES) throw new Error('診断データが大きすぎます。');
  return output;
}

/** Rejects unknown fields and recomputes the identity-only projection. */
export function parseIdentityExchange(input: string): IdentityExchange {
  if (typeof input !== 'string' || input.length > MAX_BYTES) throw new Error('診断データが大きすぎます。');
  let raw: unknown;
  try { raw = JSON.parse(input); } catch { throw new Error('診断データを読み取れません。'); }
  if (!isObject(raw) || raw.version !== 1 ||
      !Object.keys(raw).every(k => ['version', 'collectionId', 'capturedAt', 'preparation'].includes(k)) ||
      !ID_REGEX.test(String(raw.collectionId ?? '')))
    throw new Error('診断データの形式が不正です。');
  utcMillis(raw.capturedAt);
  if (!isObject(raw.preparation) || !isObject(raw.preparation.snapshot) ||
      !isObject(raw.preparation.rawCounts) ||
      !Array.isArray(raw.preparation.duplicateLocalKeys))
    throw new Error('診断記録の形式が不正です。');
  const payload = raw.preparation;
  const snapshot = payload.snapshot;
  const rawCounts = payload.rawCounts;
  // Retain explicit narrowing for TypeScript after the nested payload check.
  if (!isObject(snapshot) || !isObject(rawCounts))
    throw new Error('診断記録の形式が不正です。');
  if (!Object.keys(snapshot).every(k => ['farmId', 'source', 'calves', 'cattle'].includes(k)) ||
      !Object.keys(payload).every(k => ['snapshot', 'duplicateLocalKeys', 'rawCounts'].includes(k)) ||
      !SOURCES.includes(snapshot.source as AnimalSnapshotSource))
    throw new Error('取得元または診断項目が不正です。');
  const farmId = requiredString(snapshot.farmId);
  const calves = checkRows(snapshot.calves, rawCounts.calves);
  const cattle = checkRows(snapshot.cattle, rawCounts.cattle);
  const clean = prepareAnimalIdentitySnapshot(farmId, snapshot.source as AnimalSnapshotSource, calves, cattle);
  if (JSON.stringify(payload.duplicateLocalKeys) !== JSON.stringify(clean.duplicateLocalKeys))
    throw new Error('端末内IDの重複情報が一致しません。');
  return { version: 1, collectionId: raw.collectionId as string,
    capturedAt: raw.capturedAt as string, preparation: clean };
}

/** Compare exactly three separately supplied, validated captures; no write authorization. */
export function compareIdentityExchanges(inputs: readonly string[]): ProvenanceAudit {
  if (inputs.length !== 3) throw new Error('PC・スマホ・クラウドの3件が必要です。');
  const captures: SnapshotWithProvenance[] = inputs.map(input => {
    const item = parseIdentityExchange(input);
    return { preparation: item.preparation, capturedAt: item.capturedAt,
      collectionId: item.collectionId };
  });
  return compareThreeSnapshotsWithProvenance(captures);
}
