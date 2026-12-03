import { useState } from 'react';
import { Alert, Box, Button, Card, CardContent, Stack, Typography } from '@mui/material';
import { compareDeviceAuditFiles, parseLocalAnimalAudit, type DeviceAuditComparison } from '../services/localAnimalLinkCompare';

/** All file processing is local. Never POST, save to IndexedDB, or alter a calf. */
export function LocalAnimalLinkComparePanel() {
  const [pc, setPc] = useState('');
  const [phone, setPhone] = useState('');
  const [result, setResult] = useState<DeviceAuditComparison | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function selectFile(file: File | undefined, device: 'pc' | 'phone') {
    setResult(null);
    setError('');
    if (!file) return;
    if (file.size > 3_000_000) {
      setError('診断ファイルが大きすぎます。');
      return;
    }
    try {
      const contents = await file.text();
      parseLocalAnimalAudit(contents);
      if (device === 'pc') setPc(contents);
      else setPhone(contents);
    } catch (err) {
      setError(err instanceof Error ? err.message : '診断ファイルを読み取れません。');
    }
  }

  function compare() {
    setBusy(true);
    setError('');
    setResult(null);
    try {
      if (!pc || !phone) throw new Error('PCとスマホ、それぞれの診断ファイルを選択してください。');
      setResult(compareDeviceAuditFiles(parseLocalAnimalAudit(pc), parseLocalAnimalAudit(phone)));
    } catch (err) {
      setError(err instanceof Error ? err.message : '診断ファイルを比較できません。');
    } finally {
      setBusy(false);
    }
  }

  const groups = result ? [
    ['PCのみにある同期ID', result.onlyPc],
    ['スマホのみにある同期ID', result.onlyPhone],
    ['PCの同期保留', result.pendingPc],
    ['スマホの同期保留', result.pendingPhone],
    ['PCで個体の対応が未確定', result.unverifiedPc],
    ['スマホで個体の対応が未確定', result.unverifiedPhone],
    ['PC内の重複同期ID', result.repeatedPcKeys],
    ['スマホ内の重複同期ID', result.repeatedPhoneKeys],
    ['PC内の分娩・子牛参照不一致', result.localLinkWarningsPc],
    ['スマホ内の分娩・子牛参照不一致', result.localLinkWarningsPhone],
  ] as const : [];

  return (
    <Card variant="outlined">
      <CardContent>
        <Stack spacing={1.5}>
          <Typography variant="h6" fontWeight={800}>PC・スマホID比較（診断のみ）</Typography>
          <Typography variant="body2">
            各端末の「端末内ID診断を保存」で作成したJSONを選択してください。
            ファイルはこの画面内だけで比較し、サーバへの送信・データ修正・同期は行いません。
          </Typography>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
            <Button component="label" variant="outlined">
              {pc ? 'PCの診断ファイル：選択済み' : 'PCの診断ファイルを選ぶ'}
              <input type="file" accept=".json,application/json" hidden
                onChange={event => void selectFile(event.currentTarget.files?.[0], 'pc')} />
            </Button>
            <Button component="label" variant="outlined">
              {phone ? 'スマホの診断ファイル：選択済み' : 'スマホの診断ファイルを選ぶ'}
              <input type="file" accept=".json,application/json" hidden
                onChange={event => void selectFile(event.currentTarget.files?.[0], 'phone')} />
            </Button>
            <Button variant="contained" disabled={!pc || !phone || busy} onClick={compare}>
              {busy ? '比較中...' : '端末間の違いを確認'}
            </Button>
          </Stack>
          {error && <Alert severity="warning">{error}</Alert>}
          {result && (
            <Stack spacing={1}>
              <Alert severity="info">
                PC {result.pcCount}頭／スマホ {result.phoneCount}頭。
                確認できた共通同期ID {result.matched}件／内容が異なるID {result.differing.length}件。
                同期IDがない個体や片方だけの記録は、自動統合しません。
              </Alert>
              {result.differing.map(item => (
                <Alert key={item.key} severity="warning">
                  同期ID {item.key}：PC耳標 {item.pcEarTag}／スマホ耳標 {item.phoneEarTag}。
                  記録内容の違いは個別確認が必要です。
                </Alert>
              ))}
              {groups.filter(([, items]) => items.length > 0).map(([name, items]) => (
                <Box key={name}>
                  <Typography fontWeight={700}>{name}：{items.length}件</Typography>
                  {items.slice(0, 15).map((item, index) => (
                    <Typography key={index} variant="body2">{item}</Typography>
                  ))}
                  {items.length > 15 && <Typography variant="caption">ほか {items.length - 15} 件</Typography>}
                </Box>
              ))}
            </Stack>
          )}
        </Stack>
      </CardContent>
    </Card>
  );
}
