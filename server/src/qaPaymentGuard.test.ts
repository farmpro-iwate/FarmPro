import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { shouldBlockQaBillingRequest as block } from './qaPaymentGuard';

describe('local QA billing guard', () => {
  it('blocks Stripe and bank application writes on QA', () => {
    assert.equal(block(true, '/api/stripe/webhook', 'POST'), true);
    assert.equal(block(true, '/api/billing/portal', 'POST'), true);
    assert.equal(block(true, '/api/bank-transfer-applications', 'POST'), true);
    assert.equal(block(true, '/api/bank-transfer-applications/123/activate', 'POST'), true);
  });
  it('allows local cattle endpoints and safe reads', () => {
    assert.equal(block(true, '/api/cattle', 'POST'), false);
    assert.equal(block(true, '/api/bank-transfer-applications', 'GET'), false);
    assert.equal(block(true, '/api/health', 'GET'), false);
  });
  it('has no impact when QA is disabled', () => {
    assert.equal(block(false, '/api/stripe/webhook', 'POST'), false);
    assert.equal(block(false, '/api/bank-transfer-applications', 'POST'), false);
  });
});
