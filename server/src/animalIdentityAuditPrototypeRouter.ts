import { Router } from 'express';
import { requireAuth } from './authMiddleware';
import { readObservedStableAnimalIdentities } from './animalAuditObservedStableRead';

/**
 * Issue #947: ISOLATED audit route prototype, intentionally NOT mounted in
 * app.ts. The request-scoped authentication middleware supplies the farm.
 * No user-provided farmId, data writes, imports, repair or reconciliation.
 *
 * Requires pre-existing farm ledgers. Missing or malformed files fail closed.
 * Two-pass identity observation can detect changes but is not atomic.
 * This prototype is not production approved.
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
    const farmId = String(user.farmId || '').trim();
    if (!farmId) {
      res.status(503).json({ message: '農場IDを確認できませんでした。' });
      return;
    }
    const payload = await readObservedStableAnimalIdentities();
    res.json({ ...payload, farmId, capturedAt: new Date().toISOString() });
  } catch {
    res.status(503).json({ message: '監査情報を安全に取得できませんでした。' });
  }
});
