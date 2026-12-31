import { Router } from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { requireReadOnlyAuth } from '../authMiddleware';
import { currentFarmId } from '../farmContext';
import { lifecycleLock, safeId, strictRead, withdrawalCompletions } from '../accountLifecycle';

import { inspectHistoricalCloudAnimalSources } from '../animalUidHistoricalInspection';

export const animalUidMigrationRouter = Router();
const fields = ['animalUid', 'identificationNumber', 'syncRecordId', 'syncId', 'calfNumber', 'earTag',
  'birthday', 'birthDate', 'calvingId', 'deletedAt'] as const;

function project(value: unknown) {
  if (!Array.isArray(value)) throw new Error('MIGRATION_LEDGER_INVALID');
  return value.map(row => {
    if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !row.id.trim()) {
      throw new Error('MIGRATION_LEDGER_INVALID');
    }
    // Include every row (including tombstones, duplicate IDs, malformed UID).
    // Do not export notes, names, local numeric promotion pointers, or auth data.
    return Object.fromEntries([['id', row.id], ...fields.filter(key => row[key] !== undefined).map(key => {
      const value = row[key];
      return [key, value === null || ['string','number','boolean'].includes(typeof value) ? value : null];
    })]);
  });
}

async function assertFarmDirectory(root: string, farmId: string) {
  // Reject redirected farm directories instead of inspecting another farm.
  for (const part of ['farms', `farms/${farmId}`]) {
    try {
      const stat = await fs.lstat(path.join(root, part));
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('MIGRATION_FARM_PATH_INVALID');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

animalUidMigrationRouter.get('/snapshot', requireReadOnlyAuth, async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  const user = res.locals.authUser;
  const farmId = currentFarmId();
  if (!user || user.role !== 'owner' || !safeId(farmId) || user.farmId !== farmId ||
      !['standard', 'pro'].includes(user.plan)) {
    res.status(403).json({ message: '農場管理者のクラウド同期契約を確認できません。' });
    return;
  }
  try {
    // Same lifecycle lock as writeJson, and authenticated farm request gate.
    // Never call readJson(..., []) or migrate legacy/default data into this farm.
    const result = await lifecycleLock(async root => {
      const closed = await withdrawalCompletions(root);
      if (closed.some(row => row.farmId === farmId)) throw new Error('FARM_WITHDRAWN');
      await assertFarmDirectory(root, farmId);
      const calves = await strictRead(root, `farms/${farmId}/calves-sync.json`, true);
      const cattle = await strictRead(root, `farms/${farmId}/cattle-record-sync.json`, true);
      const missing = [...(calves === undefined ? ['calves'] : []), ...(cattle === undefined ? ['cattle'] : [])];
      if (missing.length) return { missing };
      return { snapshot: { source: 'cloud', farmId, capturedAt: new Date().toISOString(),
        complete: true, scope: 'raw-record-sync-ledgers', calves: project(calves), cattle: project(cattle) } };
    });
    if (result.missing) {
      res.status(409).json({ code: 'MIGRATION_SOURCE_INCOMPLETE', missing: result.missing,
        message: 'クラウドの台帳ファイルが未作成です。空の台帳とは区別して照合を保留しました。' });
      return;
    }
    res.json(result.snapshot);
  } catch {
    res.status(503).json({ code: 'MIGRATION_SOURCE_UNAVAILABLE', message: 'クラウドの元記録を安全に読み取れません。照合を中止しました。' });
  }
});

animalUidMigrationRouter.get('/history', requireReadOnlyAuth, async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  const user = res.locals.authUser;
  const farmId = currentFarmId();
  if (!user || user.role !== 'owner' || !safeId(farmId) || user.farmId !== farmId ||
      !['standard', 'pro'].includes(user.plan)) {
    res.status(403).json({ message: '農場管理者のクラウド同期契約を確認できません。' });
    return;
  }
  try {
    const review = await lifecycleLock(async root => {
      if ((await withdrawalCompletions(root)).some(row => row.farmId === farmId)) throw new Error('FARM_WITHDRAWN');
      await assertFarmDirectory(root, farmId);
      return inspectHistoricalCloudAnimalSources(root, farmId);
    });
    res.json(review);
  } catch {
    res.status(503).json({ code: 'MIGRATION_SOURCE_UNAVAILABLE', message: '過去のクラウド記録を安全に確認できません。' });
  }
});

// Disabled by default; separate sidecar, never a legacy-record UID write.
import { runAnimalUidShadowStore, shadowExperimentEnabled } from '../animalUidShadowStore';
animalUidMigrationRouter.use('/shadow', (_req,res,next)=>{
  res.set('Cache-Control','no-store');
  if (!shadowExperimentEnabled()) {res.status(404).end();return;}
  next();
});
animalUidMigrationRouter.get('/shadow',requireReadOnlyAuth,async (_req,res)=>{
  await shadowRequest(res);
});
animalUidMigrationRouter.post('/shadow',requireReadOnlyAuth,async (req,res)=>{
  if (req.body===undefined) {res.status(400).json({code:'SHADOW_INVALID'});return;}
  await shadowRequest(res,req.body);
});
async function shadowRequest(res:import('express').Response,command?:unknown) {
  const user=res.locals.authUser,farmId=currentFarmId();
  if (!user||user.role!=='owner'||user.farmId!==farmId||!['standard','pro'].includes(user.plan)) {
    res.status(403).json({code:'SHADOW_FORBIDDEN'});return;
  }
  try {res.json(await runAnimalUidShadowStore(farmId,command));}
  catch(error) {
    const code=error instanceof Error?error.message:'';
    const status=code==='SHADOW_DISABLED'?403:code==='SHADOW_INVALID'?400:code==='SHADOW_CONFLICT'?409:503;
    res.status(status).json({code:status===503?'SHADOW_STORAGE_UNAVAILABLE':code});
  }
}
