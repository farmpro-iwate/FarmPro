import { useState } from 'react';
import { Alert, Box, Button, Card, CardContent, Stack, Typography } from '@mui/material';
import { auditFromFarmProBackup, compareTwoFarmProBackups } from '../services/backupAnimalAudit';
import { inspectSoldCalvesFromBackup } from '../services/backupSoldCalfReview';
import { planPcMasterCalfRepair, type PcMasterRepairPlan } from '../services/pcMasterCalfRepairPlan';
import type { DeviceAuditComparison } from '../services/localAnimalLinkCompare';

type Side = 'pc' | 'phone';
const labels = { pc: 'PC', phone: 'スマホ' } as const;

/**
 * Offline read-only inspection of existing, user-selected backup files.
 * No restore, ID assignment, cloud upload, or IndexedDB write.
 */
export function BackupAnimalAuditPanel() {
  const [files, setFiles] = useState<Record<Side, string>>({ pc: '', phone: '' });
  const [result, setResult] = useState<DeviceAuditComparison | null>(null);
  const [dates, setDates] = useState<{ pc: string; phone: string } | null>(null);
  const [calfRows, setCalfRows] = useState<{ pc: { id: number; calfNumber: string; animalUid: string; milkEndDate: string; cloudSyncPending: boolean; calvingId: string }[]; phone: { id: number; calfNumber: string; animalUid: string; milkEndDate: string; cloudSyncPending: boolean; calvingId: string }[] } | null>(null);
  const [reviewFindings, setReviewFindings] = useState<{ source: string; reason: string; label: string; localIds: number[] }[]>([]);
  const [saleFindings, setSaleFindings] = useState<{ source: string; kind: string; calfId: string; saleIds: string[] }[]>([]);
  const [pcMaster, setPcMaster] = useState<PcMasterRepairPlan | null>(null);
  const [error, setError] = useState('');

  async function choose(file: File | undefined, side: Side) {
    setError('');
    setResult(null);
    setDates(null);
    setCalfRows(null);
    setReviewFindings([]);
    setSaleFindings([]);
    setPcMaster(null);
    setFiles(previous => ({ ...previous, [side]: '' }));
    if (!file) return;
    try {
      if (file.size > 50_000_000) throw new Error('バックアップが大きすぎます。');
      const json = await file.text();
      auditFromFarmProBackup(json);
      setFiles(previous => ({ ...previous, [side]: json }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'バックアップを読み取れません。');
    }
  }
  function compare() {
    setError('');
    setResult(null);
    setDates(null);
    setCalfRows(null);
    setReviewFindings([]);
    setSaleFindings([]);
    setPcMaster(null);
    try {
      if (!files.pc || !files.phone) throw new Error('PCとスマホのバックアップを選択してください。');
      const output = compareTwoFarmProBackups(files.pc, files.phone);
      setResult(output.comparison);
      setDates({ pc: output.pcExportedAt, phone: output.phoneExportedAt });
      setCalfRows({ pc: output.pcCalves, phone: output.phoneCalves });
      setReviewFindings(output.reviewPlan.findings);
      setPcMaster(planPcMasterCalfRepair(files.pc, files.phone));
      setSaleFindings([
        ...inspectSoldCalvesFromBackup(files.pc).findings.map(item => ({ ...item, source: 'PC' })),
        ...inspectSoldCalvesFromBackup(files.phone).findings.map(item => ({ ...item, source: 'スマホ' })),
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'バックアップを比較できません。');
    }
  }

  const groups = result ? [
    ['PCにしかない同期キー', result.onlyPc],
    ['スマホにしかない同期キー', result.onlyPhone],
    ['PCの未確認記録', result.unverifiedPc],
    ['スマホの未確認記録', result.unverifiedPhone],
    ['PCの分娩リンク不一致', result.localLinkWarningsPc],
    ['スマホの分娩リンク不一致', result.localLinkWarningsPhone],
    ['PCの重複同期キー', result.repeatedPcKeys],
    ['スマホの重複同期キー', result.repeatedPhoneKeys],
    ['PCの同期保留', result.pendingPc],
    ['スマホの同期保留', result.pendingPhone],
  ] as const : [];

  return (
    <Card variant="outlined">
      <CardContent>
        <Stack spacing={1.5}>
          <Typography variant="h6" fontWeight={800}>
            既存バックアップでPC・スマホを比較（復元なし）
          </Typography>
          <Alert severity="warning">
            通常のFarmProの「バックアップJSONを保存」で作ったファイルを使用します。
            ファイルはブラウザ内で照合するだけで、送信・復元・修正・同期はしません。
            バックアップには農場の全データが含まれるため、公開したりGitHubに貼り付けたりしないでください。
          </Alert>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
            {(['pc', 'phone'] as const).map(side => (
              <Button key={side} component="label" variant="outlined">
                {labels[side]}：{files[side] ? '選択済み' : 'バックアップJSONを選択'}
                <input type="file" accept=".json,application/json" hidden
                  onChange={event => void choose(event.currentTarget.files?.[0], side)} />
              </Button>
            ))}
            <Button variant="contained" onClick={compare} disabled={!files.pc || !files.phone}>
              バックアップ間の個体IDを比較
            </Button>
          </Stack>
          {error && <Alert severity="error">{error}</Alert>}
          {result && dates && (
            <Stack spacing={1}>
              <Alert severity="info">
                原本の子牛記録：PC {result.pcCount}件／スマホ {result.phoneCount}件。
                同期キー一致候補 {result.matched}件、内容差異 {result.differing.length}件。
                これは正式な在籍頭数の確定ではありません。
              </Alert>
              <Typography variant="body2">取得時刻：PC {dates.pc}／スマホ {dates.phone}</Typography>
              {pcMaster && (
                <Box>
                  <Typography fontWeight={700}>PC正本に基づく修正判断表（自動変更なし）</Typography>
                  <Typography variant="body2">
                    原本：PC {pcMaster.pcRawCount}件／スマホ {pcMaster.phoneRawCount}件。
                    スマホの未対応原本 {pcMaster.phoneUnmatchedLocalIds.length}件。
                    この結果による削除・付け替えは一切許可していません。
                  </Typography>
                  {pcMaster.candidates.map(candidate => (
                    <Typography key={candidate.pcLocalId} variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                      PC耳標 {candidate.pcEarTag || '未登録'}（端末内ID {candidate.pcLocalId}）
                      ／スマホ {candidate.phoneEarTag || '未確定'}
                      ／{candidate.status}
                      {candidate.reasons.length > 0 ? `：${candidate.reasons.join('、')}` : ''}
                    </Typography>
                  ))}
                  {pcMaster.phoneUnmatchedLocalIds.length > 0 && (
                    <Typography variant="body2">スマホ側の未対応端末内ID：
                      {pcMaster.phoneUnmatchedLocalIds.join(', ')}（削除禁止）
                    </Typography>
                  )}
                </Box>
              )}
              <Box>
                <Typography fontWeight={700}>手動確認が必要な重複・分娩参照（{reviewFindings.length}件）</Typography>
                {reviewFindings.length === 0 ? (
                  <Typography variant="body2">自動検出された不一致なし。ただし同期完了の証明ではありません。</Typography>
                ) : reviewFindings.map((item, index) => (
                  <Typography key={index} variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                    {item.source}：{item.reason}／{item.label}／端末内ID [{item.localIds.join(', ')}]（自動変更なし）
                  </Typography>
                ))}
              </Box>
              <Box>
                <Typography fontWeight={700}>販売・子牛の関連付けで要確認（{saleFindings.length}件）</Typography>
                {saleFindings.length === 0 ? (
                  <Typography variant="body2">既存の診断ルールで検出された販売関連の不一致なし（同期済みとは限りません）。</Typography>
                ) : saleFindings.map((item, index) => (
                  <Typography key={index} variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                    {item.source}：{item.kind}／端末内子牛ID {item.calfId}／販売記録ID {item.saleIds.join(', ') || 'なし'}
                  </Typography>
                ))}
              </Box>
              {calfRows && (['pc', 'phone'] as const).map(side => (
                <Box key={side}>
                  <Typography fontWeight={700}>{labels[side]}の子牛原本一覧（{calfRows[side].length}件）</Typography>
                  {calfRows[side].map(calf => (
                    <Typography key={calf.id} variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                      耳標 {calf.calfNumber || '未登録'} ／
                      {calf.animalUid ? ' 共通IDあり' : ' 共通ID未設定'} ／
                      分娩参照 {calf.calvingId ? 'あり' : 'なし'} ／
                      哺乳終了 {calf.milkEndDate || '未記録'} ／
                      同期 {calf.cloudSyncPending ? '保留' : '保留なし'}
                    </Typography>
                  ))}
                </Box>
              ))}
              {result.differing.map(item => (
                <Typography key={item.key} variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                  異なる同期キー {item.key}：PC {item.pcEarTag}／スマホ {item.phoneEarTag}
                </Typography>
              ))}
              {groups.filter(([, rows]) => rows.length).map(([title, rows]) => (
                <Box key={title}>
                  <Typography fontWeight={700}>{title}：{rows.length}件</Typography>
                  {rows.slice(0, 20).map((row, index) => (
                    <Typography key={index} variant="body2" sx={{ overflowWrap: 'anywhere' }}>{row}</Typography>
                  ))}
                </Box>
              ))}
            </Stack>
          )}
        </Stack>
      </CardContent>
    </Card>
  );
}
