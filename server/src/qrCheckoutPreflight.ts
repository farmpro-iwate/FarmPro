import type { AuthUser } from './authStore';

/** QR checkout is unavailable until verified webhook fulfillment is shipped. */
export type QrCheckoutPeriod = 'monthly' | 'yearly';
export const QR_ADDON_JPY = { monthly: 880, yearly: 9680 } as const;
const PRICE_ID = /^price_[A-Za-z0-9]+$/;

export type QrCheckoutReadiness = {
  available: false;
  code: 'QR_CHECKOUT_NOT_LIVE' | 'QR_BANK_TRANSFER_REQUIRED' | 'QR_PLAN_REQUIRED' | 'QR_OWNER_REQUIRED' | 'QR_INVALID_PERIOD';
  period?: QrCheckoutPeriod;
  paymentMethod?: 'card' | 'bank';
  displayedAmountJpy?: number;
};

export function qrCheckoutPreflight(
  user: Pick<AuthUser, 'plan' | 'role'>,
  requestedPeriod: unknown,
): QrCheckoutReadiness {
  if (user.plan !== 'standard' && user.plan !== 'pro') {
    return { available: false, code: 'QR_PLAN_REQUIRED' };
  }
  if (user.role !== 'owner') {
    return { available: false, code: 'QR_OWNER_REQUIRED' };
  }
  if (requestedPeriod !== 'monthly' && requestedPeriod !== 'yearly') {
    return { available: false, code: 'QR_INVALID_PERIOD' };
  }
  return {
    available: false, code: requestedPeriod === 'monthly' ? 'QR_CHECKOUT_NOT_LIVE' : 'QR_BANK_TRANSFER_REQUIRED',
    period: requestedPeriod,
    paymentMethod: requestedPeriod === 'monthly' ? 'card' : 'bank',
    displayedAmountJpy: QR_ADDON_JPY[requestedPeriod],
  };
}

/** Only usable once independently verified fulfillment and expiration are live. */
export function configuredQrPriceId(period: QrCheckoutPeriod): string | null {
  // In the selected launch offering, yearly payment is exclusively bank transfer.
  if (period !== 'monthly') return null;
  const configured = process.env.FARMPRO_QR_STRIPE_MONTHLY_PRICE_ID?.trim();
  return configured && PRICE_ID.test(configured) ? configured : null;
}
