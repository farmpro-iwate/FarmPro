import { useState } from 'react';
import { Alert, Backdrop, Button, Card, CardContent, Checkbox, CircularProgress, FormControlLabel, Stack, Typography } from '@mui/material';
import { createFarmProBackup, downloadFarmProBackup } from '../storage/backup';
import { applyReviewedDeviceRepair, getBeforeReviewedDeviceRepairBackup, previewReviewedDeviceRepair, type ReviewedRepairPreview } from '../services/reviewedDeviceRepair';
import { getStoredAuthUser } from '../services/authClient';

export function ReviewedDeviceRepairPage() {
  const user = getStoredAuthUser();
  const allowed = user?.active === true && user.role === 'owner' && ['standard','pro'].includes(user.plan);
  const [raw, setRaw] = useState('');
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState<ReviewedRepairPreview | null>(null);
  const [saved, setSaved] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const fail = (cause: unknown) => setError(cause instanceof Error ? cause.message : '確認できませんでした。');
  async function inspect() {
    setBusy(true); setPreview(null); setSaved(false); setConfirmed(false); setError(''); setMessage('');
    try { setPreview(await previewReviewedDeviceRepair(raw)); }
    catch (cause) { fail(cause); }
    finally { setBusy(false); }
  }
  async function apply() {
    if (!preview || !saved || !confirmed || busy) return;
    setBusy(true); setError('');
    try {
      const count = await applyReviewedDeviceRepair(raw, true);
      setPreview(null); setRaw(''); setFileName(''); setSaved(false); setConfirmed(false);
      setMessage(`この端末の照合済み記録 ${count}件を整理しました。クラウドへの書き込みは行っていません。`);
    } catch (cause) { setPreview(null); setSaved(false); setConfirmed(false); fail(cause); }
    finally { setBusy(false); }
  }
  return <Stack spacing={2}>
    <Backdrop open={busy} sx={{ zIndex: theme => theme.zIndex.modal + 1, color: 'common.white' }}>
      <Stack spacing={2} alignItems="center"><CircularProgress color="inherit" /><Typography>記録を確認しています。画面を閉じないでください。</Typography></Stack>
    </Backdrop>
    <Typography variant="h5" fontWeight={800}>照合済み端末記録の整理</Typography>
    {!allowed ? <Alert severity="warning">Standard / Proの農場管理者のみ利用できます。</Alert> : <>
      <Alert severity="info">照合済みの古い重複と受領確認だけをこの端末で整理します。クラウドの元記録、販売・経費等の履歴、通常の同期設定は変更しません。</Alert>
      <Card><CardContent><Stack spacing={2}>
        <Alert severity="info">バックアップを保存したときと同じFarmPro画面で操作してください。ホーム画面のFarmProアプリを使っている場合は、外部ブラウザやQRコードで開き直さず、アプリの「バックアップ」からこの整理画面へ進んでください。</Alert>
        <Typography variant="body2">現在の表示：{(window.matchMedia?.('(display-mode: standalone)')?.matches || (window.navigator as Navigator & { standalone?: boolean }).standalone === true) ? 'ホーム画面のアプリ' : 'ブラウザ等'}（表示形式の目安）</Typography>
        <Typography>他のFarmPro画面・端末を閉じ、対象端末用の照合ファイルを選択してください。</Typography>
        <Button component="label" variant="outlined" disabled={busy}>照合ファイルを選択
          <input type="file" accept=".json,application/json" hidden disabled={busy} onChange={async event => {
            const file = event.target.files?.[0]; event.target.value = '';
            setRaw(''); setFileName(''); setPreview(null); setSaved(false); setConfirmed(false); setError(''); setMessage('');
            if (!file) return;
            if (file.size > 20000) { setError('照合ファイルの形式を確認してください。'); return; }
            setBusy(true);
            try { setRaw(await file.text()); setFileName(file.name); } catch (cause) { fail(cause); }
            finally { setBusy(false); }
          }} />
        </Button>
        {fileName && <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{fileName}</Typography>}
        <Button variant="contained" onClick={inspect} disabled={busy || !raw}>最新原本と照合する（変更なし）</Button>
        {preview && <>
          <Alert severity="success">農場・端末原本・最新クラウドを確認しました。変更はまだ行っていません。</Alert>
          <Typography>古い子牛重複：{preview.plan.actions.filter(a => a.kind === 'calf').length}件</Typography>
          <Typography>古いマスター重複：{preview.plan.actions.filter(a => a.kind === 'master').length}件</Typography>
          <Typography>飼料在庫の受領確認：{preview.plan.actions.filter(a => a.kind === 'feed').length}件</Typography>
          <Button variant="outlined" onClick={() => {
            try { downloadFarmProBackup(preview.before); setSaved(true); } catch (cause) { fail(cause); }
          }}>整理前のバックアップを保存</Button>
          <FormControlLabel control={<Checkbox checked={confirmed} disabled={!saved || busy} onChange={e => setConfirmed(e.target.checked)} />}
            label="退避ファイルを確認し、この端末の照合済み記録のみ整理する" />
          <Button variant="contained" disabled={busy || !saved || !confirmed} onClick={apply}>確認した記録だけ整理する</Button>
        </>}
      </Stack></CardContent></Card>
      {message && <Alert severity="success">{message}</Alert>}
      <Button variant="outlined" disabled={busy} onClick={async () => {
        setBusy(true);
        try { downloadFarmProBackup(await createFarmProBackup(__APP_VERSION__)); }
        catch (cause) { fail(cause); }
        finally { setBusy(false); }
      }}>現在の端末バックアップを保存</Button>
      <Button variant="text" disabled={busy} onClick={() => {
        try {
          const backup = getBeforeReviewedDeviceRepairBackup();
          if (!backup) throw new Error('整理前の退避データはありません。');
          downloadFarmProBackup(backup);
        } catch (cause) { fail(cause); }
      }}>端末に保管した整理前バックアップを保存</Button>
    </>}
    {error && <Alert severity="error">{error}</Alert>}
  </Stack>;
}
