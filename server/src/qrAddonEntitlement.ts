import type { AuthUser } from './authStore';
import fs from 'node:fs/promises';
import { currentFarmId } from './farmContext';
import { dataPath } from './jsonStore';
import { validStripeLedger } from './qrContractLedger';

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

/** Read only the exact farm's verified Stripe ledger; never initialize or migrate a file. */
export async function hasActiveQrAddon(
  user: Pick<AuthUser, 'id' | 'farmId' | 'plan' | 'role' | 'active'>,
  now = new Date(),
): Promise<boolean> {
  const farmId = currentFarmId();
  if (!user.active || user.role !== 'owner' || !farmId || user.farmId !== farmId ||
      (user.plan !== 'standard' && user.plan !== 'pro')) return false;
  try {
    const stored: unknown = JSON.parse(await fs.readFile(dataPath(FILE), 'utf8'));
    // Bank payment provisioning has not been implemented. Only a complete
    // independently verified Stripe lifecycle record may grant access.
    return validStripeLedger(stored, farmId) &&
      stored.qrLifecycle.userId === user.id &&
      isActiveQrAddonContract(user, stored, now);
  } catch {
    return false;
  }
}
