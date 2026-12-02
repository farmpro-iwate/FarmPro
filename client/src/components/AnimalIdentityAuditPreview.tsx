/**
 * Issue #947 — isolated presentation component for an ALREADY prepared
 * private review report. No routes, no app menu, no data access, no actions.
 * Do not supply actual farm identifiers to CI, test snapshots or public PRs.
 */
import { Alert, Box, Card, CardContent, Chip, Stack, Table, TableBody,
  TableCell, TableHead, TableRow, Typography } from '@mui/material';
import type { IdentityAuditReviewReport, IdentityAuditReviewItem } from '../services/animalIdentityReviewReport';

const SOURCE_LABELS = { pc: 'PC', phone: 'スマホ', cloud: 'クラウド' } as const;
const FINDING_LABELS: Record<IdentityAuditReviewItem['code'], string> = {
  'uid-conflict': '共通IDの衝突',
  'uid-attribute-conflict': '同じ共通IDで個体情報が矛盾',
  'candidate-uid': '共通ID一致候補',
  'candidate-identification': '個体識別番号一致候補',
  'candidate-ear-tag': '耳標番号一致候補',
  'duplicate-local-id': '端末内ID重複疑い',
  'capture-time-gap': '取得時刻に差があります',
  'changed-during-observation': '取得前後で個体情報が変更',
};

export function AnimalIdentityAuditPreview({ report }: { report: IdentityAuditReviewReport }) {
  return (
    <Stack spacing={2} aria-label="個体識別の監査結果（確認用）">
      <Box>
        <Typography variant="h5" component="h2">個体識別の監査結果（確認用）</Typography>
        <Typography variant="body2" color="text.secondary">
          個体数は未確定です。結果が一致しても自動統合・同期・移行は行いません。
        </Typography>
      </Box>
      <Alert severity="warning">
        調査専用・読み取り結果の表示のみ。個体の同一性と頭数は必ず確認してください。
      </Alert>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
        <Chip label={`重大な確認事項 ${report.counts.critical}件`} color={report.counts.critical ? 'error' : 'default'} />
        <Chip label={`その他の確認候補 ${report.counts.review}件`} color={report.counts.review ? 'warning' : 'default'} />
        <Chip label="正式な頭数：未確定" variant="outlined" />
      </Stack>
      <Card variant="outlined">
        <CardContent>
          <Typography variant="h6" component="h3" gutterBottom>取得元別の原本レコード件数</Typography>
          <Table size="small" aria-label="取得元別原本件数">
            <TableHead><TableRow>
              <TableCell>取得元</TableCell><TableCell align="right">子牛</TableCell>
              <TableCell align="right">牛台帳</TableCell><TableCell>取得時刻（UTC）</TableCell>
            </TableRow></TableHead>
            <TableBody>
              {(['pc', 'phone', 'cloud'] as const).map(source =>
                <TableRow key={source}>
                  <TableCell>{SOURCE_LABELS[source]}</TableCell>
                  <TableCell align="right">{report.rawCounts[source].calves}</TableCell>
                  <TableCell align="right">{report.rawCounts[source].cattle}</TableCell>
                  <TableCell>{report.captureTimes[source]}</TableCell>
                </TableRow>,
              )}
            </TableBody>
          </Table>
          <Typography variant="caption" color="text.secondary">
            原本行数は在籍頭数ではありません。販売済み・移行済み・重複候補を含む可能性があります。
          </Typography>
        </CardContent>
      </Card>
      <Card variant="outlined">
        <CardContent>
          <Typography variant="h6" component="h3" gutterBottom>確認が必要な記録</Typography>
          {report.items.length === 0
            ? <Alert severity="info">この取得結果に検出事項はありません。ただし安全性や頭数の確定ではありません。</Alert>
            : <Table size="small" aria-label="個体の確認候補">
              <TableHead><TableRow>
                <TableCell>優先度</TableCell><TableCell>確認内容</TableCell>
                <TableCell>取得元</TableCell><TableCell>参照</TableCell>
              </TableRow></TableHead>
              <TableBody>{report.items.map((item, index) =>
                <TableRow key={`${item.code}-${item.source}-${index}`}>
                  <TableCell>{item.severity === 'critical' ? '重大' : '要確認'}</TableCell>
                  <TableCell>{FINDING_LABELS[item.code]}</TableCell>
                  <TableCell>{item.source}</TableCell>
                  <TableCell sx={{ overflowWrap: 'anywhere' }}>{item.references.join('、') || 'なし'}</TableCell>
                </TableRow>,
              )}</TableBody>
            </Table>}
        </CardContent>
      </Card>
    </Stack>
  );
}
