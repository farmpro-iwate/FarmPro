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
  /** Public random nonce; never the raw QR token or the secret. */
  reprintNonce?: string;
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

/** A purpose-separated key derives a reproducible opaque token from a random nonce.
 * The production auth secret is already required; its rotation must not affect
 * existing printed codes (resolution uses the digest, not this derivation).
 */
export function deriveQrToken(record: QrSubject & { reprintNonce?: string }): string | null {
  const secret = process.env.FARMPRO_AUTH_SECRET?.trim();
  if (!secret || !record.reprintNonce || !/^[a-f0-9]{64}$/.test(record.reprintNonce)) return null;
  const key = crypto.createHmac('sha256', secret).update('FarmPro-QR-label-reprint-key-v1').digest();
  const material = JSON.stringify([record.farmId, record.kind, record.recordId, record.reprintNonce]);
  return 'fpqr1_' + crypto.createHmac('sha256', key).update(material).digest('base64url');
}

export function createQrLabelRecord(subject: QrSubject, createdAt: string): { record: QrTokenRecord; token: string } {
  const reprintNonce = crypto.randomBytes(32).toString('hex');
  const derived = deriveQrToken({ ...subject, reprintNonce });
  const token = derived ?? createQrToken();
  return { token, record: { ...subject, createdAt, tokenDigest: digestQrToken(token),
    ...(derived ? { reprintNonce } : {}) } };
}

/** The raw printed token is never persisted. */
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
