import { useState } from 'react';
import { Alert, Box, Button, Stack, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import { readLocalAnimalLinkSnapshot } from '../services/localAnimalLinkSnapshot';
import { makeLocalAnimalLinkExport } from '../services/localAnimalLinkExport';
import { LocalAnimalLinkComparePanel } from '../components/LocalAnimalLinkComparePanel';
import { ThreeWayCalfUidAuditPanel } from '../components/ThreeWayCalfUidAuditPanel';

/** Dedicated audit route. Do not mount the ordinary calf list or AppLayout. */
export function LocalAnimalLinkAuditPage() {
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function download() {
    if (exporting) return;
    setExporting(true);
    setError('');
    setMessage('');
    try {
      const data = makeLocalAnimalLinkExport(
        await readLocalAnimalLinkSnapshot(), new Date().toISOString(),
      );
      const url = URL.createObjectURL(new Blob([data], {
        type: 'application/json;charset=utf-8',
      }));
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = 'farmpro-animal-link-audit.json';
        document.body.appendChild(link);
        try { link.click(); } finally { link.remove(); }
      } finally {
        URL.revokeObjectURL(url);
      }
      setMessage('この端末の診断データを保存しました。PC・スマホそれぞれで保存してください。');
    } catch (err) {
      setError(err instanceof Error ? err.message : '診断データを読み取れませんでした。');
    } finally {
      setExporting(false);
    }
  }

  return (
    <Box sx={{ maxWidth: 850, mx: 'auto', p: { xs: 2, sm: 3 } }}>
      <Stack spacing={2}>
        <Typography variant="h5" fontWeight={800}>個体ID診断（読み取り専用）</Typography>
        <Alert severity="info">
          この診断画面では通常の子牛台帳と同期用レイアウトを開きません。
          子牛・分娩のID情報を端末内から取得するだけで、クラウド同期や記録の修正は行いません。
          出力ファイルには耳標番号・個体識別番号を含むため公開しないでください。
        </Alert>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          <Button variant="contained" onClick={download} disabled={exporting}>
            {exporting ? '診断データ作成中...' : 'この端末のID診断を保存'}
          </Button>
          <Button component={RouterLink} to="/calves" variant="outlined">
            子牛台帳に戻る（通常の同期処理あり）
          </Button>
        </Stack>
        {message && <Alert severity="success">{message}</Alert>}
        {error && <Alert severity="warning">{error}</Alert>}
        <LocalAnimalLinkComparePanel />
        <ThreeWayCalfUidAuditPanel />
      </Stack>
    </Box>
  );
}
