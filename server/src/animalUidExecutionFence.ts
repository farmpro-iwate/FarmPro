// The new execution path is deliberately restricted to synthetic isolated farms.
// Existing production farms never consult this experimental journal.
import fs from 'node:fs/promises';
import path from 'node:path';
export const uidExecutionFarm = (farmId: string) => /^synthetic-uid-execution-[a-z0-9-]{1,64}$/.test(farmId);
export const uidExecutionJournal = 'animal-uid-execution-journal.json';
export async function assertUidExecutionNotPending(root: string, farmId: string) {
  if (!uidExecutionFarm(farmId)) return;
  try {
    const file = path.join(root, 'farms', farmId, uidExecutionJournal);
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024 * 1024) throw Error();
    const journal = JSON.parse(await fs.readFile(file, 'utf8'));
    if (journal?.format !== 'farmpro-uid-execution-journal-v1' || journal.farmId !== farmId ||
        !['committed', 'rolled-back'].includes(journal.phase)) throw Error();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw new Error('ANIMAL_UID_EXECUTION_PENDING');
  }
}
