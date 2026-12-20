import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const branch = 'release/updates-only-from-live-20261215';
const workflow = 'verify-sync-release-candidate.yml';
const repo = 'farmpro-iwate/FarmPro';

export function requiresGate(env) {
  return env.FARMPRO_RELEASE_GATE_REQUIRED === 'true' || env.RENDER_GIT_BRANCH === branch;
}

export async function verifyReleaseGate(env, gitSha, fetcher = fetch) {
  if (!requiresGate(env)) return false;
  const sha = env.RENDER_GIT_COMMIT;
  if (!/^[0-9a-f]{40}$/.test(sha ?? '') || sha !== gitSha || env.RENDER_GIT_BRANCH !== branch) {
    throw new Error('Release gate: expected the exact checked-out production branch commit');
  }
  const url = new URL(`https://api.github.com/repos/${repo}/actions/workflows/${workflow}/runs`);
  url.search = new URLSearchParams({ event: 'push', branch, head_sha: sha, per_page: '20' }).toString();
  const response = await fetcher(url, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'FarmPro-release-gate' },
    signal: AbortSignal.timeout(15000),
    redirect: 'error',
  });
  if (!response.ok) throw new Error(`Release gate: GitHub verification unavailable (${response.status})`);
  const body = await response.json();
  if (!Array.isArray(body.workflow_runs) || body.total_count > body.workflow_runs.length) {
    throw new Error('Release gate: incomplete verification result');
  }
  const matching = body.workflow_runs.filter(run => run.head_sha === sha && run.head_branch === branch && run.event === 'push');
  // A newer failed/queued attempt must not be masked by an older success.
  const latest = matching.sort((a, b) => b.id - a.id)[0];
  if (!latest || latest.status !== 'completed' || latest.conclusion !== 'success') {
    throw new Error('Release gate: no successful current full verification for this exact commit');
  }
  return true;
}

async function main() {
  if (!requiresGate(process.env)) return;
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  await verifyReleaseGate(process.env, sha);
  console.log('FarmPro release gate: exact commit verification passed');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
