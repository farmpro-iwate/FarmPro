import { readJson, writeJson } from './jsonStore';
import { currentFarmId } from './farmContext';
import { createQrToken, digestQrToken, resolveQrToken, type QrTokenRecord } from './qrToken';

const FILE = 'qr-locator-tokens.json';

/** QR labels contain only an opaque locator. Save its digest, never the plaintext token. */
async function readTokens(): Promise<QrTokenRecord[]> {
  if (!currentFarmId()) throw new Error('QR_FARM_CONTEXT_REQUIRED');
  const records = await readJson<QrTokenRecord[]>(FILE, []);
  if (!Array.isArray(records) || records.some(row => !row || typeof row !== 'object' ||
    typeof row.farmId !== 'string' || row.farmId !== currentFarmId() ||
    (row.kind !== 'pen' && row.kind !== 'cattle' && row.kind !== 'calf') ||
    typeof row.recordId !== 'string' || !row.recordId ||
    typeof row.createdAt !== 'string' || !Number.isFinite(Date.parse(row.createdAt)) ||
    typeof row.tokenDigest !== 'string' || !/^[a-f0-9]{64}$/.test(row.tokenDigest) ||
    (row.revokedAt !== undefined && (typeof row.revokedAt !== 'string' || !Number.isFinite(Date.parse(row.revokedAt)))))) {
    throw new Error('QR_TOKEN_STORE_INVALID');
  }
  if (new Set(records.map(row => row.tokenDigest)).size !== records.length) throw new Error('QR_TOKEN_STORE_INVALID');
  return records;
}

export async function issueQrPenLocator(penId: string): Promise<{ token: string; issuedAt: string }> {
  if (!/^[0-9a-f-]{36}$/i.test(penId)) throw new Error('QR_PEN_INVALID');
  const records = await readTokens();
  const token = createQrToken();
  const issuedAt = new Date().toISOString();
  const next: QrTokenRecord[] = [
    ...records.map(row => row.kind === 'pen' && row.recordId === penId && !row.revokedAt
      ? { ...row, revokedAt: issuedAt } : row),
    { farmId: currentFarmId(), kind: 'pen', recordId: penId, tokenDigest: digestQrToken(token), createdAt: issuedAt },
  ];
  await writeJson(FILE, next);
  return { token, issuedAt };
}

export async function revokeQrPenLocator(penId: string): Promise<{ revoked: boolean }> {
  const records = await readTokens();
  const now = new Date().toISOString();
  let changed = false;
  const next = records.map(row => {
    if (row.kind === 'pen' && row.recordId === penId && !row.revokedAt) {
      changed = true;
      return { ...row, revokedAt: now };
    }
    return row;
  });
  if (changed) await writeJson(FILE, next);
  return { revoked: changed };
}

export async function resolveQrPenLocator(token: string): Promise<{ penId: string } | null> {
  const records = await readTokens();
  const subject = resolveQrToken(token, records, currentFarmId());
  return subject?.kind === 'pen' ? { penId: subject.recordId } : null;
}
