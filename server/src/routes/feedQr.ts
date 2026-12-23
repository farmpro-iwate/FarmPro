import { Router } from 'express';
import { allowsQrManagement } from '../qrManagementAccess';
import { isFeedQrIdentity, isFeedQrToken, listFeedQrLabels, printFeedQrLabel,
  resolveFeedQrLabel, revokeFeedQrLabel } from '../feedQrStore';

export const feedQrRouter = Router();
// Mounted after the existing requireAuth middleware. Feed QR uses the existing
// paid QR add-on, with no contract, billing or entitlement mutation.
feedQrRouter.use(async (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  try {
    const actor = res.locals.authUser;
    if (!actor) { res.status(401).json({ message: 'ログインが必要です。' }); return; }
    if (!(await allowsQrManagement(actor))) {
      res.status(403).json({ message: 'QR管理オプションの利用対象外です。' }); return;
    }
    next();
  } catch { res.status(503).json({ message: 'QR管理の利用権限を確認できません。' }); }
});
feedQrRouter.post('/resolve', async (req, res) => {
  if (!isFeedQrToken(req.body?.token)) { res.status(400).json({ message: '飼料QRコードが不正です。' }); return; }
  try {
    const feed = await resolveFeedQrLabel(req.body.token);
    if (!feed) { res.status(404).json({ message: 'この飼料QRは無効か、現在の農場では使用できません。' }); return; }
    res.json(feed);
  } catch { res.status(503).json({ message: '飼料QRを安全に確認できません。' }); }
});
feedQrRouter.use('/labels', (_req, res, next) => {
  if (res.locals.authUser?.role !== 'owner') { res.status(403).json({ message: 'QR発行は農場代表者のみ利用できます。' }); return; }
  next();
});
feedQrRouter.get('/labels', async (_req, res) => {
  try { res.json(await listFeedQrLabels()); }
  catch { res.status(503).json({ message: '飼料マスターとQR発行状態を確認できません。' }); }
});
feedQrRouter.post(['/labels/print', '/labels/revoke'], async (req, res) => {
  const entry = req.body?.feed;
  if (!isFeedQrIdentity(entry) || typeof req.body?.version !== 'string' || !/^[a-f0-9]{64}$/.test(req.body.version) || (req.path === '/labels/print' && typeof req.body?.issued !== 'boolean')) {
    res.status(400).json({ message: '発行対象を選び直してください。' }); return;
  }
  try {
    if (req.path === '/labels/revoke') {
      await revokeFeedQrLabel(entry, req.body.version); res.json({ revoked: true }); return;
    }
    res.json(await printFeedQrLabel(entry, req.body.issued, req.body.version));
  } catch (e) {
    if (e instanceof Error && e.message === 'FEED_QR_STALE') {
      res.status(409).json({ message: '飼料マスターまたはQR発行状態が変わりました。一覧を更新してください。' }); return;
    }
    res.status(503).json({ message: 'QRの発行結果を確認できません。一覧を更新してください。' });
  }
});
