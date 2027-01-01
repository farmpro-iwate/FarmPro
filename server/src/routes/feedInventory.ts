import { recordRevisionErrorStatus } from '../recordRevisionGuard';
import { rejectUnscopedLegacyRecord } from './rejectUnscopedLegacyRecord';
import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import {
  listSyncedFeedInventory,
  commitInventoryStocktake,
  StocktakeLedgerError,
  commitFeedValuationRecovery,
  syncFeedInventory,
} from '../feedInventorySyncStore';

export const feedInventoryRouter = Router();

type FeedInventoryRecord = {
  id: string;
  transactionDate: string;
  feedName: string;
  transactionType: string;
  quantity: string;
  unit: string;
  bagWeightKg: string;
  totalWeightKg: string;
  unitPrice: string;
  totalPrice: string;
  supplier: string;
  memo: string;
  createdAt: string;
  updatedAt: string;
};

type FeedInventoryInput = Omit<FeedInventoryRecord, 'id' | 'createdAt' | 'updatedAt'>;

const dataPath = path.join(process.cwd(), 'src', 'data', 'feedInventory.json');

function ensureDataFile() {
  const dir = path.dirname(dataPath);

  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  if (!fs.existsSync(dataPath)) {
    fs.writeFileSync(dataPath, '[]', 'utf-8');
  }
}

function readRecords(): FeedInventoryRecord[] {
  ensureDataFile();

  try {
    const text = fs.readFileSync(dataPath, 'utf-8');
    if (!text.trim()) return [];
    return JSON.parse(text) as FeedInventoryRecord[];
  } catch {
    return [];
  }
}

function writeRecords(records: FeedInventoryRecord[]) {
  ensureDataFile();
  fs.writeFileSync(dataPath, JSON.stringify(records, null, 2), 'utf-8');
}

function makeId() {
  return `feed_inventory_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeInput(body: Partial<FeedInventoryInput>): FeedInventoryInput {
  return {
    transactionDate: body.transactionDate || '',
    feedName: body.feedName || '',
    transactionType: body.transactionType || '入庫',
    quantity: body.quantity || '',
    unit: body.unit || 'kg',
    bagWeightKg: body.bagWeightKg || '',
    totalWeightKg: body.totalWeightKg || '',
    unitPrice: body.unitPrice || '',
    totalPrice: body.totalPrice || '',
    supplier: body.supplier || '',
    memo: body.memo || ''
  };
}

feedInventoryRouter.get('/record-sync', async (_req, res) => {
  try { res.json(await listSyncedFeedInventory()); }
  catch { res.status(503).json({ message: '飼料在庫記録の同期内容を確認できません。' }); }
});

feedInventoryRouter.put('/record-sync/:id', async (req, res) => {
  const id = req.params.id;
  if (!id) {
    res.status(400).json({ message: '同期データが不正です' });
    return;
  }

  try {
    res.json(await syncFeedInventory(id, { ...req.body, id }, { ifMatch: req.get('If-Match'), ifNoneMatch: req.get('If-None-Match') }));
  } catch (error) {
    if (recordRevisionErrorStatus(error) === 409) { res.status(409).json({ message: '記録が別の端末で変更または削除されています。最新の内容を確認してください。' }); return; }
    res.status(400).json({ message: '飼料在庫記録の同期に失敗しました' });
  }
});

feedInventoryRouter.delete('/record-sync/:id', async (req, res) => {
  const id = req.params.id;
  if (!id) {
    res.status(400).json({ message: '同期データが不正です' });
    return;
  }

  try {
    res.json(await syncFeedInventory(id, {
      id,
      deletedAt: new Date().toISOString(),
    }, { ifMatch: req.get('If-Match'), ifNoneMatch: req.get('If-None-Match') }));
  } catch (error) {
    if (recordRevisionErrorStatus(error) === 409) { res.status(409).json({ message: '記録が別の端末で変更または削除されています。最新の内容を確認してください。' }); return; }
    res.status(400).json({ message: '飼料在庫記録の削除同期に失敗しました' });
  }
});

feedInventoryRouter.post('/stocktake-commit', async (req, res) => {
  try { res.json(await commitInventoryStocktake(req.body)); }
  catch (error) {
    if (error instanceof StocktakeLedgerError) {
      const messages = {
        STOCKTAKE_LEDGER_CHANGED: '棚卸の帳簿が変更されています。最新の記録を読み込み、もう一度確認してください。',
        STOCKTAKE_QUANTITY_MISMATCH: '帳簿在庫と確定数量が一致しません。最新の記録を読み込み、もう一度確認してください。',
        STOCKTAKE_UNDATED_RECORD: '日付を確認できない在庫記録があります。在庫履歴の日付を確認してください。',
      };
      res.status(409).json({code: error.reason, message: messages[error.reason]});
      return;
    }
    res.status(recordRevisionErrorStatus(error)).json({message:'棚卸を確定できません。同期と帳簿在庫を確認してください。'});
  }
});

feedInventoryRouter.post('/valuation-recovery', async (req,res)=>{
  try { res.json(await commitFeedValuationRecovery(req.body)); }
  catch(error) { res.status(recordRevisionErrorStatus(error)).json({message:'原価を再確定できません。入出庫・同期・個体別配賦の根拠を確認してください。'}); }
});

feedInventoryRouter.get('/', rejectUnscopedLegacyRecord, (_req, res) => {
  const records = readRecords();
  res.json(records);
});

feedInventoryRouter.get('/:id', rejectUnscopedLegacyRecord, (req, res) => {
  const records = readRecords();
  const record = records.find((item) => item.id === req.params.id);

  if (!record) {
    res.status(404).json({ message: '飼料在庫記録が見つかりません。' });
    return;
  }

  res.json(record);
});

feedInventoryRouter.post('/', rejectUnscopedLegacyRecord, (req, res) => {
  const records = readRecords();
  const now = new Date().toISOString();

  const record: FeedInventoryRecord = {
    id: makeId(),
    ...normalizeInput(req.body),
    createdAt: now,
    updatedAt: now
  };

  records.unshift(record);
  writeRecords(records);

  res.status(201).json(record);
});

feedInventoryRouter.put('/:id', rejectUnscopedLegacyRecord, (req, res) => {
  const records = readRecords();
  const index = records.findIndex((item) => item.id === req.params.id);

  if (index === -1) {
    res.status(404).json({ message: '飼料在庫記録が見つかりません。' });
    return;
  }

  const updated: FeedInventoryRecord = {
    ...records[index],
    ...normalizeInput(req.body),
    id: records[index].id,
    createdAt: records[index].createdAt,
    updatedAt: new Date().toISOString()
  };

  records[index] = updated;
  writeRecords(records);

  res.json(updated);
});

feedInventoryRouter.delete('/:id', rejectUnscopedLegacyRecord, (req, res) => {
  const records = readRecords();
  const next = records.filter((item) => item.id !== req.params.id);

  if (next.length === records.length) {
    res.status(404).json({ message: '飼料在庫記録が見つかりません。' });
    return;
  }

  writeRecords(next);
  res.status(204).send();
});

export default feedInventoryRouter;
