import { sameAnimalUid, validAnimalUid } from './animalUidIdentity';

type CalfIdentity = { id: string | number; animalUid?: unknown; syncRecordId?: unknown };
export type FeedingAlertCalfLink = { calfAnimalUid?: string; calfSyncRecordId?: string };

function portableKey(value: unknown): value is string {
  return typeof value === 'string' && /^(?:manual-calf:|calving:)(?!\d+$)\S+$/.test(value);
}

/** A device-local numeric ID and a name are display metadata, not identity. */
export function feedingAlertCalfLink(calf: CalfIdentity): FeedingAlertCalfLink {
  return {
    ...(validAnimalUid(calf.animalUid) ? { calfAnimalUid: calf.animalUid } : {}),
    ...(portableKey(calf.syncRecordId) ? { calfSyncRecordId: calf.syncRecordId } : {}),
  };
}

export function hasFeedingAlertCalfLink(link: FeedingAlertCalfLink): boolean {
  return link.calfAnimalUid !== undefined || link.calfSyncRecordId !== undefined;
}

/** Fail closed on unknown, contradictory or non-unique identity. Never infer
 * a portable link from the sender's local ID, the recipient's ID or a name. */
export function resolveFeedingAlertCalf(link: FeedingAlertCalfLink, ledger: readonly CalfIdentity[]): CalfIdentity | undefined {
  const { calfAnimalUid: uid, calfSyncRecordId: key } = link;
  if (!hasFeedingAlertCalfLink(link)) return;
  if (uid !== undefined && !validAnimalUid(uid)) return;
  if (key !== undefined && !portableKey(key)) return;
  const uidMatches = uid === undefined ? undefined : ledger.filter(row => sameAnimalUid(row.animalUid, uid));
  const keyMatches = key === undefined ? undefined : ledger.filter(row => row.syncRecordId === key);
  if ((uidMatches && uidMatches.length !== 1) || (keyMatches && keyMatches.length !== 1)) return;
  if (uidMatches && keyMatches && uidMatches[0] !== keyMatches[0]) return;
  return uidMatches?.[0] ?? keyMatches?.[0];
}
