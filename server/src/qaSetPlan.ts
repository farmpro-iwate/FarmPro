import path from 'node:path';
import { updateUserPlan } from './authStore';

/**
 * Local-only, one-off QA switch. No payment or subscription mutation.
 * Use only with disposable local account and dedicated local JSON data dir.
 */
async function main() {
  if (process.env.FARMPRO_QA_PREVIEW !== 'true' || process.env.NODE_ENV === 'production') {
    throw new Error('QA_ONLY_NOT_PRODUCTION');
  }
  const directory = process.env.FARMPRO_DATA_DIR?.trim();
  if (!directory) throw new Error('ISOLATED_QA_DATA_DIR_REQUIRED');
  const resolved = path.resolve(directory);
  const repository = path.resolve(import.meta.dirname ?? process.cwd(), '..', '..');
  if (!resolved.startsWith(repository + path.sep) || !resolved.includes('qa-pr1128')) {
    throw new Error('LOCAL_QA_DATA_DIR_MUST_BE_UNDER_REPOSITORY_QA_PR1128');
  }
  const email = process.argv[2]?.trim();
  const plan = process.argv[3]?.trim();
  if (!email || (plan !== 'free' && plan !== 'standard')) throw new Error('USAGE: qa:set-plan email free|standard');
  const user = await updateUserPlan(email, plan);
  console.log(`QA plan changed for farm ${user.farmId}: ${user.plan}; no billing action`);
}

main().catch(err => { console.error(err); process.exitCode = 1; });
