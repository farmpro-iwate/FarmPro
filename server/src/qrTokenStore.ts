import crypto from 'node:crypto';
import { currentFarmId } from './farmContext';
import { readJson, writeJson } from './jsonStore';
import { withFarmRequest } from './farmRequestGate';
import { createQrLabelRecord, deriveQrToken, digestQrToken, isQrToken, resolveQrToken, type QrSubject, type QrTokenRecord } from './qrToken';

/** QR records store a digest and, for new labels, an independent random nonce. */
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
        (r.reprintNonce !== undefined && (typeof r.reprintNonce !== 'string' || !/^[a-f0-9]{64}$/.test(r.reprintNonce))) ||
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
      const { record, token } = createQrLabelRecord({farmId, kind:s.kind, recordId:s.recordId}, now);
      if (digests.has(record.tokenDigest)) throw new Error('QR_TOKEN_COLLISION');
      digests.add(record.tokenDigest);
      next.push(record);
      labels.push({kind:s.kind, recordId:s.recordId, token});
    }
    await writeJson(FILE, next);
    return labels;
  });
}
/** Revision is an opaque hash of the active ledger, not a raw token/digest. */
function activeRevision(records: readonly QrTokenRecord[]): string {
  return crypto.createHash('sha256').update(JSON.stringify(records.filter(r=>!r.revokedAt)
    .map(r=>[subjectKey(r),r.tokenDigest]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))))).digest('hex');
}
export async function currentFarmQrPrintState(): Promise<{subjects:LabelSubject[]; revision:string}> {
  const records = await readLedger();
  const active = new Map<string, LabelSubject>();
  for (const r of records) if (!r.revokedAt) active.set(subjectKey(r),{kind:r.kind,recordId:r.recordId});
  return {subjects:[...active.values()], revision:activeRevision(records)};
}
export type PrintLabelSubject = LabelSubject & { issued: boolean };
/** Print: reuse the latest reproducible active QR, otherwise append a new
 * label without revoking legacy codes. Rotate: explicitly invalidate ONLY
 * selected issued subjects, with a stale-confirmation guard. Both are atomic.
 */
export async function printCurrentFarmQrLabels(subjects: readonly PrintLabelSubject[],
  mode: 'print' | 'rotate', expectedRevision?: string): Promise<Array<LabelSubject & {token:string}>> {
  const farmId = currentFarmId();
  if (!farmId) throw new Error('QR_FARM_CONTEXT_REQUIRED');
  if (!subjects.length || subjects.length > 500 ||
      subjects.some(s=>!['pen','cattle','calf'].includes(s.kind)||!s.recordId||typeof s.issued!=='boolean') ||
      new Set(subjects.map(subjectKey)).size!==subjects.length ||
      (mode!=='print'&&mode!=='rotate') || (mode==='rotate'&&subjects.some(s=>!s.issued))) throw new Error('QR_SUBJECT_INVALID');
  return withFarmRequest(farmId, async ()=>{
    const records=await readLedger();
    const active=new Map<string,QrTokenRecord[]>();
    const counts=new Map<string,number>();
    for(const r of records){
      counts.set(r.tokenDigest,(counts.get(r.tokenDigest)??0)+1);
      if(!r.revokedAt){
        const key=subjectKey(r);
        const list=active.get(key)??[];
        list.push(r);active.set(key,list);
      }
    }
    if(subjects.some(s=>active.has(subjectKey(s))!==s.issued) ||
      (mode==='rotate' && expectedRevision!==activeRevision(records))) throw new Error('QR_PRINT_CONFLICT');
    const now=new Date().toISOString();
    const selected=new Set(subjects.map(subjectKey));
    const next=mode==='rotate'?records.map(r=>!r.revokedAt&&selected.has(subjectKey(r))?{...r,revokedAt:now}:r):[...records];
    let changed=mode==='rotate';
    const labels:Array<LabelSubject & {token:string}>=[];
    for(const s of subjects){
      let token:string|null=null;
      const previous=active.get(subjectKey(s))??[];
      if(mode==='print'){
        // Old digest-only labels and labels from a previous secret remain
        // valid. Their original text cannot be recovered; make a new copy.
        for(const r of [...previous].reverse()){
          const candidate=deriveQrToken(r);
          if(candidate&&counts.get(r.tokenDigest)===1&&digestQrToken(candidate)===r.tokenDigest){token=candidate;break;}
        }
      }
      if(!token){
        const label=createQrLabelRecord({farmId,kind:s.kind,recordId:s.recordId},now);
        if(!label.record.reprintNonce) throw new Error('QR_REPRINT_KEY_REQUIRED');
        if(counts.has(label.record.tokenDigest))throw new Error('QR_TOKEN_COLLISION');
        counts.set(label.record.tokenDigest,1);
        next.push(label.record); token=label.token; changed=true;
      }
      labels.push({kind:s.kind,recordId:s.recordId,token});
    }
    if(changed)await writeJson(FILE,next);
    return labels;
  });
}
export async function currentFarmQrLabelIssued(subject: LabelSubject): Promise<boolean> {
  return (await readLedger()).some(r => r.kind === subject.kind && r.recordId === subject.recordId && !r.revokedAt);
}

/** Ordinary issue must never invalidate an existing printed label. */
export async function rotateCurrentFarmQrToken(subject: LabelSubject, createOnly = false): Promise<string> {
  const farmId = currentFarmId();
  if (!farmId) throw new Error('QR_FARM_CONTEXT_REQUIRED');
  return withFarmRequest(farmId, async () => {
  const records = await readLedger();
  if (!['pen', 'cattle', 'calf'].includes(subject.kind) || !subject.recordId) throw new Error('QR_SUBJECT_INVALID');
  if (createOnly && records.some(r => r.kind === subject.kind && r.recordId === subject.recordId && !r.revokedAt))
    throw new Error('QR_ALREADY_ISSUED');
  const now = new Date().toISOString();
  const {record, token} = createQrLabelRecord({farmId, kind:subject.kind, recordId:subject.recordId}, now);
  if (records.some(r => r.tokenDigest === record.tokenDigest)) throw new Error('QR_TOKEN_COLLISION');
  const next = records.map(r =>
    r.kind === subject.kind && r.recordId === subject.recordId && !r.revokedAt
      ? { ...r, revokedAt: now } : r);
  next.push(record);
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
