import { useState } from 'react';
import { Alert, Box, Button, Card, CardContent, Stack, Typography } from '@mui/material';
import { auditFromFarmProBackup } from '../services/backupAnimalAudit';
import { compareThreeFarmBoundAnimalBackups, parseCloudCalfIdentityAudit } from '../services/threeWayCalfUidAuditBridge';
import type { ThreeWayCalfUidAuditResult } from '../services/threeWayCalfUidAudit';

type Source = 'pc' | 'phone' | 'cloud';
const sourceLabels = { pc: 'PC', phone: 'スマホ', cloud: 'クラウド' } as const;
const reasons = {
  'missing-device': '3者で共通IDが揃っていません',
  'duplicate-uid': '同じ共通IDが重複しています',
  'contradictory-identity': '個体識別情報が矛盾しています',
  'feeding-state-difference': '哺乳終了日が一致しない、または確認できません',
  'management-status-difference': '販売済み・育成中などの管理状態が異なる、または確認できません',
  'ambiguous-calf': '同じ耳標番号・個体識別番号の別記録があり、個体の対応が未確定です',
  'unverified-farm-scope': '端末側の農場IDを検証できないため一致確定できません',
} as const;

/** Browser-only comparison of manually selected audit exports. No network or data writes. */
export function ThreeWayCalfUidAuditPanel() {
  const [files, setFiles] = useState<Record<Source, string>>({ pc: '', phone: '', cloud: '' });
  const [result, setResult] = useState<ThreeWayCalfUidAuditResult | null>(null);
  const [error, setError] = useState('');

  async function selectFile(file: File | undefined, source: Source) {
    setResult(null);
    setError('');
    setFiles(previous => ({ ...previous, [source]: '' }));
    if (!file) return;
    try {
      if (file.size > (source === 'cloud' ? 3_000_000 : 50_000_000)) throw new Error('診断ファイルが大きすぎます。');
      const contents = await file.text();
      if (source === 'cloud') parseCloudCalfIdentityAudit(contents);
      else auditFromFarmProBackup(contents);
      setFiles(previous => ({ ...previous, [source]: contents }));
    } catch (e) {
      setError(e instanceof Error ? e.message : '診断ファイルを読み取れません。');
    }
  }

  function compare() {
    setResult(null);
    setError('');
    try {
      if (!files.pc || !files.phone || !files.cloud)
        throw new Error('PC・スマホのバックアップとクラウド診断ファイルを選択してください。');
      setResult(compareThreeFarmBoundAnimalBackups(files.pc, files.phone, files.cloud));
    } catch (e) {
      setError(e instanceof Error ? e.message : '診断ファイルを比較できません。');
    }
  }

  return (
    <Card variant="outlined">
      <CardContent>
        <Stack spacing={1.5}>
          <Typography variant="h6" fontWeight={800}>PC・スマホ・クラウド共通ID照合（診断のみ）</Typography>
          <Alert severity="warning">
            PCとスマホの既存バックアップJSON、および隔離検証環境で取得したクラウド診断JSONを、ブラウザのメモリ内だけで比較します。
            送信・同期・保存・個体統合は行いません。
            3ファイルの農場IDが一致しない場合は照合を中止します。バックアップには販売・治療情報も含まれるため、ファイル全体をGitHub等へ送らないでください。クラウドファイルは認証された隔離検証環境の診断機能で取得してください。
            共通IDが未付与の個体は一致と判定できません。
          </Alert>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} flexWrap="wrap">
            {(['pc', 'phone', 'cloud'] as const).map(source => (
              <Button key={source} component="label" variant="outlined">
                {sourceLabels[source]}：{files[source] ? '選択済み' : source === 'cloud' ? '診断JSONを選択' : 'バックアップJSONを選択'}
                <input type="file" accept=".json,application/json" hidden
                  onChange={event => void selectFile(event.currentTarget.files?.[0], source)} />
              </Button>
            ))}
            <Button variant="contained" disabled={!files.pc || !files.phone || !files.cloud} onClick={compare}>
              3者のIDを照合
            </Button>
          </Stack>
          {error && <Alert severity="error">{error}</Alert>}
          {result && (
            <Stack spacing={1}>
              <Alert severity={result.needsReview.length || result.unverified.pc ||
                result.unverified.phone || result.unverified.cloud ? 'warning' : 'info'}>
                原本行数：PC {result.counts.pc}件／スマホ {result.counts.phone}件／
                クラウド {result.counts.cloud}件。
                共通IDで一致候補 {result.confirmed.length}件、
                要確認 {result.needsReview.length}件。
                これは正式な在籍頭数でも、移行可能な原子的スナップショットでもありません。
              </Alert>
              <Typography variant="body2">
                共通ID未確認：PC {result.unverified.pc}件／スマホ {result.unverified.phone}件／
                クラウド {result.unverified.cloud}件
              </Typography>
              {result.needsReview.map((item, index) => (
                <Box key={`${item.animalUid}-${index}`}>
                  <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                    {reasons[item.reason]}：{item.animalUid}（{item.locations.map(s => sourceLabels[s]).join('・')}）
                  </Typography>
                </Box>
              ))}
              {result.confirmed.length > 0 && (
                <Typography variant="body2">
                  共通ID一致候補：{result.confirmed.length}件（個体の正式確認・移行許可ではありません）
                </Typography>
              )}
            </Stack>
          )}
        </Stack>
      </CardContent>
    </Card>
  );
}
