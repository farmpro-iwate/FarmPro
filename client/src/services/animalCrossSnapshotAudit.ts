/**
 * Issue #947: READ-ONLY comparison of *supplied* device/cloud snapshots.
 * The caller must obtain snapshots separately. No device or network access,
 * no UID assignment, no automatic merge, and no persistence.
 */
import type { AuditAnimalKind, AuditAnimalRow } from './animalUidReadinessAudit';

export type AnimalSnapshotSource = 'pc' | 'phone' | 'cloud';
export type AnimalSnapshot = {
  farmId: string;
  source: AnimalSnapshotSource;
  calves: readonly AuditAnimalRow[];
  cattle: readonly AuditAnimalRow[];
};
export type SnapshotMatch = {
  kind: 'candidate-uid' | 'uid-attribute-conflict' | 'candidate-identification' | 'candidate-ear-tag' | 'uid-conflict';
  references: string[];
  evidence: string;
};
export type CrossSnapshotAudit = {
  farmId: string;
  sources: AnimalSnapshotSource[];
  rawRowsBySource: Record<AnimalSnapshotSource, number>;
  matches: SnapshotMatch[];
  /** No reliable global animal count until UID migration is complete. */
  canonicalAnimalCount: null;
};
const v = (input: unknown) => String(input ?? '').trim();
const tag = (input: unknown) => {
  const s = v(input);
  return s && !s.startsWith('TEMP-') ? s : '';
};

export function auditCrossSnapshots(snapshots: readonly AnimalSnapshot[]): CrossSnapshotAudit {
  if (snapshots.length < 2) throw new Error('比較には異なる2つ以上のスナップショットが必要です。');
  const farmId = v(snapshots[0]?.farmId);
  if (!farmId || snapshots.some(s => v(s.farmId) !== farmId))
    throw new Error('農場IDが一致しないため比較を中止しました。');
  const sources = snapshots.map(s => s.source);
  if (new Set(sources).size !== sources.length)
    throw new Error('同じ取得元のスナップショットが重複しています。');
  type Entry = { source: AnimalSnapshotSource; kind: AuditAnimalKind; row: AuditAnimalRow; ref: string };
  const entries: Entry[] = snapshots.flatMap(s => [
    ...s.calves.map(row => ({ source: s.source, kind: 'calf' as const, row,
      ref: `${s.source}/calf/${v(row.id)}` })),
    ...s.cattle.map(row => ({ source: s.source, kind: 'cattle' as const, row,
      ref: `${s.source}/cattle/${v(row.id)}` })),
  ]);
  // Never correlate arbitrary numeric local IDs across separate devices.
  const keys: { kind: SnapshotMatch['kind']; value: (r: AuditAnimalRow, k: AuditAnimalKind) => string }[] = [
    { kind: 'candidate-uid', value: r => v(r.animalUid) },
    { kind: 'candidate-identification', value: r => v(r.identificationNumber) },
    { kind: 'candidate-ear-tag', value: (r, k) => tag(k === 'calf' ? r.calfNumber ?? r.earTag : r.earTag) },
  ];
  const matches: SnapshotMatch[] = [];
  const seen = new Set<string>();
  for (const rule of keys) {
    const groups = new Map<string, Entry[]>();
    for (const entry of entries) {
      const value = rule.value(entry.row, entry.kind);
      if (!value) continue;
      groups.set(value, [...(groups.get(value) ?? []), entry]);
    }
    for (const [value, group] of groups) {
      if (group.length < 2 || new Set(group.map(g => g.source)).size < 2) continue;
      const refs = [...new Set(group.map(g => g.ref))].sort();
      const uids = [...new Set(group.map(g => v(g.row.animalUid)).filter(Boolean))];
      // Matching UID is evidence to review, not proof of animal identity:
      // conflicting non-empty identity fields must block automatic adoption.
      const attributes = [
        (e: Entry) => v(e.row.identificationNumber),
        (e: Entry) => v(e.row.birthday),
        (e: Entry) => tag(e.kind === 'calf' ? e.row.calfNumber ?? e.row.earTag : e.row.earTag),
      ];
      const hasAttributeConflict = attributes.some(read => new Set(group.map(read).filter(Boolean)).size > 1);
      const kind: SnapshotMatch['kind'] = rule.kind === 'candidate-uid'
        ? (hasAttributeConflict ? 'uid-attribute-conflict' : 'candidate-uid')
        : uids.length > 1 ? 'uid-conflict' : rule.kind;
      const signature = `${kind}|${value}|${refs.join(',')}`;
      if (!seen.has(signature)) { seen.add(signature); matches.push({ kind, evidence: value, references: refs }); }
    }
  }
  matches.sort((a, b) => a.kind.localeCompare(b.kind) ||
    a.evidence.localeCompare(b.evidence) || a.references.join().localeCompare(b.references.join()));
  const rawRowsBySource = { pc: 0, phone: 0, cloud: 0 };
  for (const s of snapshots) rawRowsBySource[s.source] = s.calves.length + s.cattle.length;
  return { farmId, sources, rawRowsBySource, matches, canonicalAnimalCount: null };
}
