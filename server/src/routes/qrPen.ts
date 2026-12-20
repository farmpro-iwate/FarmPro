import { Router } from 'express';
import { allowsQrManagement } from '../qrManagementAccess';
import { readLedgerAnimals, isUnambiguous, isQrAnimalId, type LedgerAnimal } from '../qrCloudAnimals';
import { resolveCurrentFarmQrToken, rotateCurrentFarmQrToken, revokeCurrentFarmQrTokens, currentFarmQrLabelIssued, currentFarmIssuedQrSubjects, issueCurrentFarmQrLabels, currentFarmQrPrintState, printCurrentFarmQrLabels, type PrintLabelSubject, type LabelSubject } from '../qrTokenStore';
import { createQrPen, moveQrPenAnimal, readQrPenRoster } from '../qrPenStore';
import { validPenAnimalIdentity, samePenAnimalIdentity, placementIdentityMatches,
  type PenAnimalRef, type PenAnimalIdentity, type PenRoster } from '../qrPenRoster';

const animalKey = (kind: LedgerAnimal['kind'], id: string) => kind + ':' + id;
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
    .map(row => ({ id: row.id, kind: row.kind, syncId: row.syncId, animalUid: row.animalUid, ...row.identity, active: row.active,
      fromPenId: placements.get(animalKey(row.kind, row.id))?.penId ?? null })),
    excludedCount: rows.filter(row => row.active && !verifiedKeys.has(animalKey(row.kind, row.id))).length };
}


export const qrPenRouter = Router();
qrPenRouter.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

qrPenRouter.get('/access', async (_req, res) => {
  res.json({ available: await allowsQrManagement(res.locals.authUser) });
});
qrPenRouter.use(async (_req, res, next) => {
  const actor = res.locals.authUser;
  if (!actor) { res.status(401).json({ message: 'ログインを確認してください。' }); return; }
  if (!(await allowsQrManagement(actor))) {
    res.status(403).json({ message: 'QR管理の利用対象外です。' });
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
    const rows = await readLedgerAnimals();
    const animal = rows.find(row => row.kind === subject.kind && row.id === subject.recordId);
    if (!animal || !animal.active || !isUnambiguous(animal, rows)) {
      res.status(404).json({ message: '対象の個体を安全に確認できません。' }); return;
    }
    res.json({ kind: subject.kind, animal: { id: animal.id, syncId: animal.syncId, animalUid: animal.animalUid, ...animal.identity } });
  } catch {
    res.status(503).json({ message: 'QRコードの安全性を確認できませんでした。' });
  }
});

/** Read-only status and representative-only issuance; never return the persisted digest. */
qrPenRouter.post(['/labels/status', '/labels/issue', '/labels/rotate'], async (req, res) => {
  if (res.locals.authUser?.role !== 'owner') {
    res.status(403).json({ message: 'QRの発行は農場の代表者のみ行えます。' }); return;
  }
  const kind = req.body?.kind;
  const recordId = req.body?.recordId;
  if ((kind !== 'pen' && kind !== 'cattle' && kind !== 'calf') || typeof recordId !== 'string' ||
      !(kind === 'pen' ? /^[0-9a-f-]{36}$/i.test(recordId) : isQrAnimalId(recordId))) {
    res.status(400).json({ message: 'QRの発行対象が不正です。' }); return;
  }
  try {
    const rows = kind === 'pen' ? [] : await readLedgerAnimals();
    const exists = kind === 'pen'
      ? (await readQrPenRoster()).pens.some(p => p.id === recordId)
      : rows.some(row => row.kind === kind && row.id === recordId && row.active && isUnambiguous(row, rows));
    if (!exists) { res.status(404).json({ message: '発行対象が見つかりません。' }); return; }
    if (req.path === '/labels/status') {
      res.json({ issued: await currentFarmQrLabelIssued({ kind, recordId }) });
      return;
    }
    const token = await rotateCurrentFarmQrToken({ kind, recordId }, req.path === '/labels/issue');
    res.set('Cache-Control', 'no-store');
    res.status(201).json({ token, kind });
  } catch (error) {
    if (error instanceof Error && error.message === 'QR_ALREADY_ISSUED') {
      res.status(409).json({ message: 'すでにQRが発行されています。以前のラベルは引き続き使えます。' });
      return;
    }
    res.status(503).json({ message: 'QRの状態を確認できませんでした。' });
  }
});

/** Read-only list of already issued targets; no token or digest is disclosed. */
qrPenRouter.get('/labels/issued', async (_req, res) => {
  if (res.locals.authUser?.role !== 'owner') { res.status(403).json({message:'農場代表者のみ利用できます。'}); return; }
  try { res.json({subjects:(await currentFarmIssuedQrSubjects()).filter(isLabelSubject)}); }
  catch { res.status(503).json({message:'QRの発行状態を確認できませんでした。'}); }
});

function isLabelSubject(value: unknown): value is LabelSubject {
  if (!value || typeof value !== 'object') return false;
  const s = value as Partial<LabelSubject>;
  return (s.kind === 'pen' || s.kind === 'cattle' || s.kind === 'calf') && typeof s.recordId === 'string' &&
    (s.kind === 'pen' ? /^[0-9a-f-]{36}$/i.test(s.recordId) : isQrAnimalId(s.recordId));
}
const labelSubjectKey = (s: LabelSubject) => s.kind + ':' + s.recordId;

/** All print requests retain the same owner, pilot and farm gates. */
qrPenRouter.get('/labels/print-state', async (_req,res)=>{
  if(res.locals.authUser?.role!=='owner'){res.status(403).json({message:'農場代表者のみ利用できます。'});return;}
  try {
    const state=await currentFarmQrPrintState();
    res.json({subjects:state.subjects.filter(isLabelSubject),revision:state.revision});
  }catch{res.status(503).json({message:'QRの発行状態を確認できませんでした。'});}
});
function isPrintLabelSubject(value:unknown):value is PrintLabelSubject {
  return isLabelSubject(value)&&typeof (value as Partial<PrintLabelSubject>).issued==='boolean';
}
qrPenRouter.post('/labels/batch-print',async(req,res)=>{
  if(res.locals.authUser?.role!=='owner'){res.status(403).json({message:'農場代表者のみ利用できます。'});return;}
  const subjects:unknown=req.body?.subjects;
  const mode:unknown=req.body?.mode;
  const revision:unknown=req.body?.revision;
  if(!Array.isArray(subjects)||!subjects.length||subjects.length>500||!subjects.every(isPrintLabelSubject)||
      new Set(subjects.map(labelSubjectKey)).size!==subjects.length||
      (mode!=='print'&&mode!=='rotate')||
      (mode==='rotate'&&(typeof revision!=='string'||!/^[a-f0-9]{64}$/.test(revision)||subjects.some(s=>!s.issued)))){
    res.status(400).json({message:'QRの対象・操作内容を確認してください。'});return;
  }
  try {
    const roster=await readQrPenRoster();
    const rows=subjects.some(s=>s.kind!=='pen')?await readLedgerAnimals():[];
    const view=managementView(roster,rows);
    const allowed=new Set([...view.pens.map(p=>'pen:'+p.id),...view.animals.filter(a=>a.active).map(a=>a.kind+':'+a.id)]);
    if(subjects.some(s=>!allowed.has(labelSubjectKey(s)))){
      res.status(409).json({message:'対象が変わりました。最新の一覧をご確認ください。'});return;
    }
    const labels=await printCurrentFarmQrLabels(subjects,mode,typeof revision==='string'?revision:undefined);
    res.json({labels});
  }catch(error){
    if(error instanceof Error&&error.message==='QR_PRINT_CONFLICT'){
      res.status(409).json({message:'発行状態が変更されました。今回の操作は行っていません。'});return;
    }
    res.status(503).json({message:'QRの操作結果を確認できませんでした。'});
  }
});

/** Batch first issuance. Validate every target before any write. */
qrPenRouter.post('/labels/batch-issue', async (req, res) => {
  if (res.locals.authUser?.role !== 'owner') { res.status(403).json({message:'農場代表者のみ利用できます。'}); return; }
  const subjects: unknown = req.body?.subjects;
  if (!Array.isArray(subjects) || !subjects.length || subjects.length > 500 ||
      !subjects.every(isLabelSubject) || new Set(subjects.map(labelSubjectKey)).size !== subjects.length) {
    res.status(400).json({message:'発行対象を確認してください（500件まで）。'}); return;
  }
  try {
    const roster = await readQrPenRoster();
    const rows = subjects.some(s => s.kind !== 'pen') ? await readLedgerAnimals() : [];
    const view = managementView(roster, rows);
    const allowed = new Set([...view.pens.map(p => 'pen:' + p.id),
      ...view.animals.filter(a => a.active).map(a => a.kind + ':' + a.id)]);
    if (subjects.some(s => !allowed.has(labelSubjectKey(s)))) {
      res.status(409).json({message:'発行対象が変更されました。最新の一覧をご確認ください。'}); return;
    }
    const labels = await issueCurrentFarmQrLabels(subjects);
    res.status(201).json({labels});
  } catch (error) {
    if (error instanceof Error && error.message === 'QR_ALREADY_ISSUED') {
      res.status(409).json({message:'すでに発行されたQRが含まれています。新規発行は行っていません。'}); return;
    }
    res.status(503).json({message:'一括発行の結果を確認できませんでした。'}); 
  }
});

qrPenRouter.post('/labels/revoke', async (req, res) => {
  if (res.locals.authUser?.role !== 'owner') {
    res.status(403).json({ message: 'QRの失効は農場の代表者のみ行えます。' }); return;
  }
  const kind = req.body?.kind;
  const recordId = req.body?.recordId;
  if ((kind !== 'pen' && kind !== 'cattle' && kind !== 'calf') || typeof recordId !== 'string' ||
      !(kind === 'pen' ? /^[0-9a-f-]{36}$/i.test(recordId) : isQrAnimalId(recordId))) {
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
    const animals = members.map(({ id, kind, syncId, animalUid, earTag, identificationNumber, name, birthday, sex }) =>
      ({ id, kind, syncId, animalUid, earTag, identificationNumber, name, birthday, sex }));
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
      typeof animal.recordId !== 'string' || !isQrAnimalId(animal.recordId) ||
      !Number.isSafeInteger(expectedRevision) || !validPenAnimalIdentity(expectedIdentity) ||
      !(body?.expectedFromPenId === null || typeof body?.expectedFromPenId === 'string') ||
      !(body?.toPenId === null || typeof body?.toPenId === 'string')) {
    res.status(400).json({ message: '移動対象と更新条件を確認してください。' }); return;
  }
  try {
    // Never attach an unverified ID: the requested animal must exist on the
    // authenticated farm's server-side ledger, not in client-supplied metadata.
    const recordId = animal.recordId;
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
