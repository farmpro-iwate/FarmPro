import assert from 'node:assert/strict';
import test from 'node:test';
import { qrCheckoutPreflight, QR_ADDON_JPY, configuredQrPriceId } from './qrCheckoutPreflight';

test('QR checkout remains unavailable even for an eligible owner', () => {
  assert.deepEqual(qrCheckoutPreflight({ plan: 'standard', role: 'owner' }, 'monthly'), {
    available: false, code: 'QR_CHECKOUT_NOT_LIVE',
    period: 'monthly', paymentMethod: 'card', displayedAmountJpy: 880,
  });
  assert.deepEqual(qrCheckoutPreflight({ plan: 'pro', role: 'owner' }, 'yearly'), {
    available: false, code: 'QR_BANK_TRANSFER_REQUIRED',
    period: 'yearly', paymentMethod: 'bank', displayedAmountJpy: 9680,
  });
  assert.deepEqual(QR_ADDON_JPY, { monthly: 880, yearly: 9680 });
});

test('Free plan, members and arbitrary billing periods do not get a checkout session', () => {
  assert.equal(qrCheckoutPreflight({ plan: 'free', role: 'owner' }, 'monthly').code, 'QR_PLAN_REQUIRED');
  assert.equal(qrCheckoutPreflight({ plan: 'standard', role: 'member' }, 'monthly').code, 'QR_OWNER_REQUIRED');
  assert.equal(qrCheckoutPreflight({ plan: 'pro', role: 'owner' }, 'weekly').code, 'QR_INVALID_PERIOD');
});

test('configured price identifiers require strict Stripe price IDs', () => {
  const old = process.env.FARMPRO_QR_STRIPE_MONTHLY_PRICE_ID;
  try {
    process.env.FARMPRO_QR_STRIPE_MONTHLY_PRICE_ID = 'https://example.com/price';
    assert.equal(configuredQrPriceId('monthly'), null);
    process.env.FARMPRO_QR_STRIPE_MONTHLY_PRICE_ID = 'price_QRMonthly123';
    assert.equal(configuredQrPriceId('monthly'), 'price_QRMonthly123');
  } finally {
    if (old === undefined) delete process.env.FARMPRO_QR_STRIPE_MONTHLY_PRICE_ID;
    else process.env.FARMPRO_QR_STRIPE_MONTHLY_PRICE_ID = old;
  }
});


test('yearly card checkout is disabled even if an old annual Stripe price is configured',()=>{
 const old=process.env.FARMPRO_QR_STRIPE_YEARLY_PRICE_ID;
 try {process.env.FARMPRO_QR_STRIPE_YEARLY_PRICE_ID='price_QrYear123';assert.equal(configuredQrPriceId('yearly'),null);}
 finally {if(old===undefined)delete process.env.FARMPRO_QR_STRIPE_YEARLY_PRICE_ID;else process.env.FARMPRO_QR_STRIPE_YEARLY_PRICE_ID=old;}
});
