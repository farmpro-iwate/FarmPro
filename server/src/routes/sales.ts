import { rejectUnscopedLegacyRecord } from './rejectUnscopedLegacyRecord';
import express from 'express';
import fs from 'fs/promises';
import path from 'path';
import { randomUUID } from 'crypto';
import { listSyncedSales, syncSale } from '../salesSyncStore';

const router = express.Router();

type SaleStatus = '出荷予定' | '出荷済み' | '販売済み' | '取消';
type TargetType = '子牛' | '成牛' | 'その他';

type SaleRecord = {
  id: string;
  targetType: TargetType;
  targetNumber: string;
  targetName: string;
  sex: string;
  birthday: string;
  motherName: string;
  shippingPlanDate: string;
  shippingDate: string;
  saleDate: string;
  buyer: string;
  marketName: string;
  saleWeight: string;
  salePrice: string;
  status: SaleStatus;
  reason: string;
  memo: string;
  createdAt: string;
  updatedAt: string;
};

const dataPath = path.join(process.cwd(), 'src', 'data', 'sales.json');

async function ensureDataFile() {
  try {
    await fs.access(dataPath);
  } catch {
    await fs.mkdir(path.dirname(dataPath), { recursive: true });
    await fs.writeFile(dataPath, '[]', 'utf-8');
  }
}

async function readSales(): Promise<SaleRecord[]> {
  await ensureDataFile();
  const text = await fs.readFile(dataPath, 'utf-8');
  try {
    return JSON.parse(text) as SaleRecord[];
  } catch {
    return [];
  }
}

async function writeSales(records: SaleRecord[]) {
  await ensureDataFile();
  await fs.writeFile(dataPath, JSON.stringify(records, null, 2), 'utf-8');
}

function cleanString(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function normalizeStatus(value: unknown): SaleStatus {
  const text = cleanString(value);
  if (text === '出荷済み' || text === '販売済み' || text === '取消') return text;
  return '出荷予定';
}

function normalizeTargetType(value: unknown): TargetType {
  const text = cleanString(value);
  if (text === '成牛' || text === 'その他') return text;
  return '子牛';
}

function toRecord(body: Partial<SaleRecord>, existing?: SaleRecord): SaleRecord {
  const now = new Date().toISOString();

  return {
    id: existing?.id || randomUUID(),
    targetType: normalizeTargetType(body.targetType),
    targetNumber: cleanString(body.targetNumber),
    targetName: cleanString(body.targetName),
    sex: cleanString(body.sex),
    birthday: cleanString(body.birthday),
    motherName: cleanString(body.motherName),
    shippingPlanDate: cleanString(body.shippingPlanDate),
    shippingDate: cleanString(body.shippingDate),
    saleDate: cleanString(body.saleDate),
    buyer: cleanString(body.buyer),
    marketName: cleanString(body.marketName),
    saleWeight: cleanString(body.saleWeight),
    salePrice: cleanString(body.salePrice),
    status: normalizeStatus(body.status),
    reason: cleanString(body.reason),
    memo: cleanString(body.memo),
    createdAt: existing?.createdAt || now,
    updatedAt: now
  };
}

router.get('/', rejectUnscopedLegacyRecord, async (_req, res) => {
  const records = await readSales();
  res.json(records);
});

router.get('/record-sync', async (_req, res) => {
  try {
    res.json(await listSyncedSales());
  } catch {
    res.status(500).json({ message: '出荷・販売記録の同期データ取得に失敗しました' });
  }
});

router.put('/record-sync/:id', async (req, res) => {
  const id = req.params.id;
  if (!id || !req.body || typeof req.body !== 'object') {
    res.status(400).json({ message: '同期データが不正です' });
    return;
  }

  try {
    res.json(await syncSale(id, req.body,{ifMatch:req.get('If-Match'),ifNoneMatch:req.get('If-None-Match')}));
  } catch (error) {
    if (error instanceof Error && error.message === 'SETTLED_SALE_IMMUTABLE') {
      res.status(409).json({ code: error.message, message: '精算確定済みの販売記録は変更できません' });
    } else if (error instanceof Error && error.message === 'SALE_ANIMAL_DUPLICATE') {
      res.status(409).json({ code: error.message, message: '同じ子牛の出荷・販売記録が既にあります。再読み込みして既存の記録を確認してください。' });
    } else if(error instanceof Error&&error.message==='TREATMENT_ANIMAL_SOURCE_PENDING')res.status(503).json({message:'対象牛の同期が完了していません。'});
    else if(error instanceof Error&&['SALE_SYNC_CONFLICT','SALE_DELETED','SALE_LINK_CONFLICT','TREATMENT_ANIMAL_LINK_CONFLICT'].includes(error.message))res.status(409).json({message:'販売記録または対象牛の確認結果が変わりました。読み直してください。'});
    else res.status(400).json({ message: '出荷・販売記録の同期に失敗しました' });
  }
});

router.delete('/record-sync/:id', async (req, res) => {
  const id = req.params.id;
  if (!id) {
    res.status(400).json({ message: '同期データが不正です' });
    return;
  }

  try {
    res.json(await syncSale(id, {
      id,
      deletedAt: new Date().toISOString(),
    },{ifMatch:req.get('If-Match'),ifNoneMatch:req.get('If-None-Match')}));
  } catch (error) {
    if (error instanceof Error && error.message === 'SETTLED_SALE_IMMUTABLE') {
      res.status(409).json({ code: error.message, message: '精算確定済みの販売記録は削除できません' });
    } else res.status(error instanceof Error&&error.message==='SALE_SYNC_CONFLICT'?409:400).json({ message: '出荷・販売記録の削除同期に失敗しました' });
  }
});

router.get('/:id', rejectUnscopedLegacyRecord, async (req, res) => {
  const records = await readSales();
  const record = records.find((item) => item.id === req.params.id);

  if (!record) {
    return res.status(404).json({ message: '出荷・販売記録が見つかりません。' });
  }

  res.json(record);
});

router.post('/', rejectUnscopedLegacyRecord, async (req, res) => {
  const records = await readSales();
  const record = toRecord(req.body);
  records.unshift(record);
  await writeSales(records);
  res.status(201).json(record);
});

router.put('/:id', rejectUnscopedLegacyRecord, async (req, res) => {
  const records = await readSales();
  const index = records.findIndex((item) => item.id === req.params.id);

  if (index === -1) {
    return res.status(404).json({ message: '出荷・販売記録が見つかりません。' });
  }

  const updated = toRecord(req.body, records[index]);
  records[index] = updated;
  await writeSales(records);
  res.json(updated);
});

router.delete('/:id', rejectUnscopedLegacyRecord, async (req, res) => {
  const records = await readSales();
  const next = records.filter((item) => item.id !== req.params.id);

  if (next.length === records.length) {
    return res.status(404).json({ message: '出荷・販売記録が見つかりません。' });
  }

  await writeSales(next);
  res.status(204).send();
});

export default router;
