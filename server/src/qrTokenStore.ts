import { currentFarmId } from './farmContext';
import { readJson } from './jsonStore';
import { digestQrToken, isQrToken, resolveQrToken, type QrSubject, type QrTokenRecord } from './qrToken';

/**
 * QR tokens are stored only as SHA-256 digests in the current farm's
 * private server storage. Issuance/revocation are deliberately NOT exposed.
 */
const FILE = 'qr-tokens.json';

export async function resolveCurrentFarmQrToken(token: unknown): Promise<QrSubject | null> {
  const farmId = currentFarmId();
  if (!farmId) throw new Error('QR_FARM_CONTEXT_REQUIRED');
  const raw = await readJson<unknown>(FILE, []);
  if (!Array.isArray(raw)) throw new Error('QR_TOKEN_LEDGER_INVALID');
  // Fail closed on a corrupted ledger; don't let ambiguous records resolve.
  for (const record of raw) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('QR_TOKEN_LEDGER_INVALID');
    const r = record as Partial<QrTokenRecord>;
    if (r.farmId !== farmId || typeof r.recordId !== 'string' ||
        (r.kind !== 'pen' && r.kind !== 'cattle' && r.kind !== 'calf') ||
        typeof r.tokenDigest !== 'string' || !/^[0-9a-f]{64}$/.test(r.tokenDigest) ||
        typeof r.createdAt !== 'string' || !Number.isFinite(Date.parse(r.createdAt)) ||
        (r.revokedAt !== undefined && (typeof r.revokedAt !== 'string' || !Number.isFinite(Date.parse(r.revokedAt))))) {
      throw new Error('QR_TOKEN_LEDGER_INVALID');
    }
  }
  const records = raw as QrTokenRecord[];
  if (!isQrToken(token)) return null;
  const digest = digestQrToken(token);
  // A duplicate digest is ambiguous even when all records refer to one subject.
  if (records.filter(r => r.tokenDigest === digest).length !== 1) return null;
  const found = resolveQrToken(token, records, farmId);
  if (!found) return null;
  return found;
}
