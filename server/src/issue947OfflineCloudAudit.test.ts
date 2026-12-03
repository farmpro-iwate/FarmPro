import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assertOfflineAuditEnvironment, exportIssue947OfflineCloudAudit } from './issue947OfflineCloudAudit';

async function fixture(action: (root: string) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-947-isolated-copy-'));
  const dir = path.join(root, 'farms', 'farm-A');
  try {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'calves-sync.json'), JSON.stringify([
      { id: 'cloud-6892', calfNumber: '6892', animalUid: '11111111-1111-4111-8111-111111111111', milkEndDate: '', managementStatus: '育成中', note: 'PRIVATE', salePrice: 990000 },
      { id: 'cloud-6967', calfNumber: '6967', milkEndDate: '2026-11-28', deletedAt: '2026-12-01' },
    ]));
    await fs.writeFile(path.join(dir, 'cattle-record-sync.json'), JSON.stringify([
      { id: 'cow-a', earTag: '0001', name: 'PRIVATE', acquisitionCost: 10000 },
    ]));
    await action(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
test('isolated copy returns identity evidence and never modifies input bytes', async () => {
  await fixture(async root => {
    const dir = path.join(root, 'farms', 'farm-A');
    const files = ['calves-sync.json', 'cattle-record-sync.json'];
    const before = await Promise.all(files.map(f => fs.readFile(path.join(dir, f), 'utf8')));
    const out = await exportIssue947OfflineCloudAudit(root, 'farm-A');
    const after = await Promise.all(files.map(f => fs.readFile(path.join(dir, f), 'utf8')));
    assert.deepEqual(after, before);
    assert.deepEqual(out.counts, { calves: 2, cattle: 1 });
    assert.equal(out.farmId, 'farm-A');
    assert.equal(out.farmIdVerifiedAgainstLiveAccount, false);
    assert.equal(out.atomicSnapshot, false);
    assert.equal(out.source, 'isolated-offline-copy');
    assert.equal(out.calves[1].deletedAt, '2026-12-01');
    assert.equal(out.calves[0].milkEndDate, '');
    assert.equal(JSON.stringify(out).includes('PRIVATE'), false);
    assert.equal(JSON.stringify(out).includes('990000'), false);
  });
});
test('missing calf ledger fails closed without creating it', async () => {
  await fixture(async root => {
    const file = path.join(root, 'farms', 'farm-A', 'calves-sync.json');
    await fs.unlink(file);
    await assert.rejects(exportIssue947OfflineCloudAudit(root, 'farm-A'), /ENOENT/);
    await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  });
});
test('symlinked farm directory and malformed ledgers are rejected', async () => {
  await fixture(async root => {
    const other = path.join(root, 'elsewhere');
    await fs.mkdir(other);
    await fs.symlink(other, path.join(root, 'farms', 'farm-B'));
    await assert.rejects(exportIssue947OfflineCloudAudit(root, 'farm-B'), /AUDIT_COPY_DIRECTORY_INVALID/);
    await fs.writeFile(path.join(root, 'farms', 'farm-A', 'calves-sync.json'), '{}');
    await assert.rejects(exportIssue947OfflineCloudAudit(root, 'farm-A'), /AUDIT_COPY_RECORD_INVALID/);
  });
});
test('rejects suspicious farm IDs', async () => {
  await fixture(async root => {
    await assert.rejects(exportIssue947OfflineCloudAudit(root, '../farm-A'), /AUDIT_FARM_ID_INVALID/);
  });
});


test('hard stops in production or Render even when paths look like offline copies', async () => {
  await fixture(async root => {
    const previous = { NODE_ENV: process.env.NODE_ENV, RENDER: process.env.RENDER };
    try {
      process.env.NODE_ENV = 'production';
      await assert.rejects(exportIssue947OfflineCloudAudit(root, 'farm-A'), /AUDIT_LIVE_RUNTIME_FORBIDDEN/);
      process.env.NODE_ENV = 'test';
      process.env.RENDER = 'true';
      await assert.rejects(exportIssue947OfflineCloudAudit(root, 'farm-A'), /AUDIT_LIVE_RUNTIME_FORBIDDEN/);
    } finally {
      if (previous.NODE_ENV === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previous.NODE_ENV;
      if (previous.RENDER === undefined) delete process.env.RENDER;
      else process.env.RENDER = previous.RENDER;
    }
  });
});

test('refuses an active data root and its ancestor or child path', async () => {
  await fixture(async root => {
    assert.throws(() => assertOfflineAuditEnvironment(root, {
      NODE_ENV: 'test', FARMPRO_DATA_DIR: root,
    }, path.join(root, 'server')), /AUDIT_LIVE_DATA_PATH_FORBIDDEN/);
    assert.throws(() => assertOfflineAuditEnvironment(root, {
      NODE_ENV: 'test', FARMPRO_DATA_DIR: path.join(root, 'farms'),
    }, path.join(root, 'server')), /AUDIT_LIVE_DATA_PATH_FORBIDDEN/);
    assert.throws(() => assertOfflineAuditEnvironment(path.join(root, 'farms'), {
      NODE_ENV: 'test', FARMPRO_DATA_DIR: root,
    }, path.join(root, 'server')), /AUDIT_LIVE_DATA_PATH_FORBIDDEN/);
  });
});

test('rejects symlink alias of an offline-copy root', async () => {
  await fixture(async root => {
    const alias = root + '-symlink';
    await fs.symlink(root, alias);
    try {
      await assert.rejects(exportIssue947OfflineCloudAudit(alias, 'farm-A'),
        /AUDIT_COPY_SYMLINK_PATH_FORBIDDEN|AUDIT_COPY_DIRECTORY_INVALID/);
    } finally { await fs.unlink(alias); }
  });
});
