import type { AuthUser } from './authStore';
import { currentFarmId } from './farmContext';
import { allowsQrPilot } from './qrPilot';
import { hasActiveQrAddon } from './qrAddonEntitlement';
import { hasQrCardTestAccess, hasQrCardLiveAccess } from './qrStripeCardTest';

/** The owner-only pilot remains independent of paid rollout.
 * The paid access switch is OFF unless explicitly set to true after approval.
 * This is authorization only, not a payment or contract creation endpoint.
 */
export async function allowsQrManagement(
  actor: AuthUser | undefined,
  env = process.env,
  now = Date.now(),
): Promise<boolean> {
  const farmId = currentFarmId();
  if (allowsQrPilot(actor, farmId, env, now)) return true;
  if (!actor) return false;
  if (await hasQrCardTestAccess(actor,env,now)) return true;
  if (env.FARMPRO_QR_ADDON_ACCESS_ENABLED !== 'true') return false;
  if(await hasQrCardLiveAccess(actor,env,now))return true;
  return hasActiveQrAddon(actor, new Date(now));
}
