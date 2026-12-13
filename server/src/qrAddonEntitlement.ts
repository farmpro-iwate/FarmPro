import type { AuthUser } from './authStore';
import { readJson } from './jsonStore';

/**
 * Farm-scoped, server-only entitlement ledger. The client has no write route.
 * Provisioning will be implemented in a separately verified billing webhook.
 * An absent or malformed ledger fails closed.
 */
export type QrAddonContract = {
  version: 1;
  farmId: string;
  status: 'active' | 'inactive';
  paymentSource: 'stripe' | 'bank-confirmed';
  providerContractId: string;
  expiresAt: string;
};

const FILE = 'qr-addon-contract.json';

export function isActiveQrAddonContract(
  user: Pick<AuthUser, 'farmId' | 'plan'>,
  contract: unknown,
  now = new Date(),
): contract is QrAddonContract {
  if (user.plan !== 'standard' && user.plan !== 'pro') return false;
  if (!contract || Array.isArray(contract) || typeof contract !== 'object') return false;
  const c = contract as Partial<QrAddonContract>;
  return c.version === 1 &&
    c.farmId === user.farmId &&
    c.status === 'active' &&
    (c.paymentSource === 'stripe' || c.paymentSource === 'bank-confirmed') &&
    typeof c.providerContractId === 'string' && c.providerContractId.trim().length > 0 &&
    typeof c.expiresAt === 'string' &&
    Number.isFinite(Date.parse(c.expiresAt)) &&
    Date.parse(c.expiresAt) > now.getTime();
}

export async function hasActiveQrAddon(user: Pick<AuthUser, 'farmId' | 'plan'>): Promise<boolean> {
  if (user.plan === 'free') return false;
  try {
    const stored = await readJson<unknown>(FILE, null);
    return isActiveQrAddonContract(user, stored);
  } catch {
    // I/O errors and missing data must not grant a paid feature.
    return false;
  }
}
