import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runWithFarm } from './farmContext';
import { issueQrPenLocator, resolveQrPenLocator, revokeQrPenLocator } from './qrLocatorStore';

const penId = '11111111-1111-4111-8111-111111111111';
const originalDataDir = process.env.FARMPRO_DATA_DIR;
let temp: string;

beforeEach(async () => {
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-qr-token-'));
  process.env.FARMPRO_DATA_DIR = temp;
});
afterEach(async () => {
  await fs.rm(temp, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.FARMPRO_DATA_DIR;
  else process.env.FARMPRO_DATA_DIR = originalDataDir;
});

test('issue, replace and revoke pen QR without retaining plaintext tokens', async () => {
  await runWithFarm('farm-a', async () => {
    const first = await issueQrPenLocator(penId);
    assert.match(first.token, /^fpqr1_[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(await resolveQrPenLocator(first.token), { penId });
    const disk = await fs.readFile(path.join(temp, 'farms', 'farm-a', 'qr-locator-tokens.json'), 'utf8');
    assert.equal(disk.includes(first.token), false);
    const second = await issueQrPenLocator(penId);
    assert.notEqual(first.token, second.token);
    assert.equal(await resolveQrPenLocator(first.token), null);
    assert.deepEqual(await resolveQrPenLocator(second.token), { penId });
    assert.deepEqual(await revokeQrPenLocator(penId), { revoked: true });
    assert.equal(await resolveQrPenLocator(second.token), null);
    assert.deepEqual(await revokeQrPenLocator(penId), { revoked: false });
  });
});

test('QR label never resolves for another farm even with same pen ID', async () => {
  const issued = await runWithFarm('farm-a', () => issueQrPenLocator(penId));
  assert.equal(await runWithFarm('farm-b', () => resolveQrPenLocator(issued.token)), null);
  assert.deepEqual(await runWithFarm('farm-a', () => resolveQrPenLocator(issued.token)), { penId });
});

test('invalid QR store fails closed rather than granting a token', async () => {
  const issued = await runWithFarm('farm-a', () => issueQrPenLocator(penId));
  const file = path.join(temp, 'farms', 'farm-a', 'qr-locator-tokens.json');
  const records = JSON.parse(await fs.readFile(file, 'utf8'));
  records[0].farmId = 'farm-b';
  await fs.writeFile(file, JSON.stringify(records));
  await assert.rejects(runWithFarm('farm-a', () => resolveQrPenLocator(issued.token)), /QR_TOKEN_STORE_INVALID/);
});
