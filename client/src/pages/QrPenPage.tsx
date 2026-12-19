import { useEffect, useState } from 'react';
import { Alert, Button, CircularProgress, Stack, Typography } from '@mui/material';
import { Link as RouterLink, useParams } from 'react-router-dom';
import { QrPenAnimalSelector, type QrPenAnimal } from '../components/QrPenAnimalSelector';
import { getAuthToken, getStoredAuthUser } from '../services/authClient';
import { getAllRecords } from '../storage/repository';
import type { StoredRecord } from '../storage/types';
import type { Cattle } from '../types/cattle';
import type { Calf } from '../types/calf';
import { resolveQrPenAnimalsForDevice, type QrServerAnimal } from '../utils/qrPenIdentity';

type PenResponse = {
  pen: { id: string; name: string };
  animals: QrServerAnimal[];
  revision: number;
  unavailableCount?: number;
};

/**
 * Read-only QR pen member screen. The server authorizes the QR subscription,
 * pen membership and farm before responding. This screen never guesses a
 * local animal by a potentially conflicting server database ID.
 */
export function QrPenPage() {
  const { penId = '' } = useParams<{ penId: string }>();
  const [data, setData] = useState<{ name: string; animals: QrPenAnimal[]; unavailableCount: number } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const token = getAuthToken();
    const actor = getStoredAuthUser();
    setData(null);
    setBusy(true);
    setError('');

    async function load() {
      if (!token || !actor || !penId) throw new Error('ログインと牛房情報を確認してください。');
      const response = await fetch(`/api/qr-management/pens/${encodeURIComponent(penId)}/animals`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
        redirect: 'error',
      });
      if (!response.ok) {
        if (response.status === 403) throw new Error('QR管理オプションの有効契約が確認できません。');
        if (response.status === 404) throw new Error('該当する牛房が見つかりません。');
        throw new Error('牛房情報を取得できませんでした。');
      }
      const result = await response.json() as PenResponse;
      if (!result || !result.pen || result.pen.id !== penId || !Array.isArray(result.animals)) {
        throw new Error('牛房情報の確認結果が一致しません。');
      }
      const [cattle, calves] = await Promise.all([
        getAllRecords<Cattle & StoredRecord>('cattle'), getAllRecords<Calf & StoredRecord>('calves'),
      ]);
      if (cancelled) return;
      // A logout or account/farm switch during the request must not show stale animals.
      const current = getStoredAuthUser();
      if (getAuthToken() !== token || current?.id !== actor.id || current?.farmId !== actor.farmId) {
        throw new Error('ログイン先の農場が変わりました。画面を開き直してください。');
      }
      const matched = resolveQrPenAnimalsForDevice(result.animals, cattle.filter(row => !row.deletedAt), calves.filter(row => !row.deletedAt));
      const serverUnavailable = Number.isSafeInteger(result.unavailableCount) && (result.unavailableCount ?? 0) > 0 ? result.unavailableCount! : 0;
      setData({ name: result.pen.name, animals: matched.animals, unavailableCount: matched.unavailableCount + serverUnavailable });
    }

    void load().catch(cause => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : '牛房情報を取得できませんでした。');
    }).finally(() => { if (!cancelled) setBusy(false); });
    return () => { cancelled = true; };
  }, [penId]);

  return (
    <Stack spacing={2} sx={{ width: '100%', maxWidth: 860, mx: 'auto' }}>
      <Typography variant="h5" fontWeight={900}>QR牛房管理</Typography>
      {busy && <Stack direction="row" alignItems="center" spacing={1}><CircularProgress size={22} /><Typography>牛房情報を確認中</Typography></Stack>}
      {error && <Alert severity="warning">{error}</Alert>}
      {data && !busy && !error && (
        <>
          {data.unavailableCount > 0 && (
            <Alert severity="warning">
              {data.unavailableCount}件は個体の照合または管理状態を確認できないため表示していません。
              異なる牛のカルテを開くことを防ぐため、個体情報と同期状態をご確認ください。
            </Alert>
          )}
          <QrPenAnimalSelector penName={data.name} animals={data.animals} />
        </>
      )}
      <Button component={RouterLink} to="/qr-management" variant="outlined">牛房管理へ戻る</Button>
      <Button component={RouterLink} to="/" variant="outlined">ホームへ戻る</Button>
    </Stack>
  );
}

export default QrPenPage;
