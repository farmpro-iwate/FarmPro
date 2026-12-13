import { getAuthToken, getStoredAuthUser } from './authClient';
import type { QrServerAnimal } from '../utils/qrPenIdentity';

export type QrPenDetail = {
  pen: { id: string; name: string };
  animals: QrServerAnimal[];
  revision: number;
};

export async function fetchQrPenDetail(penId: string, signal?: AbortSignal): Promise<QrPenDetail> {
  const user = getStoredAuthUser();
  const token = getAuthToken();
  if (!user || !token || user.plan === 'free') throw new Error('QR管理にはStandardまたはProとQRオプションの契約が必要です。');
  if (!/^[0-9a-f-]{36}$/i.test(penId)) throw new Error('牛房の指定が不正です。');
  const response = await fetch(`/api/qr-management/pens/${encodeURIComponent(penId)}/animals`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
    signal,
  });
  if (!response.ok) {
    if (response.status === 403) throw new Error('QR管理オプションの有効契約が確認できません。');
    if (response.status === 404) throw new Error('指定された牛房が見つかりません。');
    throw new Error('牛房の個体一覧を取得できませんでした。');
  }
  const data = await response.json() as QrPenDetail;
  // Detect sign-out or farm switch during the request: never display stale farm data.
  const current = getStoredAuthUser();
  if (!current || current.id !== user.id || current.farmId !== user.farmId || getAuthToken() !== token) {
    throw new Error('ログイン先の農場が変わりました。画面を開き直してください。');
  }
  if (data.pen?.id !== penId || !Array.isArray(data.animals) || !Number.isSafeInteger(data.revision)) {
    throw new Error('牛房一覧の確認結果が一致しません。');
  }
  return data;
}
