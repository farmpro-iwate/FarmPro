import assert from 'node:assert/strict';
import test from 'node:test';
import { pushDiagnosticSnapshot, pushProviderKind, logPushDiagnostic } from './pushDeliveryDiagnostics';
const date = '2027-01-01';
const hash = 'a'.repeat(64);
const fixture = (outcomes: object) => ({ date, outcomes });
test('provider category does not expose target URL', () => {
  assert.equal(pushProviderKind('https://web.push.apple.com/QX9-private-path'), 'apple');
  assert.equal(pushProviderKind('https://fcm.googleapis.com/fcm/send/PRIVATE'), 'google');
  assert.equal(pushProviderKind('https://updates.push.services.mozilla.com/push/v1/PRIVATE'), 'mozilla');
  assert.equal(pushProviderKind('https://notify.windows.com/PRIVATE'), 'microsoft');
  assert.equal(pushProviderKind('https://push.apple.com.evil.example/PRIVATE'), 'unknown');
  assert.equal(pushProviderKind('http://web.push.apple.com/PRIVATE'), 'unknown');
});
test('provider acceptance and worker shown are independent', () => {
  const result = pushDiagnosticSnapshot(fixture({
    a: { providerKind: 'apple', status: 'provider_accepted', receiptHash: hash, reservationsRecorded: 1, worker: { status: 'shown' } },
    b: { providerKind: 'apple', status: 'provider_accepted', receiptHash: hash, reservationsRecorded: 1 },
    c: { providerKind: 'google', status: 'provider_rejected', receiptHash: hash, reservationsRecorded: 1 },
  }))!;
  assert.equal(result.targetRows, 3);
  assert.equal(result.delivery.provider_accepted, 2);
  assert.equal(result.worker.shown, 1);
  assert.equal(result.worker.not_reported, 2);
  assert.equal(result.providers.apple.delivery.provider_accepted, 2);
  assert.equal(result.providers.apple.worker.not_reported, 1);
  assert.equal(result.providers.google.delivery.provider_rejected, 1);
});
test('repeated reservation represents possible attempts, not two recipients', () => {
  const result = pushDiagnosticSnapshot(fixture({ a: { providerKind: 'apple', status: 'provider_accepted', reservationsRecorded: 2, receiptHash: hash } }))!;
  assert.equal(result.targetRows, 1);
  assert.equal(result.reservationsRecorded, 2);
  assert.equal(result.delivery.provider_accepted, 1);
});
test('worker early receipt with reservation does not pretend provider accepted', () => {
  const result = pushDiagnosticSnapshot(fixture({ a: { status: 'reserved', receiptHash: hash, worker: { status: 'shown' } } }))!;
  assert.equal(result.delivery.reserved, 1);
  assert.equal(result.delivery.provider_accepted, 0);
  assert.equal(result.worker.shown, 1);
});
test('all explicit worker failures remain separate from missing report', () => {
  const statuses = ['expired', 'binding_mismatch', 'control_unavailable', 'show_failed'] as const;
  const result = pushDiagnosticSnapshot(fixture(Object.fromEntries(statuses.map(status => [status, { receiptHash: hash, worker: { status }, status: 'provider_accepted' }]))))!;
  for (const status of statuses) assert.equal(result.worker[status], 1);
  assert.equal(result.worker.not_reported, 0);
});
test('legacy data is not labelled as a receipt failure or Apple', () => {
  const result = pushDiagnosticSnapshot(fixture({ a: { status: 'provider_accepted', at: 'old' } }))!;
  assert.equal(result.worker.receipt_not_enabled, 1);
  assert.equal(result.worker.not_reported, 0);
  assert.equal(result.reservationCountUnknown, 1);
  assert.equal(result.providers.unknown.targetRows, 1);
});
test('malformed values are not leaked or treated as successful', () => {
  const value = fixture({ PRIVATE_ID: { status: 'PRIVATE_DATA', providerKind: 'PRIVATE_FARM', receiptHash: 'PRIVATE_TOKEN', worker: { status: 'PRIVATE_RESULT' }, endpoint: 'PRIVATE_URL' } });
  const before = JSON.stringify(value);
  const result = pushDiagnosticSnapshot(value)!;
  assert.equal(result.delivery.unknown, 1);
  assert.equal(result.worker.unknown, 1);
  assert.equal(result.providers.unknown.targetRows, 1);
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
  assert.equal(JSON.stringify(value), before);
  assert.equal(pushDiagnosticSnapshot({ date: 'PRIVATE', outcomes: {} }), null);
  assert.equal(pushDiagnosticSnapshot({ date, outcomes: [] }), null);
});
test('log does not leak token, key, endpoint, account or alert and failure is harmless', () => {
  const original = console.info;
  const logs: unknown[][] = [];
  const value = fixture({ PRIVATE_FARM: { providerKind: 'apple', status: 'provider_accepted', receiptHash: hash, endpoint: 'SECRET_URL', body: 'SECRET_ALERT', userId: 'SECRET_ACCOUNT' } });
  try {
    console.info = (...args: unknown[]) => { logs.push(args); };
    logPushDiagnostic(value);
    const output = JSON.stringify(logs);
    assert.match(output, /PUSH_DEVICE_DIAGNOSTIC/);
    for (const secret of ['PRIVATE_FARM', hash, 'SECRET_URL', 'SECRET_ALERT', 'SECRET_ACCOUNT']) assert(!output.includes(secret));
    console.info = () => { throw Error('logger unavailable'); };
    assert.doesNotThrow(() => logPushDiagnostic(value));
  } finally { console.info = original; }
});
