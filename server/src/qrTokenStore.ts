import { currentFarmId } from './farmContext';
import { readJson, writeJson } from './jsonStore';
import { withFarmRequest } from './farmRequestGate';
import { createQrToken, digestQrToken, isQrToken, resolveQrToken, type QrSubject, type QrTokenRecord } from './qrToken';

/** QR tokens persist only as SHA-256 digests inside the authenticated farm. */
const FILE = 'qr-tokens.json';

async function readLedger(): Promise<QrTokenRecord[]> {
  const farmId = currentFarmId();
  if (!farmId) throw new Error('QR_FARM_CONTEXT_REQUIRED');
  let raw: unknown;
  try { raw = await readJson<unknown>(FILE); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    raw = [];
  }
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
  return raw as QrTokenRecord[];
}

export async function resolveCurrentFarmQrToken(token: unknown): Promise<QrSubject | null> {
  const farmId = currentFarmId();
  if (!farmId) throw new Error('QR_FARM_CONTEXT_REQUIRED');
  const records = await readLedger();
  if (!isQrToken(token)) return null;
  const digest = digestQrToken(token);
  // A duplicate digest is ambiguous even when all records refer to one subject.
  if (records.filter(r => r.tokenDigest === digest).length !== 1) return null;
  const found = resolveQrToken(token, records, farmId);
  if (!found) return null;
  return found;
}

export type LabelSubject = Pick<QrSubject, 'kind' | 'recordId'>;
const subjectKey = (subject: LabelSubject) => subject.kind + ':' + subject.recordId;
export async function currentFarmIssuedQrSubjects(): Promise<LabelSubject[]> {
  const active = new Map<string, LabelSubject>();
  for (const r of await readLedger()) {
    if (!r.revokedAt) active.set(subjectKey(r), {kind:r.kind, recordId:r.recordId});
  }
  return [...active.values()];
}

/** First issue only. The whole selection succeeds in one atomic ledger write,
 * or no label is issued. Previously issued labels are never changed. */
export async function issueCurrentFarmQrLabels(subjects: readonly LabelSubject[]): Promise<Array<LabelSubject & {token:string}>> {
  const farmId = currentFarmId();
  if (!farmId) throw new Error('QR_FARM_CONTEXT_REQUIRED');
  if (!subjects.length || subjects.length > 500 ||
      subjects.some(s => !['pen','cattle','calf'].includes(s.kind) || !s.recordId) ||
      new Set(subjects.map(subjectKey)).size !== subjects.length) throw new Error('QR_SUBJECT_INVALID');
  return withFarmRequest(farmId, async () => {
    const records = await readLedger();
    const active = new Set(records.filter(r => !r.revokedAt).map(subjectKey));
    if (subjects.some(s => active.has(subjectKey(s)))) throw new Error('QR_ALREADY_ISSUED');
    const digests = new Set(records.map(r => r.tokenDigest));
    const now = new Date().toISOString();
    const next = [...records];
    const labels: Array<LabelSubject & {token:string}> = [];
    for (const s of subjects) {
      const token = createQrToken();
      const digest = digestQrToken(token);
      if (digests.has(digest)) throw new Error('QR_TOKEN_COLLISION');
      digests.add(digest);
      next.push({farmId, kind:s.kind, recordId:s.recordId, tokenDigest:digest, createdAt:now});
      labels.push({kind:s.kind, recordId:s.recordId, token});
    }
    await writeJson(FILE, next);
    return labels;
  });
}
export async function currentFarmQrLabelIssued(subject: LabelSubject): Promise<boolean> {
  return (await readLedger()).some(r => r.kind === subject.kind && r.recordId === subject.recordId && !r.revokedAt);
}

/** Only the QR issuer response receives the raw token. It is never persisted.
 * Ordinary issue must never invalidate an existing printed label.
 */
export async function rotateCurrentFarmQrToken(subject: LabelSubject, createOnly = false): Promise<string> {
  const farmId = currentFarmId();
  if (!farmId) throw new Error('QR_FARM_CONTEXT_REQUIRED');
  return withFarmRequest(farmId, async () => {
  const records = await readLedger();
  if (!['pen', 'cattle', 'calf'].includes(subject.kind) || !subject.recordId) throw new Error('QR_SUBJECT_INVALID');
  if (createOnly && records.some(r => r.kind === subject.kind && r.recordId === subject.recordId && !r.revokedAt))
    throw new Error('QR_ALREADY_ISSUED');
  const now = new Date().toISOString();
  const token = createQrToken();
  const digest = digestQrToken(token);
  if (records.some(r => r.tokenDigest === digest)) throw new Error('QR_TOKEN_COLLISION');
  const next = records.map(r =>
    r.kind === subject.kind && r.recordId === subject.recordId && !r.revokedAt
      ? { ...r, revokedAt: now } : r);
  next.push({ farmId, kind: subject.kind, recordId: subject.recordId, tokenDigest: digest, createdAt: now });
  await writeJson(FILE, next);
  return token;
  });
}

/** Revokes every current QR label for this subject without exposing its token. */
export async function revokeCurrentFarmQrTokens(subject: Pick<QrSubject, 'kind' | 'recordId'>): Promise<number> {
  const farmId = currentFarmId();
  if (!farmId) throw new Error('QR_FARM_CONTEXT_REQUIRED');
  if (!['pen', 'cattle', 'calf'].includes(subject.kind) || !subject.recordId) throw new Error('QR_SUBJECT_INVALID');
  return withFarmRequest(farmId, async () => {
  const records = await readLedger();
  let changed = 0;
  const now = new Date().toISOString();
  const next = records.map(r => {
    if (r.kind === subject.kind && r.recordId === subject.recordId && !r.revokedAt) {
      changed++;
      return { ...r, revokedAt: now };
    }
    return r;
  });
  if (changed) await writeJson(FILE, next);
  return changed;
  });
}
