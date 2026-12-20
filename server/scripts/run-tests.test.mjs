import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { discoverTests, isolatedEnvironment } from './run-tests.mjs';

test('automatically discovers nested and newly added tests with stable order', () => {
  const root = mkdtempSync(join(tmpdir(), 'farmpro-test-inventory-'));
  try {
    mkdirSync(join(root, 'routes'));
    for (const file of ['a.test.ts', 'not-a-test.ts', 'routes/z.test.ts', 'routes/b.test.ts']) writeFileSync(join(root, file), '');
    symlinkSync(join(root, 'routes'), join(root, 'linked'));
    assert.deepEqual(discoverTests(root), ['a.test.ts', 'routes/b.test.ts', 'routes/z.test.ts'].map(file => join(root, file)));
    writeFileSync(join(root, 'routes/next-regression.test.ts'), '');
    assert.equal(discoverTests(root).length, 4);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('production config and secrets never enter the test process', () => {
  const env = isolatedEnvironment({
    PATH: '/bin', CI: 'true', FARMPRO_DATA_DIR: '/var/data', FARMPRO_AUTH_SECRET: 'secret',
    STRIPE_SECRET_KEY: 'secret', LINE_LOGIN_CHANNEL_SECRET: 'secret', RESEND_API_KEY: 'secret',
    OPENAI_API_KEY: 'secret', RENDER_EXTERNAL_URL: 'https://example.invalid',
    QR_BANK_FIXTURE_OWNER_PASSWORD: 'secret', NODE_ENV: 'production',
    NODE_OPTIONS: '--require /tmp/not-a-fixture', PORT: '4000',
  }, '/tmp/isolated');
  assert.deepEqual(env, { PATH: '/bin', CI: 'true', FARMPRO_DATA_DIR: '/tmp/isolated' });
});
