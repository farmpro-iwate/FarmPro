import { describe, expect, it } from 'vitest';
import { buildFarmProQrLabelUrl } from './qrLabelPayload';
import { createFarmProQrMatrix, qrMatrixToSvgPath } from './qrCodeMatrix';

const token = 'fpqr1_' + 'A'.repeat(43);

describe('offline QR label rendering', () => {
  it('creates a fixed 41x41 readable-format matrix with a quiet-zone SVG path', () => {
    const url = buildFarmProQrLabelUrl(token);
    const matrix = createFarmProQrMatrix(url);
    expect(matrix).toHaveLength(41);
    expect(matrix.every(row => row.length === 41 && row.every(v => typeof v === 'boolean'))).toBe(true);
    const svgPath = qrMatrixToSvgPath(matrix);
    expect(svgPath.startsWith('M')).toBe(true);
    expect(svgPath).toContain('h1v1h-1z');
    expect(createFarmProQrMatrix(url)).toEqual(matrix);
    expect(url).toBe('https://app.farmpro-app.jp/qr-management/scan?token=' + token);
    expect(url).not.toContain('さくら');
    expect(url).not.toContain('9001');
    expect(url).not.toContain('farm-a');
  });

  it('rejects oversized payloads instead of printing invalid QR images', () => {
    expect(() => createFarmProQrMatrix('X'.repeat(135))).toThrow('QR_PAYLOAD_TOO_LONG');
    expect(() => buildFarmProQrLabelUrl('TEMP-001')).toThrow('QR_TOKEN_INVALID');
    expect(() => buildFarmProQrLabelUrl('9001')).toThrow('QR_TOKEN_INVALID');
  });
});
