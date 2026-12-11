import { useState } from 'react';
import { Alert, Box, Button, Card, CardContent, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { readLocalAnimalIdentitySnapshot } from '../services/localAnimalIdentitySnapshot';
import { auditAnimalUidReadiness, type AnimalUidReadinessReport, type AuditFindingKind } from '../services/animalUidReadinessAudit';
import { buildCalfOriginalDiagnosticRows, type CalfOriginalDiagnosticRow } from '../services/calfOriginalDiagnosticRows';

const findingLabel: Record<AuditFindingKind, string> = {
  'duplicate-uid': '共通IDの重複候補',
  'duplicate-identification': '個体識別番号の重複候補',
  'shared-ear-tag': '耳標番号の一致候補',
  'shared-calving': '分娩記録の重複参照',
  'promotion-reference': '子牛から牛台帳への移行参照',
  'missing-identity': '識別情報の不足',
};

/**
 * Hidden, operator-initiated review route only. Never reads on mount,
 * writes to storage, contacts cloud, exports or updates any record.
 */
export function AnimalIdentityReviewPage() {
  const [source, setSource] = useState<'pc' | 'phone'>('pc');
  const [report, setReport] = useState<AnimalUidReadinessReport | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [showDetails, setShowDetails] = useState(false);
  const [showCalfRows, setShowCalfRows] = useState(false);
  const [calfRows, setCalfRows] = useState<CalfOriginalDiagnosticRow[]>([]);

  const start = async () => {
    setRunning(true);
    setReport(null);
    setError('');
    setShowDetails(false);
    setShowCalfRows(false);
    setCalfRows([]);
    try {
      const snapshot = await readLocalAnimalIdentitySnapshot(source);
      if (!snapshot?.snapshot || !Array.isArray(snapshot.snapshot.calves) ||
          !Array.isArray(snapshot.snapshot.cattle)) {
        throw new Error('診断用の個体情報が不正です。');
      }
      // The snapshot remains in memory only; no JSON transfer or remote call.
      setReport(auditAnimalUidReadiness(snapshot.snapshot.calves, snapshot.snapshot.cattle));
      setCalfRows(buildCalfOriginalDiagnosticRows(snapshot.snapshot.calves));
    } catch (e) {
      setError(e instanceof Error ? e.message : '診断の読み取りに失敗しました。');
    } finally {
      setRunning(false);
    }
  };

  return (
    <Stack spacing={2} sx={{ maxWidth: 760, mx: 'auto', p: 2 }}>
      <Typography variant="h5" component="h1">個体IDの確認（読み取り専用）</Typography>
      <Alert severity="info">
        この端末に保存されている牛・子牛の原本件数と識別情報の重複候補を確認します。
        閲覧だけで、登録・削除・同期・修復・クラウド送信は行いません。
      </Alert>
      <Alert severity="warning">
        この画面で表示する件数は保存されたレコード数です。農場の実頭数ではありません。
        一致候補は同一個体と確定したものではありません。
      </Alert>
      <Card variant="outlined"><CardContent>
        <Stack spacing={2}>
          <TextField select label="現在操作している端末" value={source}
            onChange={event => { setSource(event.target.value as 'pc' | 'phone'); setReport(null); setCalfRows([]); setShowCalfRows(false); setError(''); }}
            disabled={running} fullWidth>
            <MenuItem value="pc">PC</MenuItem>
            <MenuItem value="phone">スマホ（iPhoneなど）</MenuItem>
          </TextField>
          <Button variant="contained" disabled={running} onClick={() => { void start(); }} sx={{ minHeight: 48 }}>
            {running ? '確認中…' : 'この端末の原本を読み取って確認'}
          </Button>
          {error && <Alert severity="error" role="alert">{error}</Alert>}
        </Stack>
      </CardContent></Card>
      {report && (
        <Card variant="outlined"><CardContent>
          <Stack spacing={1.5}>
            <Typography variant="h6">この端末の診断結果</Typography>
            <Typography>子牛台帳：{report.rawCalves}件</Typography>
            <Typography>牛台帳：{report.rawCattle}件</Typography>
            <Typography>合計：{report.rawTotal}記録</Typography>
            <Typography>共通IDがない記録：{report.uidMissing}件</Typography>
            <Typography>確認対象に挙がった記録：{report.reviewRowCount}件</Typography>
            <Typography>検出した確認候補：{report.findings.length}項目</Typography>
            <Alert severity="info">この診断はこの端末だけの結果です。PC・スマホ・クラウドの3者照合はまだ実施していません。</Alert>
            {report.findings.length > 0 && (
              <Button variant="outlined" onClick={() => setShowDetails(value => !value)} sx={{ minHeight: 44 }}>
                {showDetails ? '確認候補を閉じる' : '確認候補の内訳を見る'}
              </Button>
            )}
            <Button variant="outlined" onClick={() => setShowCalfRows(value => !value)} sx={{ minHeight: 44 }}>
              {showCalfRows ? '子牛原本の一覧を閉じる' : `子牛原本の一覧を見る（${calfRows.length}件）`}
            </Button>
            {showCalfRows && (
              <Box sx={{ overflowX: 'auto' }}>
                <Alert severity="warning" sx={{ mb: 1 }}>
                  診断用の一覧です。個体識別番号・生年月日は農場内の情報なので、公開SNSやGitHubには掲載しないでください。
                  PC・iPhoneの一覧を比較する際も、耳標・個体識別番号と生年月日を確認し、並び順や端末内IDだけで同一個体と判断しないでください。
                </Alert>
                <Box component="table" sx={{ borderCollapse: 'collapse', width: '100%', minWidth: 460,
                  '& th, & td': { borderBottom: '1px solid #ddd', px: 1.5, py: 1, textAlign: 'left', whiteSpace: 'nowrap' } }}>
                  <Box component="thead"><Box component="tr">
                    <Box component="th">耳標番号</Box>
                    <Box component="th">個体識別番号</Box>
                    <Box component="th">生年月日</Box>
                    <Box component="th">分娩参照</Box>
                  </Box></Box></Box>
                  <Box component="tbody">
                    {calfRows.map(row => <Box component="tr" key={row.rowNumber}>
                      <Box component="td">{row.displayedEarTag}</Box>
                      <Box component="td">{row.identificationNumber}</Box>
                      <Box component="td">{row.birthday}</Box>
                      <Box component="td">{row.hasCalvingReference ? 'あり' : 'なし'}</Box>
                    </Box>)}
                  </Box>
                </Box>
              </Box>
            )}
            {showDetails && <Box component="ul" sx={{ pl: 3, m: 0 }}>
              {report.findings.map((item, index) => (
                <Box component="li" key={index} sx={{ mb: 1 }}>
                  <Typography>{findingLabel[item.type]}：対象{item.refs.length}記録</Typography>
                </Box>
              ))}
            </Box>}
          </Stack>
        </CardContent></Card>
      )}
    </Stack>
  );
}
