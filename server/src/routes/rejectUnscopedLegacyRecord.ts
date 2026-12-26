import type { RequestHandler } from 'express';

// Only attached to verified unscoped legacy handlers, not modern sync routes.
// Never assign an unowned shared file to a signed-in farm or mutate its data.
export const rejectUnscopedLegacyRecord: RequestHandler = (_req, res) => {
  res.status(410).json({ message: 'この旧式の記録操作は利用できません。最新版のFarmProから操作してください。' });
};
