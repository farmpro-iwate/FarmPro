import type { FarmProPlanId } from './policy';

/**
 * QR管理 is an independently purchased option, not a bundled plan feature.
 * No client-side flag may grant access without verified server entitlement.
 */
export const QR_ADDON_OFFER = Object.freeze({
  id: 'qr-management' as const,
  label: 'QR管理オプション',
  monthlyTaxIncluded: 880,
  yearlyTaxIncluded: 9680,
  currency: 'JPY' as const,
  monthlyPayment: 'card' as const,
  yearlyPayment: 'bank' as const,
  supportedPlans: ['standard', 'pro'] as const,
});

export type QrAddonBillingPeriod = 'monthly' | 'yearly';
export type QrAddonEntitlement = {
  status: 'active' | 'inactive';
  farmId: string;
  verifiedByServer: true;
};

export function isQrAddonPlanEligible(plan: FarmProPlanId): boolean {
  return plan === 'standard' || plan === 'pro';
}

export function qrAddonPrice(period: QrAddonBillingPeriod): number {
  return period === 'monthly'
    ? QR_ADDON_OFFER.monthlyTaxIncluded
    : QR_ADDON_OFFER.yearlyTaxIncluded;
}

/**
 * Fail closed: missing/untrusted/inactive entitlements never grant QR access.
 * Entitlement must match the signed-in farm and be verified by the server.
 */
export function canUseQrManagement(
  plan: FarmProPlanId,
  farmId: string,
  entitlement: QrAddonEntitlement | null | undefined,
): boolean {
  return isQrAddonPlanEligible(plan)
    && Boolean(farmId)
    && entitlement?.verifiedByServer === true
    && entitlement.status === 'active'
    && entitlement.farmId === farmId;
}
