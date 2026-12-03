/** Validate independently captured SHA-256 fingerprints of OFFLINE copies.
 * The fingerprints must come from the authorized capture process, not from
 * the extractor's own output. This proves byte equality, not provenance or
 * atomicity of two separately copied ledgers.
 */
import { createHash } from 'node:crypto';
import fs, { constants } from 'node:fs/promises';
import path from 'node:path';

export type Issue947CopyManifest = {
  version: 1;
  farmId: string;
  capturedAt: string;
  sha256: { 'calves-sync.json': string; 'cattle-record-sync.json': string };
};
const fileNames = ['calves-sync.json', 'cattle-record-sync.json'] as const;
export function parseIssue947CopyManifest(input: string): Issue947CopyManifest {
  let raw: unknown;
  try { raw = JSON.parse(input); }
  catch { throw new Error('AUDIT_MANIFEST_INVALID'); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new Error('AUDIT_MANIFEST_INVALID');
  const data = raw as Record<string, unknown>;
  const hashes = data.sha256;
  if (data.version !== 1 || typeof data.farmId !== 'string' ||
      !/^[a-zA-Z0-9_-]+$/.test(data.farmId) ||
      typeof data.capturedAt !== 'string' ||
      !Number.isFinite(Date.parse(data.capturedAt)) ||
      !hashes || typeof hashes !== 'object' || Array.isArray(hashes)) {
    throw new Error('AUDIT_MANIFEST_INVALID');
  }
  const values = hashes as Record<string, unknown>;
  if (!fileNames.every(file => typeof values[file] === 'string' &&
      /^[a-f0-9]{64}$/i.test(values[file] as string))) {
    throw new Error('AUDIT_MANIFEST_INVALID');
  }
  return {
    version: 1, farmId: data.farmId, capturedAt: data.capturedAt,
    sha256: {
      'calves-sync.json': String(values['calves-sync.json']).toLowerCase(),
      'cattle-record-sync.json': String(values['cattle-record-sync.json']).toLowerCase(),
    },
  };
}

export async function assertIssue947CopyHashes(
  copyRoot: string, farmId: string, manifest: Issue947CopyManifest,
): Promise<void> {
  if (manifest.farmId !== farmId) throw new Error('AUDIT_MANIFEST_FARM_MISMATCH');
  for (const file of fileNames) {
    const target = path.join(copyRoot, 'farms', farmId, file);
    const handle = await fs.open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 32 * 1024 * 1024)
        throw new Error('AUDIT_COPY_FILE_INVALID');
      const digest = createHash('sha256').update(await handle.readFile()).digest('hex');
      if (digest !== manifest.sha256[file]) throw new Error('AUDIT_COPY_SHA256_MISMATCH');
    } finally { await handle.close(); }
  }
}
