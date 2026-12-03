/**
 * Issue #947: never expose identity exports on the production server.
 * Development and isolated previews are opt-in only, with two explicit flags.
 */
export function canMountAnimalIdentityAudit(env: {
  NODE_ENV?: string;
  FARMPRO_ENABLE_IDENTITY_AUDIT?: string;
  FARMPRO_AUDIT_ISOLATED_PREVIEW?: string;
}): boolean {
  return env.NODE_ENV !== 'production' &&
    env.FARMPRO_ENABLE_IDENTITY_AUDIT === 'true' &&
    env.FARMPRO_AUDIT_ISOLATED_PREVIEW === 'true';
}
