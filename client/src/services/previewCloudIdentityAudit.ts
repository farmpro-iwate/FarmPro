import { getAuthToken, getStoredAuthUser } from './authClient';
import { parseCloudCalfIdentityAudit } from './threeWayCalfUidAuditBridge';

/**
 * Explicit preview-only read. Never called on startup or by ordinary sync.
 * The server derives farm identity from the authenticated session, not URL
 * parameters, and refuses this route in production.
 */
export async function fetchPreviewCloudIdentityAudit(approved: true) {
  if (approved !== true) throw new Error('診断データの取得には明示的な操作が必要です。');
  const user = getStoredAuthUser();
  const token = getAuthToken();
  if (!token || !user?.active || !user.farmId) throw new Error('農場のログイン情報を確認できません。');
  const farmId = user.farmId;
  const response = await fetch('/api/diagnostics/animal-identities/identity-only', {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('安全なクラウド診断情報を取得できませんでした。');
  const body = await response.text();
  const now = getStoredAuthUser();
  if (now?.farmId !== farmId || getAuthToken() !== token)
    throw new Error('ログイン農場が切り替わったため診断を中止しました。');
  const audit = parseCloudCalfIdentityAudit(body);
  // Do not trust a successful HTTP response alone: enforce that the payload's
  // authenticated farm identity is the same as the initiating session.
  if (audit.farmId !== farmId)
    throw new Error('クラウド診断の農場IDがログイン中の農場と一致しません。取得を中止しました。');
  return audit;
}
