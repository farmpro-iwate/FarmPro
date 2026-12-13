import { Router } from 'express';
import { findCattle } from '../dataStore';
import { findCalf } from '../calfStore';
import { hasActiveQrAddon } from '../qrAddonEntitlement';
import { resolveCurrentFarmQrToken, rotateCurrentFarmQrToken, revokeCurrentFarmQrTokens } from '../qrTokenStore';
import { createQrPen, moveQrPenAnimal, readQrPenRoster } from '../qrPenStore';
import type { PenAnimalRef } from '../qrPenRoster';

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
qrPenRouter.get('/pens/:penId/animals', async (req, res) => {
  try {
    const roster = await readQrPenRoster();
    const pen = roster.pens.find(row => row.id === req.params.penId);
    if (!pen) { res.status(404).json({ message: '牛房が見つかりません。' }); return; }
    const memberships = roster.placements.filter(row => row.penId === pen.id);
    const animals = [];
    for (const membership of memberships) {
      const id = Number(membership.recordId);
      const row = membership.kind === 'cattle' ? await findCattle(id) : await findCalf(id);
      if (!row) continue; // Stale pen membership never creates an animal record.
      animals.push({
        kind: membership.kind, id: row.id,
        earTag: membership.kind === 'cattle'
          ? ('earTag' in row ? row.earTag : '')
          : ('calfNumber' in row ? row.calfNumber : ''),
        name: row.name, birthday: row.birthday, sex: row.sex,
        identificationNumber: row.identificationNumber,
      });
    }
    res.json({ pen: { id: pen.id, name: pen.name }, animals, revision: roster.revision });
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
  if (!animal || (animal.kind !== 'cattle' && animal.kind !== 'calf') ||
      typeof animal.recordId !== 'string' || !/^[0-9]{1,15}$/.test(animal.recordId) ||
      !Number.isSafeInteger(expectedRevision) ||
      !(body?.expectedFromPenId === null || typeof body?.expectedFromPenId === 'string') ||
      !(body?.toPenId === null || typeof body?.toPenId === 'string')) {
    res.status(400).json({ message: '移動対象と更新条件を確認してください。' }); return;
  }
  try {
    // Never attach an unverified ID: the requested animal must exist on the
    // authenticated farm's server-side ledger, not in client-supplied metadata.
    const recordId = Number(animal.recordId);
    const existing = animal.kind === 'cattle' ? await findCattle(recordId) : await findCalf(recordId);
    if (!existing) { res.status(404).json({ message: '台帳に該当する牛が見つかりません。先に同期状態をご確認ください。' }); return; }
    const next = await moveQrPenAnimal({
      animal, expectedRevision, expectedFromPenId: body.expectedFromPenId,
      toPenId: body.toPenId, actorUserId: actor.id,
    });
    res.json(next);
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    res.status(code === 'PEN_ROSTER_CONFLICT' || code === 'PEN_ANIMAL_CHANGED' ? 409 : 400)
      .json({ message: '牛房の移動を保存できませんでした。最新の一覧をご確認ください。' });
  }
});
