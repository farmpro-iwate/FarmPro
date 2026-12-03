/**
 * Issue #947: export identity-only evidence from an ISOLATED COPY of cloud
 * ledgers. Never point this tool at a live Render disk. No app, API, migration,
 * fallback initialization, sync, write, or data upload is performed here.
 *
 * A two-pass read detects observed changes but is NOT atomic. The farm ID
 * comes from a path/operator choice and must be independently verified.
 */
import fs, { constants } from 'node:fs/promises';
import path from 'node:path';
import { projectFarmAnimalIdentities } from './animalIdentityAuditProjection';
import type { SyncedCalfRecord } from './calfSyncStore';
import type { SyncedCattleRecord } from './cattleRecordSyncStore';

const MAX_BYTES = 32 * 1024 * 1024;
const AUDIT_NAMES = ['calves-sync.json', 'cattle-record-sync.json'] as const;
/** Guard against running the extractor against a live Render filesystem or
 * an app's runtime data directory. Paths are checked in both directions so
 * passing an ancestor of live data does not bypass the protection. */
export function assertOfflineAuditEnvironment(
  copyRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): void {
  if (env.NODE_ENV === 'production' ||
      env.RENDER || env.RENDER_SERVICE_ID || env.RENDER_INSTANCE_ID || env.RENDER_EXTERNAL_URL)
    throw new Error('AUDIT_LIVE_RUNTIME_FORBIDDEN');
  const source = path.resolve(copyRoot);
  const runtime = path.resolve(env.FARMPRO_DATA_DIR?.trim() || path.join(cwd, 'data'));
  const includes = (parent: string, child: string) =>
    child === parent || child.startsWith(parent + path.sep);
  if (includes(runtime, source) || includes(source, runtime))
    throw new Error('AUDIT_LIVE_DATA_PATH_FORBIDDEN');
}

type CopiedRows = [SyncedCalfRecord[], SyncedCattleRecord[]];

async function assertPlainDir(folder: string) {
  const info = await fs.lstat(folder);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('AUDIT_COPY_DIRECTORY_INVALID');
}

/** Opens without following a final path symlink and without create flags. */
async function readExistingRows<T extends { id: string }>(file: string): Promise<T[]> {
  const fd = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const info = await fd.stat();
    if (!info.isFile() || info.size > MAX_BYTES) throw new Error('AUDIT_COPY_FILE_INVALID');
    const rows: unknown = JSON.parse(await fd.readFile({ encoding: 'utf8' }));
    if (!Array.isArray(rows) || rows.some(row =>
      !row || typeof row !== 'object' || Array.isArray(row) ||
      typeof row.id !== 'string' || !row.id.trim())) {
      throw new Error('AUDIT_COPY_RECORD_INVALID');
    }
    return rows as T[];
  } finally {
    await fd.close();
  }
}

export async function exportIssue947OfflineCloudAudit(
  copyRoot: string, farmId: string,
) {
  if (!/^[a-zA-Z0-9_-]+$/.test(farmId) ||
      farmId === 'farm-demo' || farmId === 'local-farm') {
    throw new Error('AUDIT_FARM_ID_INVALID');
  }
  // Paths are allowlisted. Do not accept arbitrary file names or live URLs.
  const root = path.resolve(copyRoot);
  assertOfflineAuditEnvironment(root);
  // Disallow symlinked ancestor directories as well as the final component.
  if (await fs.realpath(root) !== root) throw new Error('AUDIT_COPY_SYMLINK_PATH_FORBIDDEN');
  await assertPlainDir(root);
  const farms = path.join(root, 'farms');
  const farmDir = path.join(farms, farmId);
  await assertPlainDir(farms);
  await assertPlainDir(farmDir);
  const read = async (): Promise<CopiedRows> => Promise.all([
    readExistingRows<SyncedCalfRecord>(path.join(farmDir, AUDIT_NAMES[0])),
    readExistingRows<SyncedCattleRecord>(path.join(farmDir, AUDIT_NAMES[1])),
  ]) as Promise<CopiedRows>;
  const first = await read();
  const second = await read();
  if (JSON.stringify(first) !== JSON.stringify(second))
    throw new Error('AUDIT_COPY_CHANGED_DURING_READ');
  const projected = projectFarmAnimalIdentities(second[0], second[1]);
  return {
    ...projected,
    farmId,
    capturedAt: new Date().toISOString(),
    source: 'isolated-offline-copy' as const,
    farmIdVerifiedAgainstLiveAccount: false as const,
    atomicSnapshot: false as const,
  };
}
