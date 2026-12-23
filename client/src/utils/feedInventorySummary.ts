import type { FeedInventoryRecord } from '../services/feedInventoryApi';

function numberValue(valueText: string) { const n=Number(valueText); return Number.isNaN(n)?0:n; }

type WeightInventoryStatus = {
  key: string;
  feedName: string;
  quantityKg: number;
  bagWeightKg: string;
  supplier: string;
};

type RollInventoryStatus = {
  key: string;
  feedName: string;
  quantity: number;
  supplier: string;
};

type CountInventoryStatus = {
  key: string;
  feedName: string;
  unit: '束' | '個';
  quantity: number;
  supplier: string;
};

export function weightInventoryByFeed(rows: FeedInventoryRecord[]): WeightInventoryStatus[] {
  const groups = new Map<string, WeightInventoryStatus>();

  for (const row of rows) {
    if (row.unit !== 'kg' && row.unit !== '袋') continue;

    const feedName = row.feedName || '名称未登録';
    const key = `weight\u0000${feedName}`;
    const current = groups.get(key) || {
      key,
      feedName,
      quantityKg: 0,
      bagWeightKg: '',
      supplier: row.supplier || '',
    };

    const direction = row.transactionType === '入庫'
      ? 1
      : row.transactionType === '出庫'
        ? -1
        : row.transactionType === '調整'
          ? 1
          : 0;

    const quantityKg = row.unit === '袋'
      ? (numberValue(row.totalWeightKg) > 0
        ? numberValue(row.totalWeightKg)
        : numberValue(row.quantity) * numberValue(row.bagWeightKg))
      : numberValue(row.quantity);

    current.quantityKg += direction * quantityKg;
    if (row.unit === '袋' && numberValue(row.bagWeightKg) > 0) {
      current.bagWeightKg = row.bagWeightKg;
    }
    if (!current.supplier && row.supplier) current.supplier = row.supplier;
    groups.set(key, current);
  }

  return Array.from(groups.values()).sort((a, b) => a.feedName.localeCompare(b.feedName, 'ja'));
}

export function rollInventoryByFeed(rows: FeedInventoryRecord[]): RollInventoryStatus[] {
  const groups = new Map<string, RollInventoryStatus>();
  for (const row of rows) {
    if (row.unit !== 'ロール') continue;
    const key = `ロール\u0000${row.feedName}`;
    const current = groups.get(key) || { key, feedName: row.feedName || '名称未登録', quantity: 0, supplier: row.supplier || '' };
    const direction = row.transactionType === '入庫' ? 1 : row.transactionType === '出庫' ? -1 : row.transactionType === '調整' ? 1 : 0;
    current.quantity += direction * numberValue(row.quantity);
    if (!current.supplier && row.supplier) current.supplier = row.supplier;
    groups.set(key, current);
  }
  return Array.from(groups.values()).sort((a, b) => a.feedName.localeCompare(b.feedName, 'ja'));
}

export function countInventoryByFeed(rows: FeedInventoryRecord[]): CountInventoryStatus[] {
  const groups = new Map<string, CountInventoryStatus>();
  for (const row of rows) {
    if (row.unit !== '束' && row.unit !== '個') continue;
    const key = `${row.unit}\u0000${row.feedName}`;
    const current = groups.get(key) || { key, feedName: row.feedName || '名称未登録', unit: row.unit, quantity: 0, supplier: row.supplier || '' };
    const direction = row.transactionType === '入庫' ? 1 : row.transactionType === '出庫' ? -1 : row.transactionType === '調整' ? 1 : 0;
    current.quantity += direction * numberValue(row.quantity);
    if (!current.supplier && row.supplier) current.supplier = row.supplier;
    groups.set(key, current);
  }
  return Array.from(groups.values()).sort((a, b) => a.feedName.localeCompare(b.feedName, 'ja'));
}

