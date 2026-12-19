import crypto from 'node:crypto';

export type QrSubjectKind = 'cattle' | 'calf' | 'pen';
export type QrSubject = {
  farmId: string;
  kind: QrSubjectKind;
  recordId: string;
};

export type QrTokenRecord = QrSubject & {
  tokenDigest: string;
  createdAt: string;
  revokedAt?: string;
};

const TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^fpqr1_[A-Za-z0-9_-]{43}$/;

/**
 * Unpredictable bearer-style locator. Never place farm IDs, animal IDs,
 * names, user information, or actual animal records inside a printed QR.
 * Possessing the locator alone must NEVER authorize access to any record.
 */
export function createQrToken(): string {
  return `fpqr1_${crypto.randomBytes(TOKEN_BYTES).toString('base64url')}`;
}

export function isQrToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_PATTERN.test(value);
}

/** Save only the digest on the server; the printed token is never persisted. */
export function digestQrToken(value: string): string {
  if (!isQrToken(value)) throw new Error('QR_TOKEN_INVALID');
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Server-side locator comparison. The caller must also verify the signed-in
 * farmer's current farm ID, effective paid entitlement and record permission.
 */
export function resolveQrToken(
  token: unknown,
  tokenRecords: readonly QrTokenRecord[],
  authenticatedFarmId: string,
): QrSubject | null {
  if (!isQrToken(token) || !authenticatedFarmId) return null;
  const digest = Buffer.from(digestQrToken(token), 'hex');
  for (const record of tokenRecords) {
    if (record.revokedAt || !record.recordId || record.farmId !== authenticatedFarmId) continue;
    if (record.kind !== 'cattle' && record.kind !== 'calf' && record.kind !== 'pen') continue;
    if (!/^[a-f0-9]{64}$/.test(record.tokenDigest)) continue;
    const saved = Buffer.from(record.tokenDigest, 'hex');
    if (crypto.timingSafeEqual(saved, digest)) {
      return { farmId: record.farmId, kind: record.kind, recordId: record.recordId };
    }
  }
  return null;
}
