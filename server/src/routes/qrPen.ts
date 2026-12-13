import { Router } from 'express';
import { findCattle } from '../dataStore';
import { issueQrPenLocator, revokeQrPenLocator, resolveQrPenLocator } from '../qrLocatorStore';
import { findCalf } from '../calfStore';
import { hasActiveQrAddon } from '../qrAddonEntitlement';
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

// Pen QR issue, replacement and revocation are owner-only. Printed URLs are
// locators, not credentials; the common router gate verifies paid entitlement.
qrPenRouter.post('/pens/:penId/qr', async (req, res) => {
  if (res.locals.authUser?.role !== 'owner') {
    res.status(403).json({ message: 'QRコードの発行は農場の代表アカウントで行ってください。' }); return;
  }
  if (!req.body || Array.isArray(req.body) || typeof req.body !== 'object' ||
      Object.keys(req.body).length !== 0) {
    res.status(400).json({ message: 'QRコード発行条件が不正です。' }); return;
  }
  try {
    const roster = await readQrPenRoster();
    if (!roster.pens.some(pen => pen.id === req.params.penId)) {
      res.status(404).json({ message: '牛房が見つかりません。' }); return;
    }
    const { token, issuedAt } = await issueQrPenLocator(req.params.penId);
    res.status(201).json({ token, issuedAt, replacementInvalidatesPrevious: true });
  } catch {
    res.status(503).json({ message: 'QRコードを発行できませんでした。' });
  }
});

qrPenRouter.delete('/pens/:penId/qr', async (req, res) => {
  if (res.locals.authUser?.role !== 'owner') {
    res.status(403).json({ message: 'QRコードの失効は農場の代表アカウントで行ってください。' }); return;
  }
  try {
    const roster = await readQrPenRoster();
    if (!roster.pens.some(pen => pen.id === req.params.penId)) {
      res.status(404).json({ message: '牛房が見つかりません。' }); return;
    }
    res.json(await revokeQrPenLocator(req.params.penId));
  } catch {
    res.status(503).json({ message: 'QRコードを失効できませんでした。' });
  }
});

qrPenRouter.post('/resolve', async (req, res) => {
  const token = req.body?.token;
  if (typeof token !== 'string' || !/^fpqr1_[A-Za-z0-9_-]{43}$/.test(token)) {
    res.status(400).json({ message: 'QRコードの形式を確認してください。' }); return;
  }
  try {
    const result = await resolveQrPenLocator(token);
    if (!result) { res.status(404).json({ message: 'QRコードが見つからないか、使用できません。' }); return; }
    const roster = await readQrPenRoster();
    if (!roster.pens.some(pen => pen.id === result.penId)) {
      res.status(404).json({ message: '対象の牛房が見つかりません。' }); return;
    }
    res.json(result);
  } catch {
    res.status(503).json({ message: 'QRコードの確認ができませんでした。' });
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
