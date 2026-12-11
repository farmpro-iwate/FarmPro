/**
 * Issue #947 — explicit, memory-only comparison of THREE already collected
 * identity snapshots. Does not read any device, call the network, write a DB,
 * export files, generate IDs, or reconcile records.
 *
 * PC/phone must be collected independently on each device and supplied by a
 * separate, approved secure transport. Never place real snapshots in CI logs.
 */
import { auditCrossSnapshots, type CrossSnapshotAudit } from './animalCrossSnapshotAudit';
import type { SnapshotPreparation } from './animalSnapshotPreparation';
import type { AnimalSnapshotSource } from './animalCrossSnapshotAudit';

export type ThreeWayIdentityAudit = {
  comparison: CrossSnapshotAudit;
  rawRecords: Record<AnimalSnapshotSource, { calves: number; cattle: number }>;
  duplicateLocalKeys: Record<AnimalSnapshotSource, string[]>;
  reviewRequired: true;
  simultaneousSnapshot: false;
  migrationAllowed: false;
};

export function compareThreePreparedAnimalSnapshots(
  preparations: readonly SnapshotPreparation[],
): ThreeWayIdentityAudit {
  if (preparations.length !== 3) throw new Error('PC・スマホ・クラウドの3件すべてが必要です。');
  const indexed = new Map<AnimalSnapshotSource, SnapshotPreparation>();
  for (const item of preparations) {
    const source = item?.snapshot?.source;
    if (!['pc', 'phone', 'cloud'].includes(source) || indexed.has(source))
      throw new Error('取得元が不正または重複しています。');
    if (!Array.isArray(item.snapshot.calves) || !Array.isArray(item.snapshot.cattle) ||
        item.rawCounts.calves !== item.snapshot.calves.length ||
        item.rawCounts.cattle !== item.snapshot.cattle.length) {
      throw new Error('原本件数が一致しないため比較できません。');
    }
    indexed.set(source, item);
  }
  if (!indexed.has('pc') || !indexed.has('phone') || !indexed.has('cloud'))
    throw new Error('PC・スマホ・クラウドの記録がそろっていません。');
  const ordered = (['pc', 'phone', 'cloud'] as const).map(source => indexed.get(source)!);
  const comparison = auditCrossSnapshots(ordered.map(item => item.snapshot));
  return {
    comparison,
    rawRecords: {
      pc: { ...indexed.get('pc')!.rawCounts },
      phone: { ...indexed.get('phone')!.rawCounts },
      cloud: { ...indexed.get('cloud')!.rawCounts },
    },
    duplicateLocalKeys: {
      pc: [...indexed.get('pc')!.duplicateLocalKeys],
      phone: [...indexed.get('phone')!.duplicateLocalKeys],
      cloud: [...indexed.get('cloud')!.duplicateLocalKeys],
    },
    reviewRequired: true,
    simultaneousSnapshot: false,
    migrationAllowed: false,
  };
}
