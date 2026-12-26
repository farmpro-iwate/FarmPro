import { recordRevisionErrorStatus } from '../recordRevisionGuard';
import { Router } from 'express';
import { createSchedule, deleteSchedule, findSchedule, listSchedules, updateSchedule } from '../scheduleStore';
import { listSyncedSchedules, syncSchedule, syncHistoricalEvidence } from '../scheduleSyncStore';

export const schedulesRouter = Router();

schedulesRouter.get('/record-sync', async (_req, res) => {
  res.json(await listSyncedSchedules());
});

schedulesRouter.put('/record-sync/:id', async (req, res) => {
  const id = req.params.id;
  if (!id) {
    res.status(400).json({ message: '同期データが不正です' });
    return;
  }

  try {
    res.json(await syncSchedule(id, { ...req.body, id }, { ifMatch: req.get('If-Match'), ifNoneMatch: req.get('If-None-Match') }));
  } catch (error) {
    if (recordRevisionErrorStatus(error) === 409) { res.status(409).json({ message: '記録が別の端末で変更または削除されています。最新の内容を確認してください。' }); return; }
    res.status(400).json({ message: '予定記録の同期に失敗しました' });
  }
});

schedulesRouter.patch('/record-sync/:id/evidence', async (req, res) => {
  const { revision, reference } = req.body || {};
  if (typeof revision !== 'string' || (reference !== null && (!reference || typeof reference !== 'object' ||
    !['action','recordKey','date','dueDate','note'].every(key=>typeof reference[key]==='string')))) {
    res.status(400).json({message:'実施記録の紐付け情報が不正です。'});
    return;
  }
  try { res.json(await syncHistoricalEvidence(req.params.id,revision,reference)); }
  catch { res.status(409).json({message:'予定が変更されたか、他の予定で実施記録が使われています。開き直してください。'}); }
});

schedulesRouter.delete('/record-sync/:id', async (req, res) => {
  const id = req.params.id;
  if (!id) {
    res.status(400).json({ message: '同期データが不正です' });
    return;
  }

  const deletedAt = new Date().toISOString();

  try {
    res.json(await syncSchedule(id, { id, deletedAt }, { ifMatch: req.get('If-Match'), ifNoneMatch: req.get('If-None-Match') }));
  } catch (error) {
    if (recordRevisionErrorStatus(error) === 409) { res.status(409).json({ message: '記録が別の端末で変更または削除されています。最新の内容を確認してください。' }); return; }
    res.status(400).json({ message: '予定記録の削除同期に失敗しました' });
  }
});

schedulesRouter.get('/', async (_req, res) => {
  res.json(await listSchedules());
});

schedulesRouter.get('/:id', async (req, res) => {
  const schedule = await findSchedule(Number(req.params.id));
  if (!schedule) {
    res.status(404).json({ message: '予定が見つかりません' });
    return;
  }
  res.json(schedule);
});

schedulesRouter.post('/', async (req, res) => {
  const { scheduleType, title, dueDate } = req.body;
  if (!scheduleType || !title || !dueDate) {
    res.status(400).json({ message: '予定区分、タイトル、予定日は必須です' });
    return;
  }
  res.status(201).json(await createSchedule(req.body));
});

schedulesRouter.put('/:id', async (req, res) => {
  const { scheduleType, title, dueDate } = req.body;
  if (!scheduleType || !title || !dueDate) {
    res.status(400).json({ message: '予定区分、タイトル、予定日は必須です' });
    return;
  }
  const schedule = await updateSchedule(Number(req.params.id), req.body);
  if (!schedule) {
    res.status(404).json({ message: '予定が見つかりません' });
    return;
  }
  res.json(schedule);
});

schedulesRouter.delete('/:id', async (req, res) => {
  const deleted = await deleteSchedule(Number(req.params.id));
  if (!deleted) {
    res.status(404).json({ message: '予定が見つかりません' });
    return;
  }
  res.status(204).send();
});
