/** Local, read-only explanation of why a calf's cloud sync is pending.
 * Never infer the server's state or change any record here. */
export type PendingCalfDiagnosticInput = {
  cloudSyncPending?: boolean;
  syncRecordId?: string;
  calvingId?: string;
  animalSyncOrigin?: { version?: number; farmId?: string; userId?: string; ownerId?: string };
  animalSyncBase?: { cloudUpdatedAt?: string } | null;
  animalSyncAttempt?: Record<string, unknown>;
  cloudUpdatedAt?: string;
};

export function explainPendingCalfSync(
  record: PendingCalfDiagnosticInput,
  ownedByThisDevice: boolean,
): string[] {
  if (!record.cloudSyncPending) return [];
  const findings: string[] = [];
  if (!record.syncRecordId && !record.calvingId) {
    findings.push('同期先の個体IDが未確定です。個体の照合が必要です。');
  }
  if (!ownedByThisDevice) {
    findings.push('この端末が再送できる記録として確認できません。ログイン・農場・保存元の照合が必要です。');
  }
  if (record.animalSyncAttempt) {
    findings.push('送信履歴が残っています。クラウド側で反映済みか確認するまで再作成しません。');
  }
  if (record.animalSyncBase && !record.animalSyncBase.cloudUpdatedAt) {
    findings.push('同期前の基準日時が未確定です。競合の可能性を確認してください。');
  }
  if (findings.length === 0) {
    findings.push('端末内に未送信または未確認の変更があります。詳細な原因はクラウドとの照合が必要です。');
  }
  return findings;
}
