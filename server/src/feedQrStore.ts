import crypto from 'node:crypto';
import { currentFarmId } from './farmContext';
import { withFarmRequest } from './farmRequestGate';
import { readJson, writeJson } from './jsonStore';
import type { SyncedMasterRecord } from './masterRecordSyncStore';

const FILE = 'feed-qr-labels.json';
const MASTER_FILE = 'master-record-sync.json';
export const isFeedQrToken = (value: unknown): value is string =>
  typeof value === 'string' && /^fpfeed1_[A-Za-z0-9_-]{43}$/.test(value);
export type FeedQrIdentity = { id: string; name: string; createdAt: string };
type FeedQrRecord = { farmId: string; masterId: string; masterCreatedAt: string; masterName: string; nonce: string; digest: string; issuedAt: string; revokedAt?: string };
const validDate = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && Number.isFinite(Date.parse(v));
const validId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 2048 && v === v.trim();
export function isFeedQrIdentity(v: unknown): v is FeedQrIdentity {
  if (!v || typeof v !== 'object') return false;
  const r = v as Partial<FeedQrIdentity>;
  return validId(r.id) && typeof r.name === 'string' && !!r.name.trim() && r.name === r.name.trim() && validDate(r.createdAt);
}
function farm(): string {
  const id = currentFarmId();
  if (!id) throw new Error('FEED_QR_FARM_REQUIRED');
  return id;
}
async function readArray(file: string): Promise<unknown[]> {
  try {
    const rows = await readJson<unknown>(file);
    if (!Array.isArray(rows)) throw new Error('FEED_QR_LEDGER_INVALID');
    return rows;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
}
async function ledger(): Promise<FeedQrRecord[]> {
  const id = farm(), rows = await readArray(FILE);
  const seen = new Set<string>();
  for (const row of rows) {
    const r = row as Partial<FeedQrRecord> | null;
    if (!r || r.farmId !== id || !validId(r.masterId) || !validDate(r.masterCreatedAt) || typeof r.masterName !== 'string' || !r.masterName.trim() ||
        typeof r.nonce !== 'string' || !/^[a-f0-9]{64}$/.test(r.nonce) ||
        typeof r.digest !== 'string' || !/^[a-f0-9]{64}$/.test(r.digest) || seen.has(r.digest) ||
        !validDate(r.issuedAt) || (r.revokedAt !== undefined && !validDate(r.revokedAt)))
      throw new Error('FEED_QR_LEDGER_INVALID');
    seen.add(r.digest);
  }
  return rows as FeedQrRecord[];
}
/** No fallback by display name or legacy numeric ID. Only an active, unique,
// cloud-acknowledged master is eligible. A recreated master has a new incarnation. */
export function eligibleFeedQrMasters(rows: readonly SyncedMasterRecord[]): FeedQrIdentity[] {
  const key = (r: SyncedMasterRecord) => String(r.name || '').trim().toLocaleLowerCase();
  return rows.filter(r => r?.category === 'feed' && r.active === true && !r.deletedAt &&
    isFeedQrIdentity(r) && validDate(r.cloudUpdatedAt) &&
    rows.filter(other => other?.id === r.id).length === 1 &&
    rows.filter(other => other?.category === 'feed' && !other.deletedAt && key(other) === key(r)).length === 1)
    .map(r => ({ id: r.id, name: r.name, createdAt: r.createdAt! }));
}
async function masters() {
  return eligibleFeedQrMasters(await readArray(MASTER_FILE) as SyncedMasterRecord[]);
}
// Kept outside the disk snapshot (Render environment). After disaster restore,
// advance it before reopening the service so a rolled-back revocation cannot
// revive an old printed feed QR. Never clear or move it backwards.
function recoveryCutoff(): number | null {
  const raw = process.env.FARMPRO_FEED_QR_RECOVERY_CUTOFF;
  if (raw === undefined) return null;
  const value = Date.parse(raw);
  if (!Number.isFinite(value) || new Date(value).toISOString() !== raw || value >= Date.now())
    throw new Error('FEED_QR_RECOVERY_CUTOFF_INVALID');
  return value;
}
function matches(r: FeedQrRecord, feed: FeedQrIdentity, cutoff: number | null) {
  return r.masterId === feed.id && r.masterCreatedAt === feed.createdAt && r.masterName === feed.name && !r.revokedAt &&
    (cutoff === null || Date.parse(r.issuedAt) > cutoff);
}
function sameIdentity(a: FeedQrIdentity, b: FeedQrIdentity) {
  return a.id === b.id && a.createdAt === b.createdAt && a.name === b.name;
}
function digest(token: string) {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}
function derive(record: Pick<FeedQrRecord,'farmId'|'masterId'|'masterCreatedAt'|'masterName'|'nonce'>): string {
  const secret = process.env.FARMPRO_AUTH_SECRET?.trim();
  if (!secret) throw new Error('FEED_QR_REPRINT_KEY_REQUIRED');
  const key = crypto.createHmac('sha256', secret).update('FarmPro-feed-QR-label-key-v1').digest();
  return 'fpfeed1_' + crypto.createHmac('sha256', key)
    .update(JSON.stringify([record.farmId, record.masterId, record.masterCreatedAt, record.masterName, record.nonce])).digest('base64url');
}
function labelVersion(rows: FeedQrRecord[], feed: FeedQrIdentity, cutoff: number | null) {
  const active = rows.filter(r => matches(r, feed, cutoff)).map(r => r.digest).sort();
  return crypto.createHash('sha256').update(JSON.stringify(cutoff === null ? active : [cutoff, ...active])).digest('hex');
}
export async function listFeedQrLabels() {
  return withFarmRequest(farm(), async () => {
    const cutoff = recoveryCutoff();
    const [feeds, records] = await Promise.all([masters(), ledger()]);
    return feeds.map(feed => ({ ...feed, issued: records.some(r => matches(r, feed, cutoff)), version: labelVersion(records, feed, cutoff) }));
  });
}
/** Reprint reuses the opaque token. A secret rotation may add a new printable
 * token, but never silently revokes existing printed labels. */
export async function printFeedQrLabel(expected: FeedQrIdentity, issued: boolean, version: string) {
  return withFarmRequest(farm(), async () => {
    const cutoff = recoveryCutoff();
    const feed = (await masters()).find(r => sameIdentity(r, expected));
    if (!feed) throw new Error('FEED_QR_STALE');
    const rows = await ledger();
    const active = rows.filter(r => matches(r, feed, cutoff));
    if (Boolean(active.length) !== issued || labelVersion(rows, feed, cutoff) !== version) throw new Error('FEED_QR_STALE');
    for (const row of [...active].reverse()) {
      const token = derive(row);
      if (digest(token) === row.digest) return { ...feed, token };
    }
    const record: FeedQrRecord = { farmId: farm(), masterId: feed.id, masterCreatedAt: feed.createdAt, masterName: feed.name,
      nonce: crypto.randomBytes(32).toString('hex'), digest: '', issuedAt: new Date().toISOString() };
    if (cutoff !== null && Date.parse(record.issuedAt) <= cutoff) throw new Error('FEED_QR_RECOVERY_CUTOFF_INVALID');
    const token = derive(record);
    record.digest = digest(token);
    if (rows.some(r => r.digest === record.digest)) throw new Error('FEED_QR_COLLISION');
    // Explicit issuance for a renamed/recreated master must not revive old labels
    // if the old name is ever restored. Never revoke a different master ID.
    const previous = rows.map(r => r.masterId === feed.id && !matches(r,feed,cutoff) && !r.revokedAt
      ? {...r, revokedAt: record.issuedAt} : r);
    await writeJson(FILE, [...previous, record]);
    return { ...feed, token };
  });
}
export async function revokeFeedQrLabel(expected: FeedQrIdentity, version: string) {
  return withFarmRequest(farm(), async () => {
    const cutoff = recoveryCutoff();
    const feed = (await masters()).find(r => sameIdentity(r, expected));
    if (!feed) throw new Error('FEED_QR_STALE');
    const rows = await ledger();
    if (!rows.some(r => matches(r, feed, cutoff)) || labelVersion(rows, feed, cutoff) !== version) throw new Error('FEED_QR_STALE');
    const revokedAt = new Date().toISOString();
    await writeJson(FILE, rows.map(r => matches(r, feed, cutoff) ? { ...r, revokedAt } : r));
  });
}
/** The authenticated farm owns the lookup; QR possession is never authorization. */
export async function resolveFeedQrLabel(token: unknown): Promise<FeedQrIdentity | null> {
  const id = farm();
  if (!isFeedQrToken(token)) return null;
  return withFarmRequest(id, async () => {
    const cutoff = recoveryCutoff();
    const rows = await ledger();
    const wanted = Buffer.from(digest(token), 'hex');
    const record = rows.find(r => crypto.timingSafeEqual(Buffer.from(r.digest, 'hex'), wanted));
    if (!record || record.revokedAt) return null;
    return (await masters()).find(r => matches(record, r, cutoff)) ?? null;
  });
}
