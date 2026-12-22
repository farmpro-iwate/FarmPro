// A push subscription is browser-supplied input, not a trusted outbound URL.
// Keep the allowlist closed. Do not add a generic HTTPS or arbitrary-domain fallback.
// Provider references:
// https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers
// https://developer.chrome.com/blog/push-notifications-on-the-open-web
// https://blog.mozilla.org/services/2016/08/23/sending-VAPID-identified-WebPush-notifications-via-mozillas-push-service/
// https://learn.microsoft.com/en-us/windows/apps/develop/notifications/push-notifications/wns-overview

export function isAllowedWebPushEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 4096 || !/^[\x21-\x7e]+$/.test(value) ||
    /[\\#]/.test(value)) return false;
  // Reject credentials, encoded hostnames, IP literals, non-standard ports,
  // alternate URL spellings and ambiguous authority before either URL parser.
  const authority = /^https:\/\/([a-z0-9.-]+)(?::443)?\//i.exec(value);
  if (!authority || !value.startsWith('https://')) return false;
  const host = authority[1].toLowerCase();
  if (host.length > 253 || !host.split('.').every(label =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return false;
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  const rawPath = value.slice(authority[0].length - 1).split('?')[0];
  if (url.pathname !== rawPath) return false;
  if (url.protocol !== 'https:' || url.hostname !== host || url.port ||
      url.username || url.password || url.hash || url.pathname.length <= 1) return false;
  if (host === 'fcm.googleapis.com') return /^\/fcm\/send\/[^/]+$/.test(url.pathname);
  if (host === 'updates.push.services.mozilla.com') return /^\/push\/v1\/[^/]+$/.test(url.pathname);
  if (host.endsWith('.push.apple.com')) return true;
  return host === 'notify.windows.com' || host.endsWith('.notify.windows.com');
}
