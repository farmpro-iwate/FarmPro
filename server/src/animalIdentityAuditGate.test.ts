import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canMountAnimalIdentityAudit } from './animalIdentityAuditGate';

test('identity audit is always unavailable in production even when explicitly flagged', () => {
  assert.equal(canMountAnimalIdentityAudit({
    NODE_ENV: 'production',
    FARMPRO_ENABLE_IDENTITY_AUDIT: 'true',
    FARMPRO_AUDIT_ISOLATED_PREVIEW: 'true',
  }), false);
});

test('identity audit defaults off in development and requires both explicit flags', () => {
  assert.equal(canMountAnimalIdentityAudit({ NODE_ENV: 'development' }), false);
  assert.equal(canMountAnimalIdentityAudit({
    NODE_ENV: 'development', FARMPRO_ENABLE_IDENTITY_AUDIT: 'true',
  }), false);
  assert.equal(canMountAnimalIdentityAudit({
    NODE_ENV: 'development', FARMPRO_AUDIT_ISOLATED_PREVIEW: 'true',
  }), false);
  assert.equal(canMountAnimalIdentityAudit({
    NODE_ENV: 'development', FARMPRO_ENABLE_IDENTITY_AUDIT: 'true',
    FARMPRO_AUDIT_ISOLATED_PREVIEW: 'true',
  }), true);
});
