import { Router } from 'express';
import { requireAuth } from './authMiddleware';
import { listSyncedCalves } from './calfSyncStore';
import { listSyncedCattleRecords } from './cattleRecordSyncStore';
import { projectFarmAnimalIdentities } from './animalIdentityAuditProjection';

/**
 * Issue #947: ISOLATED audit route prototype, intentionally NOT mounted in
 * app.ts. The request-scoped authentication middleware supplies the farm.
 * No user-provided farmId, data writes, imports, repair or reconciliation.
 *
 * WARNING: existing listSynced* invokes readJson(..., []) which can create
 * an empty backing file when it is missing. This prototype is therefore NOT
 * approved as a strictly zero-write production diagnostic endpoint.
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
    const calves = await listSyncedCalves();
    const cattle = await listSyncedCattleRecords();
    res.json(projectFarmAnimalIdentities(calves, cattle));
  } catch {
    res.status(503).json({ message: '監査情報を安全に取得できませんでした。' });
  }
});
