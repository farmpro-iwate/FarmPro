import { describe, expect, it } from 'vitest';
import { calfIdentityConflict, hasLegacyCalfIdentityHint } from './calfSyncIdentityGuard';

describe('Issue #947 conservative calf cloud identity evidence', () => {
  it('never approves conflicting identification numbers even when tags match', () => {
    const local = { calfNumber: '6967', identificationNumber: '0001' };
    const cloud = { calfNumber: '6967', identificationNumber: '0002' };
    expect(hasLegacyCalfIdentityHint(local, cloud)).toBe(true);
    expect(calfIdentityConflict(local, cloud)).toBe(true);
  });
  it('detects mismatched birth or calving information for same stable key', () => {
    expect(calfIdentityConflict(
      { calfNumber: '6967', birthday: '2026-01-01' },
      { calfNumber: '6967', birthday: '2026-02-01' },
    )).toBe(true);
    expect(calfIdentityConflict(
      { calvingId: 'birth-a' }, { calvingId: 'birth-b' },
    )).toBe(true);
  });
  it('does not equate provisional TEMP tags to formal numbers', () => {
    expect(hasLegacyCalfIdentityHint(
      { calfNumber: 'TEMP-1111' }, { calfNumber: '6967' },
    )).toBe(false);
    expect(calfIdentityConflict(
      { calfNumber: 'TEMP-1111' }, { calfNumber: '6967' },
    )).toBe(false);
  });
  it('treats same formal number as a hint, never a unique-ID proof', () => {
    expect(hasLegacyCalfIdentityHint(
      { calfNumber: '0067' }, { calfNumber: '0067' },
    )).toBe(true);
    expect(calfIdentityConflict(
      { calfNumber: '0067' }, { calfNumber: '0067' },
    )).toBe(false);
  });
  it('does not alter either record while inspecting identity', () => {
    const local = { calfNumber: '6967', identificationNumber: '0001' };
    const remote = { calfNumber: '1111', identificationNumber: '0001' };
    const before = JSON.stringify([local, remote]);
    expect(calfIdentityConflict(local, remote)).toBe(true);
    expect(JSON.stringify([local, remote])).toBe(before);
  });
});
