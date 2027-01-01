// Operational diagnostics only. Never log raw attempts, endpoints, IDs or tokens.
export type PushProviderKind = 'apple' | 'google' | 'mozilla' | 'microsoft' | 'unknown';
const kinds = ['apple', 'google', 'mozilla', 'microsoft', 'unknown'] as const;
const deliveryStates = ['reserved', 'provider_accepted', 'expired_subscription', 'rate_limited', 'provider_rejected', 'unknown'] as const;
const reportedWorkerStates = ['shown', 'expired', 'binding_mismatch', 'control_unavailable', 'show_failed', 'unknown'] as const;
const workerStates = [...reportedWorkerStates, 'not_reported', 'receipt_not_enabled'] as const;
function countMap<T extends string>(keys: readonly T[]): Record<T, number> {
  return Object.fromEntries(keys.map(key => [key, 0])) as Record<T, number>;
}
function enumValue<T extends string>(values: readonly T[], value: unknown, fallback: T): T {
  return values.includes(value as T) ? value as T : fallback;
}
export function pushProviderKind(endpoint: string): PushProviderKind {
  // Called with an already validated outbound endpoint. Store only this category.
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return 'unknown';
    const host = url.hostname;
    if (host.endsWith('.push.apple.com')) return 'apple';
    if (host === 'fcm.googleapis.com') return 'google';
    if (host === 'updates.push.services.mozilla.com') return 'mozilla';
    if (host === 'notify.windows.com' || host.endsWith('.notify.windows.com')) return 'microsoft';
  } catch { /* No raw URL or error in diagnostics. */ }
  return 'unknown';
}
function groupCounts() {
  return {
    targetRows: 0, reservationsRecorded: 0, reservationCountUnknown: 0,
    delivery: countMap(deliveryStates), worker: countMap(workerStates),
  };
}
type DiagnosticRow = { providerKind?: unknown; reservationsRecorded?: unknown; status?: unknown; receiptHash?: unknown; worker?: { status?: unknown } };
export function pushDiagnosticSnapshot(state: unknown) {
  if (!state || typeof state !== 'object') return null;
  const value = state as { date?: unknown; outcomes?: unknown };
  if (typeof value.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.date) ||
      !value.outcomes || typeof value.outcomes !== 'object' || Array.isArray(value.outcomes)) return null;
  const totals = groupCounts();
  const providers = Object.fromEntries(kinds.map(kind => [kind, groupCounts()])) as Record<PushProviderKind, ReturnType<typeof groupCounts>>;
  for (const entry of Object.values(value.outcomes)) {
    const row: DiagnosticRow = entry && typeof entry === 'object' ? entry as DiagnosticRow : {};
    const delivery = enumValue(deliveryStates, row.status, 'unknown');
    const hasReceipt = typeof row.receiptHash === 'string' && /^[a-f0-9]{64}$/.test(row.receiptHash);
    const worker = row.worker !== undefined
      ? enumValue(reportedWorkerStates, row.worker?.status, 'unknown')
      : hasReceipt ? 'not_reported' : 'receipt_not_enabled';
    const provider = enumValue(kinds, row.providerKind, 'unknown');
    for (const group of [totals, providers[provider]]) {
      group.targetRows += 1;
      // Reservation counts are NOT guaranteed network dispatch counts.
      if (typeof row.reservationsRecorded === 'number' && Number.isSafeInteger(row.reservationsRecorded) && row.reservationsRecorded > 0) {
        group.reservationsRecorded += row.reservationsRecorded;
      } else {
        group.reservationCountUnknown += 1;
      }
      group.delivery[delivery] += 1;
      group.worker[worker] += 1;
    }
  }
  return { version: 1, date: value.date, ...totals, providers };
}
export function logPushDiagnostic(state: unknown): void {
  try {
    const report = pushDiagnosticSnapshot(state);
    if (report) console.info('PUSH_DEVICE_DIAGNOSTIC:', JSON.stringify(report));
  } catch { /* Diagnostics must never break delivery, storage, or receipt responses. */ }
}
