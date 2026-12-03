/**
 * Issue #947: isolated zero-write JSON reader for audit use.
 * Missing/corrupt ledgers fail closed; never run readJson(..., []) as that
 * initializes missing files (including legacy migration writes).
 */
import fs, { constants } from 'node:fs/promises';
import { dataPath } from './jsonStore';
import { currentFarmId } from './farmContext';
import { withdrawalCompletions } from './accountLifecycle';

const AUDIT_FILES = new Set(['calves-sync.json', 'cattle-record-sync.json']);
const MAX_BYTES = 32 * 1024 * 1024;

export async function readExistingAnimalAuditLedger<T extends { id: string }>(
  fileName: 'calves-sync.json' | 'cattle-record-sync.json',
): Promise<T[]> {
  const farmId = currentFarmId();
  if (!farmId || farmId === 'farm-demo') throw new Error('AUDIT_FARM_CONTEXT_REQUIRED');
  if (!AUDIT_FILES.has(fileName)) throw new Error('AUDIT_LEDGER_DENIED');
  const withdrawn = await withdrawalCompletions();
  if (withdrawn.some(record => record.farmId === farmId))
    throw new Error('AUDIT_FARM_UNAVAILABLE');

  const file = await fs.open(dataPath(fileName), constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('AUDIT_LEDGER_INVALID');
    const value: unknown = JSON.parse(await file.readFile('utf8'));
    if (!Array.isArray(value) || value.some(row =>
      !row || typeof row !== 'object' || typeof row.id !== 'string' || !row.id.trim())) {
      throw new Error('AUDIT_LEDGER_INVALID');
    }
    return value as T[];
  } finally {
    await file.close();
  }
}
