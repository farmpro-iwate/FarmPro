import { getFeedingPairSnapshot, syncFeedingPair } from '../feedingPairSync';
import { recordRevisionErrorStatus } from '../recordRevisionGuard';
import { rejectUnscopedLegacyRecord } from './rejectUnscopedLegacyRecord';
import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { listSyncedFeedings, syncFeeding } from '../feedingSyncStore';

export const feedingsRouter = Router();

type FeedingRecord = {
  id: string;
  feedingDate: string;
  target: string;
  feedName: string;
  amount: string;
  unit: string;
  unitPrice: string;
  totalPrice: string;
  purpose: string;
  memo: string;
  createdAt: string;
  updatedAt: string;
};

type FeedingInput = Omit<FeedingRecord, 'id' | 'createdAt' | 'updatedAt'>;

const dataPath = path.join(process.cwd(), 'src', 'data', 'feedings.json');

function ensureDataFile() {
  const dir = path.dirname(dataPath);

  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  if (!fs.existsSync(dataPath)) {
    fs.writeFileSync(dataPath, '[]', 'utf-8');
  }
}

function readFeedings(): FeedingRecord[] {
  ensureDataFile();

  try {
    const text = fs.readFileSync(dataPath, 'utf-8');
    if (!text.trim()) return [];
    return JSON.parse(text) as FeedingRecord[];
  } catch {
    return [];
  }
}

function writeFeedings(records: FeedingRecord[]) {
  ensureDataFile();
  fs.writeFileSync(dataPath, JSON.stringify(records, null, 2), 'utf-8');
}

function makeId() {
  return `feeding_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeInput(body: Partial<FeedingInput>): FeedingInput {
  return {
    feedingDate: body.feedingDate || '',
    target: body.target || '',
    feedName: body.feedName || '',
    amount: body.amount || '',
    unit: body.unit || 'kg',
    unitPrice: body.unitPrice || '',
    totalPrice: body.totalPrice || '',
    purpose: body.purpose || '',
    memo: body.memo || ''
  };
}

feedingsRouter.get('/linked-sync', async (_req, res) => {
  try { res.json(await getFeedingPairSnapshot()); }
  catch { res.status(503).json({ message: '給与・在庫の同期内容を確認できません。' }); }
});
feedingsRouter.post('/linked-sync', async (req, res) => {
  try { res.json(await syncFeedingPair(req.body)); }
  catch (error) {
    if (error instanceof Error && error.message === 'LINKED_FEEDING_CREATION_DISABLED') {
      res.status(403).json({ message: '新規の給与連動は停止中です。保存済み記録は維持されます。' }); return;
    }
    const status = error instanceof Error && error.message === 'INVALID_FEEDING_PAIR' ? 400 :
      recordRevisionErrorStatus(error) === 409 ? 409 : 503;
    res.status(status).json({ message: status === 409 ? '給与・在庫が別の端末で変更されています。最新の記録を確認してください。' :
      '給与・在庫の同期結果を確認できません。' });
  }
});

feedingsRouter.get('/record-sync', async (_req, res) => {
  try { res.json(await listSyncedFeedings()); }
  catch { res.status(503).json({ message: '飼料給与記録の同期内容を確認できません。' }); }
});

feedingsRouter.put('/record-sync/:id', async (req, res) => {
  const id = req.params.id;
  if (!id) {
    res.status(400).json({ message: '同期データが不正です' });
    return;
  }

  try {
    res.json(await syncFeeding(id, { ...req.body, id }, { ifMatch: req.get('If-Match'), ifNoneMatch: req.get('If-None-Match') }));
  } catch (error) {
    if (recordRevisionErrorStatus(error) === 409) { res.status(409).json({ message: '記録が別の端末で変更または削除されています。最新の内容を確認してください。' }); return; }
    res.status(400).json({ message: '飼料給与記録の同期に失敗しました' });
  }
});

feedingsRouter.delete('/record-sync/:id', async (req, res) => {
  const id = req.params.id;
  if (!id) {
    res.status(400).json({ message: '同期データが不正です' });
    return;
  }

  try {
    const deletedAt = new Date().toISOString();
    res.json(await syncFeeding(id, { id, deletedAt }, { ifMatch: req.get('If-Match'), ifNoneMatch: req.get('If-None-Match') }));
  } catch (error) {
    if (recordRevisionErrorStatus(error) === 409) { res.status(409).json({ message: '記録が別の端末で変更または削除されています。最新の内容を確認してください。' }); return; }
    res.status(400).json({ message: '飼料給与記録の削除同期に失敗しました' });
  }
});

feedingsRouter.get('/', rejectUnscopedLegacyRecord, (_req, res) => {
  const records = readFeedings();
  res.json(records);
});

feedingsRouter.get('/:id', rejectUnscopedLegacyRecord, (req, res) => {
  const records = readFeedings();
  const record = records.find((item) => item.id === req.params.id);

  if (!record) {
    res.status(404).json({ message: '飼料給与記録が見つかりません。' });
    return;
  }

  res.json(record);
});

feedingsRouter.post('/', rejectUnscopedLegacyRecord, (req, res) => {
  const records = readFeedings();
  const now = new Date().toISOString();

  const record: FeedingRecord = {
    id: makeId(),
    ...normalizeInput(req.body),
    createdAt: now,
    updatedAt: now
  };

  records.unshift(record);
  writeFeedings(records);

  res.status(201).json(record);
});

feedingsRouter.put('/:id', rejectUnscopedLegacyRecord, (req, res) => {
  const records = readFeedings();
  const index = records.findIndex((item) => item.id === req.params.id);

  if (index === -1) {
    res.status(404).json({ message: '飼料給与記録が見つかりません。' });
    return;
  }

  const updated: FeedingRecord = {
    ...records[index],
    ...normalizeInput(req.body),
    id: records[index].id,
    createdAt: records[index].createdAt,
    updatedAt: new Date().toISOString()
  };

  records[index] = updated;
  writeFeedings(records);

  res.json(updated);
});

feedingsRouter.delete('/:id', rejectUnscopedLegacyRecord, (req, res) => {
  const records = readFeedings();
  const next = records.filter((item) => item.id !== req.params.id);

  if (next.length === records.length) {
    res.status(404).json({ message: '飼料給与記録が見つかりません。' });
    return;
  }

  writeFeedings(next);
  res.status(204).send();
});

export default feedingsRouter;
