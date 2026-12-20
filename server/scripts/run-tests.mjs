import { readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

// Keep the test inventory independent of a manually maintained package.json list.
export function discoverTests(root) {
  const result = [];
  function visit(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile() && /\.test\.ts$/.test(entry.name)) result.push(file);
    }
  }
  visit(root);
  return result.sort();
}

// Never inherit FarmPro production credentials, destinations or storage paths.
export function isolatedEnvironment(input, dataDir) {
  const env = Object.fromEntries(Object.entries(input).filter(([key]) =>
    !/^(FARMPRO_|STRIPE_|LINE_|RESEND_|OPENAI_|RENDER_|QR_BANK_FIXTURE_)/i.test(key) &&
    key !== 'NODE_ENV' && key !== 'NODE_OPTIONS' && key !== 'PORT'));
  return { ...env, FARMPRO_DATA_DIR: dataDir };
}

export function main() {
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  const files = discoverTests(join(root, 'src'));
  if (!files.length) throw new Error('No server regression tests discovered');
  const sandbox = mkdtempSync(join(tmpdir(), 'farmpro-regression-'));
  try {
    console.log(`Running ${files.length} server regression test files`);
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', ...files.map(file => relative(root, file))], {
      cwd: root, env: isolatedEnvironment(process.env, sandbox), stdio: 'inherit',
    });
    if (result.error) throw result.error;
    return result.status ?? 1;
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
