/**
 * Run only on an isolated local copy, NOT on the Render production filesystem.
 *
 * Usage (from server/):
 *   npx tsx src/issue947OfflineCloudAuditCli.ts /absolute/offline-copy FARM_ID > /private/output.json
 *
 * The stdout JSON intentionally records that source provenance and atomicity
 * are NOT verified. Never upload full backups, credentials or output to GitHub.
 */
import { exportIssue947OfflineCloudAudit } from './issue947OfflineCloudAudit';

async function main() {
  const [copyRoot, farmId, extra] = process.argv.slice(2);
  if (!copyRoot || !farmId || extra) {
    throw new Error('USAGE: tsx src/issue947OfflineCloudAuditCli.ts ABSOLUTE_OFFLINE_COPY_DIR FARM_ID');
  }
  if (!copyRoot.startsWith('/')) throw new Error('AUDIT_COPY_ABSOLUTE_PATH_REQUIRED');
  // Fail closed on any read error. The tool does NOT initialize missing ledgers
  // and stdout contains no diagnostics until both ledgers are validated.
  const result = await exportIssue947OfflineCloudAudit(copyRoot, farmId);
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}
main().catch(error => {
  process.stderr.write('監査を中止しました: ' +
    (error instanceof Error ? error.message : 'UNKNOWN_ERROR') + '\n');
  process.exitCode = 1;
});
