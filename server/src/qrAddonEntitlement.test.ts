import assert from 'node:assert/strict';
import test from 'node:test';
import { isActiveQrAddonContract } from './qrAddonEntitlement';

const user = { farmId: 'farm-a', plan: 'standard' as const };
const valid = {
  version: 1 as const, farmId: 'farm-a', status: 'active' as const,
  paymentSource: 'stripe' as const, providerContractId: 'sub_qr_fixture',
  expiresAt: '2027-01-13T00:00:00.000Z',
};
const now = new Date('2026-12-13T03:00:00.000Z');

test('only an active server contract for the same farm and paid base plan grants QR access', () => {
  assert.equal(isActiveQrAddonContract(user, valid, now), true);
  assert.equal(isActiveQrAddonContract({ ...user, plan: 'free' }, valid, now), false);
  assert.equal(isActiveQrAddonContract({ ...user, farmId: 'farm-b' }, valid, now), false);
  assert.equal(isActiveQrAddonContract(user, { ...valid, status: 'inactive' }, now), false);
  assert.equal(isActiveQrAddonContract(user, { ...valid, expiresAt: '2026-12-13T03:00:00.000Z' }, now), false);
  assert.equal(isActiveQrAddonContract(user, { ...valid, providerContractId: '' }, now), false);
  assert.equal(isActiveQrAddonContract(user, { ...valid, paymentSource: 'fake' }, now), false);
  assert.equal(isActiveQrAddonContract(user, null, now), false);
});
