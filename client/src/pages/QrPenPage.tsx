import { useEffect, useRef, useState } from 'react';
import { Alert, Button, CircularProgress, Stack, Typography } from '@mui/material';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import { QrPenAnimalSelector, qrPenAnimalDetailPath, qrPenAnimalRecordPath, type QrPenAnimal } from '../components/QrPenAnimalSelector';
import { getAuthToken, getStoredAuthUser } from '../services/authClient';
import { fetchQrPenDetail } from '../services/qrPenApi';
import { isQrPenSessionCurrent, type QrPenSession } from '../services/qrPenManagementApi';
import { QrPenMoveDialog } from '../components/QrPenMoveDialog';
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
 * QR pen member screen. Reading requires no writes. The server authorizes the QR subscription,
 * pen membership and farm before responding. This screen never guesses a
 * local animal by a potentially conflicting server database ID.
 */
export function QrPenPage() {
  const { penId = '' } = useParams<{ penId: string }>();
  const navigate = useNavigate();
  const opening = useRef(false);
  const [openingAnimal,setOpeningAnimal] = useState(false);
  const [data, setData] = useState<{ penId: string; name: string; animals: QrPenAnimal[]; remote: QrServerAnimal[]; unavailableCount: number; session: QrPenSession } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [moveOpen,setMoveOpen] = useState(false);
  const [reload,setReload] = useState(0);
  const [notice,setNotice] = useState('');

  useEffect(() => {
    let cancelled = false;
    const token = getAuthToken();
    const actor = getStoredAuthUser();
    setData(null);
    setMoveOpen(false);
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
        if (response.status === 403) throw new Error('QR管理試用版の対象外です。');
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
      const matched = resolveQrPenAnimalsForDevice(result.animals, cattle, calves);
      const serverUnavailable = Number.isSafeInteger(result.unavailableCount) && (result.unavailableCount ?? 0) > 0 ? result.unavailableCount! : 0;
      const session: QrPenSession = {token,userId:actor.id,farmId:actor.farmId,plan:actor.plan,role:actor.role};
      if(!isQrPenSessionCurrent(session)) throw new Error('ログイン先の農場が変わりました。画面を開き直してください。');
      setData({ penId, name: result.pen.name, animals: matched.animals, remote: result.animals, unavailableCount: matched.unavailableCount + serverUnavailable, session });
    }

    void load().catch(cause => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : '牛房情報を取得できませんでした。');
    }).finally(() => { if (!cancelled) setBusy(false); });
    return () => { cancelled = true; };
  }, [penId,reload]);
  useEffect(()=>{setNotice('');},[penId]);
  useEffect(()=>{
    if(!data)return;
    const check=()=>{
      if(!isQrPenSessionCurrent(data.session)){
        setData(null);setMoveOpen(false);setNotice('');
        setError('ログイン先の農場が変わりました。画面を開き直してください。');
      }
    };
    window.addEventListener('storage',check);window.addEventListener('focus',check);
    return ()=>{window.removeEventListener('storage',check);window.removeEventListener('focus',check);};
  },[data]);

  async function openAnimal(row: QrPenAnimal, record: boolean) {
    if (!data || data.penId!==penId || !isQrPenSessionCurrent(data.session) || moveOpen || opening.current) return;
    opening.current = true; setOpeningAnimal(true); setError('');
    const token = getAuthToken(), actor = getStoredAuthUser();
    try {
      const current = await fetchQrPenDetail(penId);
      const [cattle,calves] = await Promise.all([getAllRecords<Cattle & StoredRecord>('cattle'),getAllRecords<Calf & StoredRecord>('calves')]);
      const original = data.remote.filter(r => r.kind === row.kind &&
        r.earTag === row.earTag && r.name === row.name && r.birthday === row.birthday && r.sex === row.sex);
      const exact = current.animals.filter(r=>original.length===1 && r.id===original[0].id && r.kind===original[0].kind && r.syncId===original[0].syncId);
      const matched = resolveQrPenAnimalsForDevice(exact,cattle,calves);
      const fresh = matched.animals[0], currentActor = getStoredAuthUser();
      if (!actor || !token || getAuthToken()!==token || currentActor?.id!==actor.id || currentActor.farmId!==actor.farmId ||
         matched.animals.length!==1 || matched.unavailableCount || !fresh || fresh.id!==row.id)
        throw new Error('個体または牛房が変わりました。もう一度QRを読み取ってください。');
      navigate(record ? qrPenAnimalRecordPath(fresh) : qrPenAnimalDetailPath(fresh));
    } catch (cause) {setData(null);setError(cause instanceof Error?cause.message:'安全確認に失敗しました。');}
    finally {opening.current=false;setOpeningAnimal(false);}
  }
  return (
    <Stack spacing={2} sx={{ width: '100%', maxWidth: 860, mx: 'auto' }}>
      <Typography variant="h5" fontWeight={900}>QR牛房管理</Typography>
      {busy && <Stack direction="row" alignItems="center" spacing={1}><CircularProgress size={22} /><Typography>牛房情報を確認中</Typography></Stack>}
      {error && <Alert severity="warning">{error}</Alert>}
      {notice && <Alert severity="success">{notice}</Alert>}
      {data && data.penId===penId && isQrPenSessionCurrent(data.session) && !busy && !error && (
        <>
          {data.unavailableCount > 0 && (
            <Alert severity="warning">
              {data.unavailableCount}件は個体の照合または管理状態を確認できないため表示していません。
              異なる牛のカルテを開くことを防ぐため、個体情報と同期状態をご確認ください。
            </Alert>
          )}
          {data.session.role==='owner' && <Button variant="outlined" size="large" disabled={openingAnimal}
            sx={{minHeight:48}} onClick={()=>{setNotice('');setMoveOpen(true);}}>この牛房へ配置・移動</Button>}
          <QrPenAnimalSelector penName={data.name} animals={data.animals} onOpen={(row,record)=>void openAnimal(row,record)} busy={openingAnimal||moveOpen} />
        </>
      )}
      <Button component={RouterLink} to="/qr-management" variant="outlined">牛房管理へ戻る</Button>
      <Button component={RouterLink} to="/" variant="outlined">ホームへ戻る</Button>
      {moveOpen && data && data.penId===penId && <QrPenMoveDialog penId={penId} penName={data.name} session={data.session}
        onClose={()=>setMoveOpen(false)} onSaved={()=>{setMoveOpen(false);setNotice('牛房の配置を保存しました。');setReload(n=>n+1);}}/>}
    </Stack>
  );
}

export default QrPenPage;
