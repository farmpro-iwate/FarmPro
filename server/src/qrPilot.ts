import type { AuthUser } from './authStore';
import { currentFarmId } from './farmContext';

/** Trial only: no contract creation, no Stripe calls; fail closed by default. */
export function allowsQrPilot(actor: AuthUser | undefined, farmId = currentFarmId(),
  env = process.env, now = Date.now()): boolean {
  const expires = Date.parse(env.FARMPRO_QR_PILOT_UNTIL || '');
  return Boolean(actor?.active && actor.role === 'owner' &&
    (actor.plan === 'standard' || actor.plan === 'pro') &&
    farmId && farmId === actor.farmId && farmId === env.FARMPRO_QR_PILOT_FARM_ID &&
    Number.isFinite(expires) && now < expires);
}
