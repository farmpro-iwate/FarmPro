import { describe, expect, it } from 'vitest';
import { parseFarmProQrScan, qrScanRejection } from './qrScanPayload';

const origin = 'https://app.farmpro-app.jp';
const token = 'fpqr1_' + 'A'.repeat(43);

describe('untrusted FarmPro QR scan payload', () => {
  it('accepts only well-formed opaque tokens or an exact same-origin scan URL', () => {
    expect(parseFarmProQrScan(token, origin)).toBe(token);
    expect(parseFarmProQrScan(origin + '/qr-management/scan?token=' + token, origin)).toBe(token);
  });
  it('rejects tampering, leaked subject identifiers and external hosts', () => {
    for (const value of [
      '9001', 'TEMP-001', 'さくら',
      'fpqr1_123', '/qr-management/scan?token=' + token,
      'https://evil.example/qr-management/scan?token=' + token,
      'http://app.farmpro-app.jp/qr-management/scan?token=' + token,
      'https://app.farmpro-app.jp.evil.example/qr-management/scan?token=' + token,
      origin + '/qr-management/scan?token=' + token + '&kind=cattle',
      origin + '/qr-management/scan?token=' + token + '&token=' + token,
      origin + '/qr-management/scan?token=' + token + '#fragment',
      origin + '/qr-management/pens/123?token=' + token,
      origin + '/qr-management/scan?token=9001',
    ]) expect(parseFarmProQrScan(value, origin)).toBeNull();
  });
  it('rejects non-https or invalid configured origins', () => {
    expect(parseFarmProQrScan(origin + '/qr-management/scan?token=' + token, 'http://app.farmpro-app.jp')).toBeNull();
  });
});

it('identifies other-environment labels without relaxing same-origin validation',()=>{
  const other='https://some-other-farm.example/qr-management/scan?token='+token;
  expect(parseFarmProQrScan(other,origin)).toBeNull();
  expect(qrScanRejection(other,origin)).toBe('other-origin');
  expect(qrScanRejection(other+'&extra=1',origin)).toBe('not-farmpro');
});
