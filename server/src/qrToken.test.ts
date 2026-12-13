import assert from 'node:assert/strict';
import test from 'node:test';
import { createQrToken, digestQrToken, isQrToken, resolveQrToken } from './qrToken';

test('QR tokens are opaque, unpredictable and do not expose farm or animal identity', () => {
  const a = createQrToken();
  const b = createQrToken();
  assert.equal(isQrToken(a), true);
  assert.notEqual(a, b);
  assert.equal(a.includes('farm-a'), false);
  assert.equal(a.includes('cow-100'), false);
  assert.equal(digestQrToken(a).length, 64);
  assert.notEqual(digestQrToken(a), a);
});

test('QR lookup resolves only for the authenticated farm, not another farm', () => {
  const token = createQrToken();
  const records = [{ farmId: 'farm-a', kind: 'cattle' as const, recordId: 'cow-100',
    tokenDigest: digestQrToken(token), createdAt: '2026-12-13T01:00:00.000Z' }];
  assert.deepEqual(resolveQrToken(token, records, 'farm-a'), {
    farmId: 'farm-a', kind: 'cattle', recordId: 'cow-100',
  });
  assert.equal(resolveQrToken(token, records, 'farm-b'), null);
  assert.equal(resolveQrToken(token, records, ''), null);
  assert.equal(resolveQrToken(createQrToken(), records, 'farm-a'), null);
});

test('a revoked token never resolves and malformed input is rejected', () => {
  const token = createQrToken();
  const records = [{ farmId: 'farm-a', kind: 'pen' as const, recordId: 'pen-7',
    tokenDigest: digestQrToken(token), createdAt: '2026-12-13T01:00:00.000Z',
    revokedAt: '2026-12-13T02:00:00.000Z' }];
  assert.equal(resolveQrToken(token, records, 'farm-a'), null);
  assert.equal(resolveQrToken('cow-100', records, 'farm-a'), null);
  assert.equal(resolveQrToken(null, records, 'farm-a'), null);
  assert.throws(() => digestQrToken('farm-a/cow-100'), /QR_TOKEN_INVALID/);
});
