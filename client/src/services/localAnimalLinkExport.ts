import type { LocalAnimalLinkSnapshot } from './localAnimalLinkSnapshot';

/**
 * Create a deliberately minimal audit document. It contains identifiers only,
 * never medical records, prices, authentication tokens or full farm backups.
 * Explicit user interaction is required before any download.
 */
export function makeLocalAnimalLinkExport(
  snapshot: LocalAnimalLinkSnapshot,
  exportedAt: string,
): string {
  return JSON.stringify({
    format: 'farmpro-local-animal-link-audit',
    version: 1,
    exportedAt,
    scope: '端末内の子牛・分娩記録のみ。クラウド・他端末の状態は含まれません。',
    calves: snapshot.calves,
    calvings: snapshot.calvings,
  }, null, 2);
}
