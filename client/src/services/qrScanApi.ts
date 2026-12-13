import { getAuthToken, getStoredAuthUser } from './authClient';
import { parseFarmProQrScan } from '../utils/qrScanPayload';

export type QrScanResult =
  | { kind: 'pen'; penId: string }
  | { kind: 'cattle' | 'calf'; animal: {
      earTag: string; identificationNumber?: string;
      name: string; birthday: string; sex: string;
    } };

/** Resolve is read-only and must be authorized by the server, not the QR itself. */
export async function resolveQrScan(payload: string, signal?: AbortSignal): Promise<QrScanResult> {
  const origin = window.location.origin;
  const qrToken = parseFarmProQrScan(payload, origin);
  if (!qrToken) throw new Error('Farm Proの有効なQRコードではありません。');
  const token = getAuthToken();
  const actor = getStoredAuthUser();
  if (!token || !actor) throw new Error('ログインが必要です。');
  if (actor.plan === 'free') throw new Error('QR管理はStandard・Proの追加契約機能です。');
  const response = await fetch('/api/qr-management/resolve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ token: qrToken }),
    cache: 'no-store',
    redirect: 'error',
    signal,
  });
  const current = getStoredAuthUser();
  if (getAuthToken() !== token || current?.id !== actor.id || current?.farmId !== actor.farmId) {
    throw new Error('ログイン先の農場が変わりました。画面を開き直してください。');
  }
  if (!response.ok) {
    if (response.status === 403) throw new Error('QR管理オプションの契約が確認できません。');
    if (response.status === 404) throw new Error('このQRコードは無効か、現在の農場では使用できません。');
    throw new Error('QRコードを確認できませんでした。');
  }
  const result = await response.json() as QrScanResult;
  if (result.kind === 'pen') {
    if (typeof result.penId !== 'string' || !/^[0-9a-f-]{36}$/i.test(result.penId)) {
      throw new Error('牛房情報が正しくありません。');
    }
    return result;
  }
  if ((result.kind !== 'cattle' && result.kind !== 'calf') ||
      !result.animal || typeof result.animal.name !== 'string' ||
      typeof result.animal.birthday !== 'string' ||
      typeof result.animal.earTag !== 'string' ||
      (result.animal.identificationNumber !== undefined && typeof result.animal.identificationNumber !== 'string')) {
    throw new Error('個体情報が正しくありません。');
  }
  return result;
}
