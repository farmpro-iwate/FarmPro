import { findActiveUserById } from './authStore';
import type { QrCheckoutCandidate } from './qrStripeCheckoutCandidate';
import { QR_ADDON_JPY } from './qrCheckoutPreflight';
import { verifyQrSubscription, type VerifiedQrSubscription } from './qrStripeSubscriptionVerification';

/**
 * Read-only Stripe API preflight for a SIGNED webhook candidate.
 *
 * Never creates a checkout, grants entitlement or writes FarmPro files.
 * Keep this separate from the existing Standard/Pro billing pipeline.
 */
type StripeTransport = typeof fetch;
const SUBSCRIPTION_ID = /^sub_[A-Za-z0-9]+$/;
const CHECKOUT_ID = /^cs_(?:test|live)_[A-Za-z0-9]+$/;
const KEY = /^(?:sk|rk)_(?:test|live)_[A-Za-z0-9]+$/;
const CUSTOMER_ID = /^cus_[A-Za-z0-9]+$/;
const MAX_BODY = 256 * 1024;

async function readStripeJson(url: string, key: string, transport: StripeTransport): Promise<unknown> {
  const response = await transport(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${key}` },
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok || response.redirected) throw new Error('QR_STRIPE_API_UNAVAILABLE');
  const body = await response.text();
  if (body.length > MAX_BODY) throw new Error('QR_STRIPE_API_RESPONSE_TOO_LARGE');
  try { return JSON.parse(body) as unknown; }
  catch { throw new Error('QR_STRIPE_API_INVALID_RESPONSE'); }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

export async function fetchVerifiedQrStripeSubscription(
  candidate: QrCheckoutCandidate,
  options: { key?: string; transport?: StripeTransport; nowSeconds?: number } = {},
): Promise<VerifiedQrSubscription | null> {
  if (!SUBSCRIPTION_ID.test(candidate.subscriptionId) ||
      !CHECKOUT_ID.test(candidate.checkoutSessionId) ||
      !/^price_[A-Za-z0-9]+$/.test(candidate.expectedPriceId)) return null;
  const key = options.key ?? process.env.STRIPE_SECRET_KEY?.trim() ??
    process.env.FARMPRO_STRIPE_SECRET_KEY?.trim() ?? '';
  if (!KEY.test(key) || key.includes('live_') !== candidate.livemode) return null;
  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(nowSeconds) || nowSeconds <= 0) return null;

  // The actual farm binding is checked against our server-side user ledger,
  // never trusted solely from Stripe checkout metadata.
  const user = await findActiveUserById(candidate.userId);
  if (!user || user.farmId !== candidate.farmId ||
      (user.plan !== 'standard' && user.plan !== 'pro') ||
      user.role !== 'owner') return null;

  const transport = options.transport ?? fetch;
  const session = record(await readStripeJson(
    `https://api.stripe.com/v1/checkout/sessions/${candidate.checkoutSessionId}`,
    key, transport,
  ));
  const customer = session?.customer;
  if (typeof customer !== 'string' || !CUSTOMER_ID.test(customer)) return null;
  const subscription = await readStripeJson(
    `https://api.stripe.com/v1/subscriptions/${candidate.subscriptionId}?expand%5B%5D=items.data.price`,
    key, transport,
  );
  return verifyQrSubscription(candidate, subscription, session, {
    customerId: customer,
    amountJpy: QR_ADDON_JPY[candidate.period],
    nowSeconds,
  });
}
