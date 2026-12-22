import assert from 'node:assert/strict';
import test from 'node:test';
import { isAllowedWebPushEndpoint } from './pushEndpointPolicy';

test('Only verified provider endpoint forms are accepted', () => {
  for (const endpoint of [
    'https://fcm.googleapis.com/fcm/send/fixture:opaque-token',
    'https://fcm.googleapis.com:443/fcm/send/fixture',
    'https://updates.push.services.mozilla.com/push/v1/fixture',
    'https://web.push.apple.com/Qfixture',
    'https://region.web.push.apple.com/Qfixture',
    'https://wns2-par02p.notify.windows.com/w/?token=fixture',
    'https://notify.windows.com/w/?token=fixture',
  ]) assert.equal(isAllowedWebPushEndpoint(endpoint), true, endpoint);
});

test('Private destinations, deceptive names, ambiguous URLs and unrelated provider paths fail closed', () => {
  for (const endpoint of [
    null, {}, '', 'http://fcm.googleapis.com/fcm/send/fixture',
    'https://example.invalid/push/fixture', 'https://localhost/push',
    'https://127.0.0.1/push', 'https://[::1]/push',
    'https://169.254.169.254/push', 'https://2130706433/push',
    'https://fcm.googleapis.com.attacker.invalid/fcm/send/fixture',
    'https://evilpush.apple.com/push', 'https://push.apple.com.attacker.invalid/push',
    'https://evilnotify.windows.com/push', 'https://notify.windows.com.attacker.invalid/push',
    'https://fcm.googleapis.com@localhost/push',
    'https://user@fcm.googleapis.com/fcm/send/fixture',
    'https://fcm.googleapis.com:8443/fcm/send/fixture',
    'https://fcm.googleapis.com./fcm/send/fixture',
    'https://%66cm.googleapis.com/fcm/send/fixture',
    'https://fcm.googleapis.com\\@localhost/push',
    'https://fcm.googleapis.com/fcm/send/fixture#fragment',
    'https://fcm.googleapis.com/fcm/send/fixture\n',
    ' https://fcm.googleapis.com/fcm/send/fixture',
    'https://fcm.googleapis.com/v1/projects/fixture/messages:send',
    'https://fcm.googleapis.com/fcm/send/',
    'https://fcm.googleapis.com/other/../fcm/send/fixture',
    'https://updates.push.services.mozilla.com/health',
    'https://web.push.apple.com/',
    'https://bad..push.apple.com/fixture',
    'https://-bad.push.apple.com/fixture',
    'https://fcm.googleapis.com/fcm/send/' + 'a'.repeat(4096),
  ]) assert.equal(isAllowedWebPushEndpoint(endpoint), false, String(endpoint));
});
