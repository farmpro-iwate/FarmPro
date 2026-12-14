import { findActiveUserById } from './authStore';
import type { QrLifecycleEventCandidate } from './qrStripeLifecycleCandidate';
import { verifyQrLifecycleSnapshot, type VerifiedQrLifecycleSnapshot } from './qrStripeLifecycleSnapshot';

/**
 * Stripe read-only preflight. Does not write QR contracts, activate paid
 * features, or acknowledge webhooks. Only callable from trusted server code.
 */
const KEY = /^(?:sk|rk)_(?:test|live)_[A-Za-z0-9]+$/;
const PRICE = /^price_[A-Za-z0-9]+$/;
const SUB = /^sub_[A-Za-z0-9]+$/;
const MAX_RESPONSE_CHARS = 256 * 1024;

export async function fetchVerifiedQrLifecycleSnapshot(
  candidate: QrLifecycleEventCandidate,
  options: {
    expectedMonthlyPriceId?: string;
    expectedYearlyPriceId?: string;
    key?: string;
    transport?: typeof fetch;
    nowSeconds?: number;
  } = {},
): Promise<VerifiedQrLifecycleSnapshot | null> {
  const priceId = candidate.period === 'monthly'
    ? options.expectedMonthlyPriceId ?? process.env.FARMPRO_QR_STRIPE_MONTHLY_PRICE_ID
    : options.expectedYearlyPriceId ?? process.env.FARMPRO_QR_STRIPE_YEARLY_PRICE_ID;
  const key = options.key ?? process.env.STRIPE_SECRET_KEY?.trim() ??
    process.env.FARMPRO_STRIPE_SECRET_KEY?.trim() ?? '';
  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (!priceId || !PRICE.test(priceId) || !KEY.test(key) ||
      key.includes('_live_') !== candidate.livemode ||
      !SUB.test(candidate.subscriptionId) ||
      !Number.isSafeInteger(nowSeconds) || nowSeconds <= 0) return null;
  const owner = await findActiveUserById(candidate.userId);
  if (!owner || !owner.active || owner.id !== candidate.userId ||
      owner.farmId !== candidate.farmId || owner.role !== 'owner' ||
      (owner.plan !== 'standard' && owner.plan !== 'pro')) return null;

  const response = await (options.transport ?? fetch)(
    `https://api.stripe.com/v1/subscriptions/${candidate.subscriptionId}?expand%5B%5D=items.data.price`,
    {
      method: 'GET', headers: { Authorization: `Bearer ${key}` },
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12000),
    },
  );
  if (!response.ok || response.redirected) throw new Error('QR_STRIPE_LIFECYCLE_API_UNAVAILABLE');
  const raw = await response.text();
  if (raw.length > MAX_RESPONSE_CHARS) throw new Error('QR_STRIPE_LIFECYCLE_RESPONSE_TOO_LARGE');
  let subscription: unknown;
  try { subscription = JSON.parse(raw) as unknown; }
  catch { throw new Error('QR_STRIPE_LIFECYCLE_INVALID_JSON'); }
  return verifyQrLifecycleSnapshot(candidate, subscription, {
    expectedPriceId: priceId, nowSeconds, owner,
  });
}
