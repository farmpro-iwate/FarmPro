import { getAuthToken, getStoredAuthUser, type AuthUser } from './authClient';
import { getAllRecords } from '../storage/repository';
import type { StoredRecord } from '../storage/types';
import type { Cattle, CattleStage } from '../types/cattle';
import type { Calf } from '../types/calf';
import { isQrServerAnimal, resolveQrPenAnimalsForDevice, type QrServerAnimal } from '../utils/qrPenIdentity';

export type QrPenSession = { userId: string; farmId: string; token: string; plan: AuthUser['plan']; role: AuthUser['role'] };
type Identity = { earTag: string; identificationNumber: string; name: string; birthday: string; sex: string };
export type QrManagementPen = { id: string; name: string; placementCount: number; unverifiedCount: number };
export type QrRemoteCandidate = QrServerAnimal & Identity & { active: boolean; fromPenId: string | null };
export type QrPlacementCandidate = QrRemoteCandidate & { localId: number; canPlace: boolean; stage?: CattleStage };
export type QrPenManagementSnapshot = {
  session: QrPenSession; revision: number; pens: QrManagementPen[]; animals: QrPlacementCandidate[];
  excludedCount: number;
  /** Locally registered growing cattle that are not currently eligible for QR issuance. */
  unavailableGrowingCount?: number;
};

const base = '/api/qr-management/pens';
const penId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value);
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const realTag = (value: string) => Boolean(value && !/^TEMP-/i.test(value));
export const qrCandidateKey = (animal: Pick<QrServerAnimal, 'kind' | 'id'>) => animal.kind + ':' + animal.id;

function captureSession(): QrPenSession {
  const user = getStoredAuthUser(), token = getAuthToken();
  if (!user?.active || !user.id || !user.farmId || !token || (user.plan !== 'standard' && user.plan !== 'pro'))
    throw new Error('QR管理試用版には対象農場のStandardまたはProのログインが必要です。');
  return { userId: user.id, farmId: user.farmId, token, plan: user.plan, role: user.role };
}
export function isQrPenSessionCurrent(session: QrPenSession): boolean {
  try {
    const current = captureSession();
    return current.userId === session.userId && current.farmId === session.farmId &&
      current.token === session.token && current.plan === session.plan && current.role === session.role;
  } catch { return false; }
}
function assertSession(session: QrPenSession) {
  if (!isQrPenSessionCurrent(session)) throw new Error('ログイン先の農場が変わりました。画面を開き直してください。');
}
type LocalCattle = Cattle & StoredRecord & { deletedAt?: string };
type LocalCalf = Calf & StoredRecord & { deletedAt?: string };

async function getDeviceAnimals(session: QrPenSession) {
  assertSession(session);
  // Read the current device ledger without triggering cloud pulls, sync or saves.
  const [cattle, calves] = await Promise.all([
    getAllRecords<LocalCattle>('cattle'), getAllRecords<LocalCalf>('calves'),
  ]);
  assertSession(session);
  return { cattle, calves };
}
function getIdentity(animal: QrRemoteCandidate): Identity {
  return { earTag: animal.earTag, identificationNumber: animal.identificationNumber, name: animal.name,
    birthday: animal.birthday, sex: animal.sex };
}
function resolveCandidate(animal: QrRemoteCandidate, cattle: readonly LocalCattle[], calves: readonly LocalCalf[]): QrPlacementCandidate | null {
  const matches = resolveQrPenAnimalsForDevice([animal], cattle, calves, true);
  if (matches.animals.length !== 1 || matches.unavailableCount) return null;
  const match = matches.animals[0];
  const records = animal.kind === 'cattle' ? cattle : calves;
  const locals = records.filter(row => row.id === match.id);
  if (locals.length !== 1) return null;
  const local = locals[0];
  // An official ID may confirm a real physical animal, but discrepant real tags
  // or a locally pending change of identity must be reconciled before movement.
  const localTag = String(animal.kind === 'cattle' ? (local as Cattle).earTag : (local as Calf).calfNumber).trim();
  if (realTag(animal.earTag) && localTag !== animal.earTag) return null;
  if (String(local.identificationNumber || '').trim() !== animal.identificationNumber) return null;
  const localActive = !local.lifecycle?.death && (animal.kind === 'cattle' ||
    (['販売予定', '育成中', '繁殖候補として留保'].includes((local as Calf).managementStatus) && !(local as Calf).promotedCattleId && !(local as Calf).promotedAt));
  // An already placed terminal animal may be removed but never put into a new pen.
  return { ...animal, localId: match.id, canPlace: animal.active && localActive,
    ...(animal.kind === 'cattle' ? { stage: (local as Cattle).stage === '育成牛' ? '育成牛' : '繁殖牛' } : {}) };
}

function parseView(raw: unknown): { revision: number; pens: QrManagementPen[]; animals: QrRemoteCandidate[]; excludedCount: number } {
  if (!raw || typeof raw !== 'object') throw new Error('牛房情報の形式を確認できません。');
  const r = raw as { revision: number; pens: QrManagementPen[]; animals: QrRemoteCandidate[]; excludedCount: number };
  if (!count(r.revision) || !count(r.excludedCount) || !Array.isArray(r.pens) || !Array.isArray(r.animals) ||
    r.pens.some(p => !p || !penId(p.id) || typeof p.name !== 'string' || !p.name.trim() ||
      !count(p.placementCount) || !count(p.unverifiedCount) || p.unverifiedCount > p.placementCount))
    throw new Error('牛房情報の形式を確認できません。');
  const ids = new Set(r.pens.map(p => p.id));
  if (ids.size !== r.pens.length || r.animals.some(a => !a || !['cattle', 'calf'].includes(a.kind) ||
    !isQrServerAnimal(a) || typeof a.active !== 'boolean' ||
    (a.fromPenId !== null && !ids.has(a.fromPenId)) ||
    ![a.earTag, a.identificationNumber, a.name, a.birthday, a.sex].every(v => typeof v === 'string' && v === v.trim()) ||
    !(realTag(a.earTag) || realTag(a.identificationNumber)) || !a.name || !/^\d{4}-\d{2}-\d{2}$/.test(a.birthday) ||
    !['雌', '雄', '去勢'].includes(a.sex))) throw new Error('個体一覧の形式を確認できません。');
  if (new Set(r.animals.map(qrCandidateKey)).size !== r.animals.length) throw new Error('個体一覧に重複があります。');
  return r;
}
async function request(session: QrPenSession, path: string, signal?: AbortSignal, body?: unknown): Promise<Response> {
  assertSession(session);
  const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + session.token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    cache: 'no-store', redirect: 'error', signal, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  assertSession(session);
  if (!response.ok) {
    if (response.status === 403) throw new Error('QR管理試用版の対象外、または操作権限がありません。');
    if (response.status === 409) throw new Error('牛房・個体情報が変更されました。最新の一覧を確認してから操作してください。');
    if (response.status === 401) throw new Error('ログインを確認してください。');
    throw new Error(body === undefined ? '牛房の一覧を読み込めませんでした。' : '保存結果を確認できませんでした。最新の一覧を確認してください。');
  }
  return response;
}
export async function getQrPenManagementSnapshot(signal?: AbortSignal): Promise<QrPenManagementSnapshot> {
  const session = captureSession();
  const response = await request(session, '/management', signal);
  const view = parseView(await response.json());
  const { cattle, calves } = await getDeviceAnimals(session);
  assertSession(session);
  const matched = view.animals.map(a => resolveCandidate(a, cattle, calves)).filter((a): a is QrPlacementCandidate => a !== null);
  const duplicateLocal = new Map<string, number>();
  for (const animal of matched) {
    const key = animal.kind + ':' + animal.localId;
    duplicateLocal.set(key, (duplicateLocal.get(key) || 0) + 1);
  }
  const animals = matched.filter(a => duplicateLocal.get(a.kind + ':' + a.localId) === 1 && (a.canPlace || a.fromPenId !== null));
  // Stage is display metadata read from the matched device cattle ledger.
  // It must never change stable QR identity or create a second record.
  const eligibleGrowing = new Set(animals.filter(a => a.kind === 'cattle' && a.stage === '育成牛' && a.canPlace).map(a => a.localId));
  const unavailableGrowingCount = cattle.filter(c => c.stage === '育成牛' && !c.deletedAt && !c.lifecycle?.death &&
    !eligibleGrowing.has(c.id)).length;
  return { session, revision: view.revision, pens: view.pens, animals, excludedCount: view.excludedCount + view.animals.length - animals.length,
    unavailableGrowingCount };
}
function requireOwner(snapshot: QrPenManagementSnapshot) {
  assertSession(snapshot.session);
  if (snapshot.session.role !== 'owner') throw new Error('牛房の設定は農場の代表アカウントで行ってください。');
}
export async function createQrManagementPen(snapshot: QrPenManagementSnapshot, name: string): Promise<void> {
  requireOwner(snapshot);
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 80 || snapshot.pens.some(p => p.name === trimmed)) throw new Error('重複しない牛房名を入力してください（80文字以内）。');
  await request(snapshot.session, '', undefined, { name: trimmed, expectedRevision: snapshot.revision });
}
export async function moveQrManagementAnimal(snapshot: QrPenManagementSnapshot, animal: QrPlacementCandidate, toPenId: string | null): Promise<void> {
  requireOwner(snapshot);
  const selected = snapshot.animals.find(a => qrCandidateKey(a) === qrCandidateKey(animal));
  // The candidate must be the actual selected member of this unchanged snapshot.
  if (!selected || selected !== animal || selected.fromPenId === toPenId ||
      (toPenId !== null && (!selected.canPlace || !snapshot.pens.some(p => p.id === toPenId)))) throw new Error('移動する個体と移動先を選び直してください。');
  const { cattle, calves } = await getDeviceAnimals(snapshot.session);
  const current = resolveCandidate(selected, cattle, calves);
  if (!current || current.localId !== selected.localId || (toPenId !== null && !current.canPlace))
    throw new Error('端末の個体情報が変わりました。保存せず、台帳を確認してください。');
  requireOwner(snapshot);
  await request(snapshot.session, '/move-animal', undefined, {
    animal: { kind: selected.kind, recordId: String(selected.id) }, expectedIdentity: getIdentity(selected),
    expectedRevision: snapshot.revision, expectedFromPenId: selected.fromPenId, toPenId,
  });
}
