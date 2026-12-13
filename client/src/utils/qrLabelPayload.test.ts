import { describe, expect, it } from 'vitest';
import { buildFarmProQrLabelUrl, FARMPRO_QR_PRINT_ORIGIN } from './qrLabelPayload';
const token = 'fpqr1_' + 'A'.repeat(43);

describe('QR print label URL', () => {
  it('encodes only an opaque token in the official scan URL', () => {
    const url = new URL(buildFarmProQrLabelUrl(token));
    expect(url.origin).toBe(FARMPRO_QR_PRINT_ORIGIN);
    expect(url.pathname).toBe('/qr-management/scan');
    expect([...url.searchParams.keys()]).toEqual(['token']);
    expect(url.searchParams.get('token')).toBe(token);
    expect(url.href).not.toContain('9001');
    expect(url.href).not.toContain('farm-');
  });
  it('does not accept animal identifiers, temporary tags, malformed tokens, or a full URL', () => {
    for (const bad of ['9001', 'TEMP-001', '', 'fpqr1_abc',
      'https://attacker.example/?token=' + token, token + '?name=さくら']) {
      expect(() => buildFarmProQrLabelUrl(bad)).toThrow('QR_TOKEN_INVALID');
    }
  });
});
