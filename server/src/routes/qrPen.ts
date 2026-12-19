import { Router } from 'express';
import { findCattle, listCattle, type Cattle } from '../dataStore';
import { findCalf, listCalves, type Calf } from '../calfStore';
import { hasActiveQrAddon } from '../qrAddonEntitlement';
import { resolveCurrentFarmQrToken, rotateCurrentFarmQrToken, revokeCurrentFarmQrTokens } from '../qrTokenStore';
import { createQrPen, moveQrPenAnimal, readQrPenRoster } from '../qrPenStore';
import { validPenAnimalIdentity, samePenAnimalIdentity, placementIdentityMatches,
  type PenAnimalRef, type PenAnimalIdentity, type PenRoster } from '../qrPenRoster';

type LedgerAnimal = { kind: 'cattle' | 'calf'; id: number; identity: PenAnimalIdentity; active: boolean };
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
function ledgerAnimal(kind: LedgerAnimal['kind'], row: Cattle | Calf): LedgerAnimal {
  return {
    kind, id: row.id,
    identity: { earTag: text(kind === 'cattle' ? (row as Cattle).earTag : (row as Calf).calfNumber),
      identificationNumber: text(row.identificationNumber), name: text(row.name),
      birthday: text(row.birthday), sex: text(row.sex) },
    // A culling decision alone is not an animal's departure; death, sale or
    // calf-to-cattle transition must not create a new placement.
    active: !row.lifecycle?.death && (kind === 'cattle' ||
      (['販売予定', '育成中', '繁殖候補として留保'].includes((row as Calf).managementStatus) && !(row as Calf).promotedCattleId)),
  };
}
const animalKey = (kind: LedgerAnimal['kind'], id: number | string) => kind + ':' + id;
const physicalId = (value: string) => value && !/^TEMP-/i.test(value) ? value : '';
function isUnambiguous(row: LedgerAnimal, rows: readonly LedgerAnimal[]): boolean {
  if (!Number.isSafeInteger(row.id) || row.id <= 0 || !validPenAnimalIdentity(row.identity)) return false;
  const { identificationNumber, earTag } = row.identity;
  return !rows.some(other => other !== row && (
    (other.kind === row.kind && other.id === row.id) ||
    (row.active && other.active && Boolean(physicalId(identificationNumber)) && identificationNumber === other.identity.identificationNumber) ||
    (other.kind === row.kind && Boolean(physicalId(earTag)) && earTag === other.identity.earTag)
  ));
}
async function readLedgerAnimals(): Promise<LedgerAnimal[]> {
  const [cattle, calves] = await Promise.all([listCattle(), listCalves()]);
  return [...cattle.map(row => ledgerAnimal('cattle', row)), ...calves.map(row => ledgerAnimal('calf', row))];
}
function managementView(roster: PenRoster, rows: readonly LedgerAnimal[]) {
  const placements = new Map(roster.placements.map(p => [animalKey(p.kind, p.recordId), p]));
  const safe = rows.filter(row => isUnambiguous(row, rows));
  const verified = safe.filter(row => {
    const placement = placements.get(animalKey(row.kind, row.id));
    return !placement || placementIdentityMatches(placement.identity, row.identity);
  });
  const verifiedKeys = new Set(verified.map(row => animalKey(row.kind, row.id)));
  const pens = roster.pens.map(({ id, name }) => {
    const members = roster.placements.filter(p => p.penId === id);
    return { id, name, placementCount: members.length,
      unverifiedCount: members.filter(p => !verifiedKeys.has(animalKey(p.kind, p.recordId))).length };
  });
  return { revision: roster.revision, pens, animals: verified
    .filter(row => row.active || placements.has(animalKey(row.kind, row.id)))
    .map(row => ({ id: row.id, kind: row.kind, ...row.identity, active: row.active,
      fromPenId: placements.get(animalKey(row.kind, row.id))?.penId ?? null })),
    excludedCount: rows.filter(row => row.active && !verifiedKeys.has(animalKey(row.kind, row.id))).length };
}


export const qrPenRouter = Router();
qrPenRouter.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

qrPenRouter.use(async (_req, res, next) => {
  const actor = res.locals.authUser;
  if (!actor) { res.status(401).json({ message: 'ログインを確認してください。' }); return; }
  if (!await hasActiveQrAddon(actor)) {
    res.status(403).json({ message: 'QR管理オプションの有効契約が確認できません。' });
    return;
  }
  next();
});

/**
 * QR scan lookup is read-only. The global requireAuth middleware and the QR
 * add-on gate above must both pass before a token can be resolved.
 * Never return an animal's record ID to the client: these numeric IDs can
 * collide with device-local IndexedDB identities.
 */
qrPenRouter.post('/resolve', async (req, res) => {
  const token = req.body?.token;
  if (typeof token !== 'string' || token.length > 128) {
    res.status(400).json({ message: 'QRコードの読み取り内容が不正です。' });
    return;
  }
  try {
    const subject = await resolveCurrentFarmQrToken(token);
    if (!subject) {
      res.status(404).json({ message: 'QRコードが見つからないか、無効になっています。' });
      return;
    }
    if (subject.kind === 'pen') {
      const roster = await readQrPenRoster();
      if (!roster.pens.some(pen => pen.id === subject.recordId)) {
        res.status(404).json({ message: '牛房が見つかりません。' });
        return;
      }
      res.json({ kind: 'pen', penId: subject.recordId });
      return;
    }
    // Individual-QR navigation will require a separate, safe mapping between
    // server and device records. Do not expose or navigate by a numeric ID.
    const id = Number(subject.recordId);
    const animal = Number.isSafeInteger(id) && id > 0
      ? subject.kind === 'cattle' ? await findCattle(id) : await findCalf(id)
      : undefined;
    if (!animal) {
      res.status(404).json({ message: '対象の個体が見つかりません。' });
      return;
    }
    res.json({
      kind: subject.kind,
      animal: {
        earTag: subject.kind === 'cattle' ? ('earTag' in animal ? animal.earTag : '') : ('calfNumber' in animal ? animal.calfNumber : ''),
        identificationNumber: animal.identificationNumber,
        name: animal.name, birthday: animal.birthday, sex: animal.sex,
      },
    });
  } catch {
    res.status(503).json({ message: 'QRコードの安全性を確認できませんでした。' });
  }
});

/** Representative-only QR label issuance; never store or log the raw token. */
qrPenRouter.post('/labels/rotate', async (req, res) => {
  if (res.locals.authUser?.role !== 'owner') {
    res.status(403).json({ message: 'QRの発行は農場の代表者のみ行えます。' }); return;
  }
  const kind = req.body?.kind;
  const recordId = req.body?.recordId;
  if ((kind !== 'pen' && kind !== 'cattle' && kind !== 'calf') || typeof recordId !== 'string' ||
      !(kind === 'pen' ? /^[0-9a-f-]{36}$/i.test(recordId) : /^[0-9]{1,15}$/.test(recordId))) {
    res.status(400).json({ message: 'QRの発行対象が不正です。' }); return;
  }
  try {
    const exists = kind === 'pen'
      ? (await readQrPenRoster()).pens.some(p => p.id === recordId)
      : kind === 'cattle' ? Boolean(await findCattle(Number(recordId)))
        : Boolean(await findCalf(Number(recordId)));
    if (!exists) { res.status(404).json({ message: '発行対象が見つかりません。' }); return; }
    const token = await rotateCurrentFarmQrToken({ kind, recordId });
    res.set('Cache-Control', 'no-store');
    res.status(201).json({ token, kind });
  } catch {
    res.status(503).json({ message: 'QRを発行できませんでした。' });
  }
});

qrPenRouter.post('/labels/revoke', async (req, res) => {
  if (res.locals.authUser?.role !== 'owner') {
    res.status(403).json({ message: 'QRの失効は農場の代表者のみ行えます。' }); return;
  }
  const kind = req.body?.kind;
  const recordId = req.body?.recordId;
  if ((kind !== 'pen' && kind !== 'cattle' && kind !== 'calf') || typeof recordId !== 'string' ||
      !(kind === 'pen' ? /^[0-9a-f-]{36}$/i.test(recordId) : /^[0-9]{1,15}$/.test(recordId))) {
    res.status(400).json({ message: 'QRの対象が不正です。' }); return;
  }
  try {
    const revoked = await revokeCurrentFarmQrTokens({ kind, recordId });
    res.json({ revoked });
  } catch {
    res.status(503).json({ message: 'QRを失効できませんでした。' });
  }
});

qrPenRouter.get('/pens', async (_req, res) => {
  try { res.json(await readQrPenRoster()); }
  catch { res.status(503).json({ message: '牛房情報を読み込めませんでした。' }); }
});

/**
 * Return pen members with server-confirmed display identities. A client must
 * never infer identity from a potentially colliding local database ID alone.
 */
qrPenRouter.get('/pens/management', async (_req, res) => {
  try {
    const roster = await readQrPenRoster();
    res.json(managementView(roster, await readLedgerAnimals()));
  } catch { res.status(503).json({ message: '牛房と個体の一覧を確認できませんでした。' }); }
});

qrPenRouter.get('/pens/:penId/animals', async (req, res) => {
  try {
    const roster = await readQrPenRoster();
    const pen = roster.pens.find(row => row.id === req.params.penId);
    if (!pen) { res.status(404).json({ message: '牛房が見つかりません。' }); return; }
    const view = managementView(roster, await readLedgerAnimals());
    const members = view.animals.filter(row => row.fromPenId === pen.id && row.active);
    const animals = members.map(({ id, kind, earTag, identificationNumber, name, birthday, sex }) =>
      ({ id, kind, earTag, identificationNumber, name, birthday, sex }));
    // Legacy, missing, changed and terminal placements are not opened as live animals.
    const unavailableCount = roster.placements.filter(row => row.penId === pen.id).length - animals.length;
    res.json({ pen: { id: pen.id, name: pen.name }, animals, revision: roster.revision, unavailableCount });
  } catch {
    res.status(503).json({ message: '牛房の個体一覧を確認できませんでした。' });
  }
});

qrPenRouter.post('/pens', async (req, res) => {
  if (res.locals.authUser?.role !== 'owner') {
    res.status(403).json({ message: '牛房の設定は農場の代表アカウントで行ってください。' }); return;
  }
  const name = req.body?.name;
  const expectedRevision = req.body?.expectedRevision;
  if (typeof name !== 'string' || !Number.isSafeInteger(expectedRevision)) {
    res.status(400).json({ message: '牛房名と最新の更新番号を確認してください。' }); return;
  }
  try { res.status(201).json(await createQrPen(name, expectedRevision)); }
  catch (error) {
    const code = error instanceof Error ? error.message : '';
    res.status(code === 'PEN_ROSTER_CONFLICT' || code === 'PEN_NAME_DUPLICATE' ? 409 : 400)
      .json({ message: '牛房を登録できませんでした。最新の一覧をご確認ください。' });
  }
});

qrPenRouter.post('/pens/move-animal', async (req, res) => {
  const actor = res.locals.authUser!;
  if (actor.role !== 'owner') {
    res.status(403).json({ message: '牛房間の移動は農場の代表アカウントで行ってください。' }); return;
  }
  const body = req.body;
  const animal = body?.animal as PenAnimalRef | undefined;
  const expectedRevision = body?.expectedRevision;
  const expectedIdentity: unknown = body?.expectedIdentity;
  if (!animal || (animal.kind !== 'cattle' && animal.kind !== 'calf') ||
      typeof animal.recordId !== 'string' || !/^[0-9]{1,15}$/.test(animal.recordId) ||
      !Number.isSafeInteger(expectedRevision) || !validPenAnimalIdentity(expectedIdentity) ||
      !(body?.expectedFromPenId === null || typeof body?.expectedFromPenId === 'string') ||
      !(body?.toPenId === null || typeof body?.toPenId === 'string')) {
    res.status(400).json({ message: '移動対象と更新条件を確認してください。' }); return;
  }
  try {
    // Never attach an unverified ID: the requested animal must exist on the
    // authenticated farm's server-side ledger, not in client-supplied metadata.
    const recordId = Number(animal.recordId);
    if (!Number.isSafeInteger(recordId) || recordId <= 0 || String(recordId) !== animal.recordId) {
      res.status(400).json({ message: '移動対象が不正です。' }); return;
    }
    const rows = await readLedgerAnimals();
    const existing = rows.find(row => row.kind === animal.kind && row.id === recordId);
    if (!existing) { res.status(404).json({ message: '台帳に該当する牛が見つかりません。先に同期状態をご確認ください。' }); return; }
    const roster = await readQrPenRoster();
    const placement = roster.placements.find(row => row.kind === animal.kind && row.recordId === animal.recordId);
    if (!isUnambiguous(existing, rows) || !samePenAnimalIdentity(expectedIdentity, existing.identity) ||
        (placement && !placementIdentityMatches(placement.identity, existing.identity)) ||
        (!existing.active && body.toPenId !== null)) {
      res.status(409).json({ message: '個体情報または管理状態が変わっています。移動せず、最新の台帳・牛房を確認してください。' }); return;
    }
    // Persist the verified physical identity with the placement, not just a reusable numeric ID.
    const next = await moveQrPenAnimal({
      animal: { kind: animal.kind, recordId: animal.recordId }, expectedRevision, expectedFromPenId: body.expectedFromPenId,
      toPenId: body.toPenId, actorUserId: actor.id, identity: existing.identity,
    });
    res.json(next);
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    res.status(code === 'PEN_ROSTER_CONFLICT' || code === 'PEN_ANIMAL_CHANGED' ? 409 : 400)
      .json({ message: '牛房の移動を保存できませんでした。最新の一覧をご確認ください。' });
  }
});
