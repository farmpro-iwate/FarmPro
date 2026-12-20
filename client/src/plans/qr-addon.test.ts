import { describe, expect, it } from 'vitest';
import { canUseQrManagement, isQrAddonPlanEligible, qrAddonPrice, QR_ADDON_OFFER } from './qr-addon';

describe('QR management paid addon policy', () => {
  it('keeps the agreed price independently of main subscription', () => {
    expect(qrAddonPrice('monthly')).toBe(880);
    expect(qrAddonPrice('yearly')).toBe(9680);
    expect(QR_ADDON_OFFER.supportedPlans).toEqual(['standard', 'pro']);
    expect(QR_ADDON_OFFER.monthlyPayment).toBe('card');
    expect(QR_ADDON_OFFER.yearlyPayment).toBe('bank');
  });
  it('never grants a Free user QR access', () => {
    expect(isQrAddonPlanEligible('free')).toBe(false);
    expect(canUseQrManagement('free', 'farm-a', { status: 'active', farmId: 'farm-a', verifiedByServer: true })).toBe(false);
  });
  it('permits Standard and Pro with an active same-farm server entitlement only', () => {
    const granted = { status: 'active' as const, farmId: 'farm-a', verifiedByServer: true as const };
    expect(canUseQrManagement('standard', 'farm-a', granted)).toBe(true);
    expect(canUseQrManagement('pro', 'farm-a', granted)).toBe(true);
    expect(canUseQrManagement('standard', 'farm-b', granted)).toBe(false);
    expect(canUseQrManagement('standard', '', granted)).toBe(false);
    expect(canUseQrManagement('standard', 'farm-a', null)).toBe(false);
    expect(canUseQrManagement('standard', 'farm-a', { ...granted, status: 'inactive' })).toBe(false);
    expect(canUseQrManagement('standard', 'farm-a', { ...granted, verifiedByServer: false } as any)).toBe(false);
  });
});
