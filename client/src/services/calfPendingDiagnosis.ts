import type { StoredCalf } from './calfApi';
import type { AnimalSyncContext } from './animalRecordSyncSafety';
import { isOwnedAnimalSyncPending } from './animalRecordSyncSafety';

export type CalfPendingHint =
  | 'sync-id-unconfirmed'
  | 'other-device-or-account'
  | 'prior-send-unconfirmed'
  | 'cloud-revision-unconfirmed'
  | 'pending-verification';

export type CalfPendingDiagnosis = {
  hint: CalfPendingHint;
  explanation: string;
};

/**
 * Local metadata only. This does not request, retry, acknowledge, repair
 * or modify cloud/IndexedDB records. The reason is a clue, not a confirmed
 * failure diagnosis; live cloud comparisons are required before reconciliation.
 */
export function diagnosePendingCalf(
  calf: Pick<StoredCalf,
    'cloudSyncPending' | 'syncRecordId' | 'calvingId' | 'animalSyncOrigin' |
    'animalSyncAttempt' | 'cloudUpdatedAt' | 'animalSyncBase' | 'deletedAt'>,
  context: AnimalSyncContext,
  ownedByThisDevice: boolean,
): CalfPendingDiagnosis | null {
  if (calf.cloudSyncPending !== true || !context.cloudEnabled || calf.deletedAt) return null;
  if (!ownedByThisDevice) return {
    hint: 'other-device-or-account',
    explanation: 'この端末から自動再送できる同期元情報を確認できません。元の端末・農場情報の照合が必要です。',
  };
  if (!calf.syncRecordId && !calf.calvingId) return {
    hint: 'sync-id-unconfirmed',
    explanation: '同期先の個体IDが確定していません。耳標番号だけでは自動照合しません。',
  };
  if (calf.animalSyncAttempt) return {
    hint: 'prior-send-unconfirmed',
    explanation: '前回の送信内容が記録されています。クラウドに反映済みか、未反映かの照合が必要です。',
  };
  if (calf.animalSyncBase && !calf.animalSyncBase.cloudUpdatedAt && !calf.cloudUpdatedAt) return {
    hint: 'cloud-revision-unconfirmed',
    explanation: '更新元のクラウド版を特定できません。競合の確認が必要です。',
  };
  return {
    hint: 'pending-verification',
    explanation: '送信または確認が完了していません。理由の確定にはクラウドとの照合が必要です。',
  };
}

/** Convenience wrapper for UI: read-only checks against this device's sync owner. */
export function pendingCalfHint(
  calf: StoredCalf,
  context: AnimalSyncContext,
): CalfPendingDiagnosis | null {
  return diagnosePendingCalf(calf, context, isOwnedAnimalSyncPending(calf, context));
}
