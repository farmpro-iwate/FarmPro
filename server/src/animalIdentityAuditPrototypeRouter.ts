import { Router } from 'express';
import { requireAuth } from './authMiddleware';
import type { SyncedCalfRecord } from './calfSyncStore';
import type { SyncedCattleRecord } from './cattleRecordSyncStore';
import { readExistingAnimalAuditLedger } from './animalAuditReadOnlyLedger';
import { projectFarmAnimalIdentities } from './animalIdentityAuditProjection';

/**
 * Issue #947: ISOLATED audit route prototype, intentionally NOT mounted in
 * app.ts. The request-scoped authentication middleware supplies the farm.
 * No user-provided farmId, data writes, imports, repair or reconciliation.
 *
 * Requires pre-existing farm ledgers. Missing or malformed files fail closed.
 * The two reads are not atomic; this prototype is not production approved.
 */
export const animalIdentityAuditPrototypeRouter = Router();

animalIdentityAuditPrototypeRouter.use(requireAuth);
animalIdentityAuditPrototypeRouter.get('/identity-only', async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  const user = res.locals.authUser;
  if (!user || !user.active || user.role !== 'owner' ||
      (user.plan !== 'standard' && user.plan !== 'pro')) {
    res.status(403).json({ message: '監査情報へのアクセス権限がありません。' });
    return;
  }
  try {
    // Separate reads are not an atomic point-in-time snapshot.
    const calves = await readExistingAnimalAuditLedger<SyncedCalfRecord>('calves-sync.json');
    const cattle = await readExistingAnimalAuditLedger<SyncedCattleRecord>('cattle-record-sync.json');
    res.json(projectFarmAnimalIdentities(calves, cattle));
  } catch {
    res.status(503).json({ message: '監査情報を安全に取得できませんでした。' });
  }
});
