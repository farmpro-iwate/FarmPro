import { useEffect, useMemo, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Divider,
  Grid,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography
} from '@mui/material';
import {
  getMonthlyBalance,
  MonthlyBalanceResponse,
  MonthlyBalanceRow
} from '../services/monthlyBalanceApi';

const emptyResponse: MonthlyBalanceResponse = {
  rows: [],
  totals: {
    salesTotalAmount: 0,
    salesProductionCostAmount: 0,
    salesProfitAmount: 0,
    expenseTotalAmount: 0,
    balanceAmount: 0,
    settlementAdjustmentAmount: 0,
    adjustedBalanceAmount: 0,
    salesSoldCount: 0,
    expenseCount: 0,
    expenseAmountPendingCount: 0,
    expenseFeedAmount: 0,
    expenseMedicalAmount: 0,
    expenseBreedingAmount: 0,
    expenseLaborAmount: 0,
    expenseOtherAmount: 0
  }
};

function yen(value: number) {
  return `${Number(value || 0).toLocaleString('ja-JP')}円`;
}

function profitYen(value: number, needsReview?: boolean) {
  return needsReview ? '要確認' : yen(value);
}

function kg(value: number) {
  return `${Number(value || 0).toLocaleString('ja-JP')}kg`;
}

function rawValue(v: unknown) {
  if (v === null || v === undefined) return '';
  return String(v);
}

function csvEscape(valueText: string) {
  const escaped = valueText.replace(/"/g, '""');
  return `"${escaped}"`;
}

function todayText() {
  const today = new Date();
  const y = today.getFullYear();
  const m = String(today.getMonth() + 1).padStart(2, '0');
  const d = String(today.getDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

function printedAtText() {
  return new Date().toLocaleString('ja-JP');
}

function balanceColor(value: number) {
  if (value > 0) return 'success';
  if (value < 0) return 'error';
  return 'default';
}

function SummaryCard({ title, value, note, to }: { title: string; value: string | number; note?: string; to?: string }) {
  const content = (
    <CardContent>
      <Typography color="text.secondary">{title}</Typography>
      <Typography variant="h5" fontWeight={800}>{value}</Typography>
      {note && <Typography variant="body2" color="text.secondary">{note}</Typography>}
      {to && <Typography variant="caption" color="primary.main" fontWeight={700}>詳細を見る</Typography>}
    </CardContent>
  );

  return (
    <Grid item xs={12} sm={6} md={3}>
      {to ? (
        <Card
          component={RouterLink}
          to={to}
          sx={{
            display: 'block',
            height: '100%',
            color: 'inherit',
            textDecoration: 'none',
            '&:hover': { boxShadow: 4 },
            '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2 },
          }}
        >
          {content}
        </Card>
      ) : (
        <Card sx={{ height: '100%' }}>{content}</Card>
      )}
    </Grid>
  );
}

function rowAverageAmount(row: MonthlyBalanceRow) {
  if (!row.salesSoldCount) return 0;
  return Math.round(row.salesTotalAmount / row.salesSoldCount);
}

function DetailLine({ label, value }: { label: string; value: string }) {
  return (
    <Stack direction="row" spacing={1} justifyContent="space-between" alignItems="flex-start">
      <Typography color="text.secondary" sx={{ minWidth: 112 }}>{label}</Typography>
      <Typography fontWeight={700} textAlign="right">{value}</Typography>
    </Stack>
  );
}

function downloadCsv(rows: MonthlyBalanceRow[]) {
  const headers = [
    '年月',
    '売上合計',
    '販売時生産費',
    '販売利益',
    '経費合計',
    '売上－経費',
    '販売頭数',
    '平均販売金額',
    '平均販売体重',
    '経費件数',
    '金額未確定件数',
    '飼料費',
    '診療・医薬品費',
    '繁殖費',
    '人件費',
    'その他経費',
    '精算調整額',
    '調整後収支'
  ];

  const body = rows.map((row) => [
    row.yearMonth,
    row.salesTotalAmount,
    row.salesProductionCostNeedsReview ? '要確認' : row.salesProductionCostAmount,
    row.salesProfitNeedsReview ? '要確認' : row.salesProfitAmount,
    row.expenseTotalAmount,
    row.balanceAmount,
    row.salesSoldCount,
    row.salesAverageAmount || rowAverageAmount(row),
    row.salesAverageWeight,
    row.expenseCount,
    row.expenseAmountPendingCount,
    row.expenseFeedAmount,
    row.expenseMedicalAmount,
    row.expenseBreedingAmount,
    row.expenseLaborAmount,
    row.expenseOtherAmount,
    row.settlementAdjustmentAmount,
    row.adjustedBalanceAmount
  ]);

  const lines = [
    headers.map(csvEscape).join(','),
    ...body.map((line) => line.map((item) => csvEscape(rawValue(item))).join(','))
  ];

  const csv = '\ufeff' + lines.join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `farmpro_monthly_balance_${todayText()}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function MonthlyBalancePage() {
  const [data, setData] = useState<MonthlyBalanceResponse>(emptyResponse);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function loadData() {
    setLoading(true);
    setError('');

    try {
      const result = await getMonthlyBalance();
      setData({
        rows: result.rows || [],
        totals: { ...emptyResponse.totals, ...(result.totals || {}) }
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '月別収支を取得できませんでした。');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadData();
  }, []);

  const averageSalesAmount = useMemo(() => {
    if (!data.totals.salesSoldCount) return 0;
    return Math.round(data.totals.salesTotalAmount / data.totals.salesSoldCount);
  }, [data]);

  const monthlySalesChartRows = useMemo(
    () => [...data.rows].sort((a, b) => a.yearMonth.localeCompare(b.yearMonth)),
    [data.rows],
  );

  const maxMonthlySales = useMemo(
    () => Math.max(0, ...monthlySalesChartRows.map((row) => Math.max(0, row.salesTotalAmount))),
    [monthlySalesChartRows],
  );

  const salesExpenseRatio = useMemo(() => {
    const sales = Math.max(0, data.totals.salesTotalAmount);
    const expense = Math.max(0, data.totals.expenseTotalAmount);
    const remaining = Math.max(0, sales - expense);
    const ratio = sales > 0 ? (expense / sales) * 100 : 0;
    const expenseDegrees = Math.max(0.2, Math.min(360, ratio * 3.6));

    return {
      sales,
      expense,
      remaining,
      ratio,
      background: sales > 0
        ? `conic-gradient(#ef5350 0deg ${expenseDegrees}deg, #42a5f5 ${expenseDegrees}deg 360deg)`
        : '#e0e0e0',
    };
  }, [data.totals.salesTotalAmount, data.totals.expenseTotalAmount]);

  return (
    <Stack spacing={2}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ xs: 'stretch', sm: 'center' }} className="no-print">
        <Typography variant="h5" fontWeight={800} sx={{ flexGrow: 1 }}>
          月別収支
        </Typography>
        <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
          <Button variant="outlined" onClick={() => window.print()} disabled={data.rows.length === 0}>
            印刷
          </Button>
          <Button variant="outlined" onClick={() => downloadCsv(data.rows)} disabled={data.rows.length === 0}>
            CSV出力
          </Button>
        </Stack>
      </Stack>

      <Stack spacing={0.5} className="print-only">
        <Typography variant="h5" fontWeight={800}>月別収支表</Typography>
        <Typography>印刷日時：{printedAtText()}</Typography>
        <Typography>
          売上合計：{yen(data.totals.salesTotalAmount)} / 販売時生産費：{profitYen(data.totals.salesProductionCostAmount, data.totals.salesProductionCostNeedsReview)} / 販売利益：{profitYen(data.totals.salesProfitAmount, data.totals.salesProfitNeedsReview)} / 経費合計：{yen(data.totals.expenseTotalAmount)} / 売上－経費：{yen(data.totals.balanceAmount)}
        </Typography>
      </Stack>

      <Alert severity="info" className="no-print">
        販売利益は、販売時生産費と販売精算手数料を一度ずつ差し引いた金額です。売上－経費は売上から経費を差し引いた値です。精算調整額は正式保存済みの販売精算から別途集計し、調整後収支に加算します（販売日が属する月）。
      </Alert>

      {data.totals.expenseAmountPendingCount > 0 && <Alert severity="warning">金額未確定の経費が{data.totals.expenseAmountPendingCount}件あります。表示中の収支は暫定値です。</Alert>}
      {loading && <Typography>読み込み中...</Typography>}
      {error && <Alert severity="error">{error}</Alert>}
      {data.totals.salesProfitNeedsReview && <Alert severity="warning">販売時の生産費が未確定、または既存経費が生産費に含まれるか確認できない記録があります。未確定の生産費、該当月の販売利益と利益合計は「要確認」です。</Alert>}

      {!loading && !error && (
        <>
          <Typography variant="h6" fontWeight={800} className="no-print">
            全体集計
          </Typography>

          <Grid container spacing={2} className="no-print">
            <SummaryCard title="売上合計" value={yen(data.totals.salesTotalAmount)} to="/sales" />
            <SummaryCard title="販売時生産費" value={profitYen(data.totals.salesProductionCostAmount, data.totals.salesProductionCostNeedsReview)} to="/sales" />
            <SummaryCard title="販売利益" value={profitYen(data.totals.salesProfitAmount, data.totals.salesProfitNeedsReview)} note="生産費・販売精算手数料を控除" to="/sales" />
            <SummaryCard title="経費合計" value={yen(data.totals.expenseTotalAmount)} to="/expenses" />
            <SummaryCard title="売上－経費" value={yen(data.totals.balanceAmount)} note="売上から経費を控除（調整前）" />
            <SummaryCard title="精算調整額" value={yen(data.totals.settlementAdjustmentAmount)} />
            <SummaryCard title="調整後収支" value={yen(data.totals.adjustedBalanceAmount)} note="売上－経費＋精算調整額" />
            <SummaryCard title="販売頭数" value={`${data.totals.salesSoldCount}頭`} to="/sales" />
            <SummaryCard title="平均販売金額" value={yen(averageSalesAmount)} to="/sales" />
            <SummaryCard title="経費件数" value={`${data.totals.expenseCount}件`} to="/expenses" />
            <SummaryCard title="金額未確定" value={`${data.totals.expenseAmountPendingCount}件`} note="収支は暫定値です" to="/expenses" />
            <SummaryCard title="飼料費" value={yen(data.totals.expenseFeedAmount)} to="/expenses?group=feed" />
            <SummaryCard title="診療・医薬品費" value={yen(data.totals.expenseMedicalAmount)} to="/expenses?group=medical" />
            <SummaryCard title="繁殖費" value={yen(data.totals.expenseBreedingAmount)} to="/expenses?group=breeding" />
            <SummaryCard title="人件費" value={yen(data.totals.expenseLaborAmount)} to="/expenses?group=labor" />
            <SummaryCard title="その他経費" value={yen(data.totals.expenseOtherAmount)} to="/expenses?group=other" />
          </Grid>

          <Card className="no-print">
            <CardContent>
              <Typography variant="h6" fontWeight={800}>月別売上</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, mb: 2 }}>
                月ごとの売上合計を棒グラフで確認できます。
              </Typography>

              {monthlySalesChartRows.length > 0 ? (
                <Box sx={{ overflowX: 'auto', pb: 0.5 }}>
                  <Box
                    role="img"
                    aria-label="月別売上の棒グラフ"
                    sx={{
                      minWidth: Math.max(480, monthlySalesChartRows.length * 72),
                      height: 260,
                      display: 'flex',
                      alignItems: 'flex-end',
                      gap: 1,
                      px: 1,
                      pt: 1,
                      borderBottom: 1,
                      borderColor: 'divider',
                    }}
                  >
                    {monthlySalesChartRows.map((row) => {
                      const sales = Math.max(0, row.salesTotalAmount);
                      const height = maxMonthlySales > 0 ? Math.max(6, (sales / maxMonthlySales) * 180) : 6;

                      return (
                        <Stack
                          key={row.yearMonth}
                          spacing={0.5}
                          alignItems="center"
                          justifyContent="flex-end"
                          sx={{ width: 64, height: '100%', flexShrink: 0 }}
                        >
                          <Typography variant="caption" fontWeight={800} sx={{ whiteSpace: 'nowrap' }}>
                            {yen(sales)}
                          </Typography>
                          <Box
                            title={`${row.yearMonth}：${yen(sales)}`}
                            sx={{
                              width: 36,
                              height,
                              minHeight: 6,
                              borderRadius: '6px 6px 0 0',
                              bgcolor: 'primary.main',
                            }}
                          />
                          <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
                            {row.yearMonth}
                          </Typography>
                        </Stack>
                      );
                    })}
                  </Box>
                </Box>
              ) : (
                <Typography color="text.secondary">売上データはまだありません。</Typography>
              )}
            </CardContent>
          </Card>

          <Card className="no-print">
            <CardContent>
              <Typography variant="h6" fontWeight={800} sx={{ mb: 1.5 }}>売上に対する経費</Typography>
              {salesExpenseRatio.sales > 0 ? (
                <Grid container spacing={2} alignItems="center">
                  <Grid item xs={12} md={5}>
                    <Box
                      role="img"
                      aria-label="売上に対する経費割合の円グラフ"
                      sx={{
                        width: { xs: 220, sm: 260 },
                        height: { xs: 220, sm: 260 },
                        maxWidth: '100%',
                        mx: 'auto',
                        borderRadius: '50%',
                        background: salesExpenseRatio.background,
                        boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.08)',
                      }}
                    />
                  </Grid>
                  <Grid item xs={12} md={7}>
                    <Stack spacing={1}>
                      <Stack direction="row" spacing={1} alignItems="center">
                        <Box sx={{ width: 14, height: 14, borderRadius: 0.5, bgcolor: '#ef5350', flexShrink: 0 }} />
                        <Typography sx={{ flexGrow: 1 }}>経費</Typography>
                        <Typography fontWeight={800}>{yen(salesExpenseRatio.expense)}</Typography>
                        <Typography color="text.secondary" sx={{ minWidth: 72, textAlign: 'right' }}>
                          {salesExpenseRatio.ratio < 0.1 && salesExpenseRatio.ratio > 0
                            ? '<0.1%'
                            : `${Math.round(salesExpenseRatio.ratio * 10) / 10}%`}
                        </Typography>
                      </Stack>
                      <Stack direction="row" spacing={1} alignItems="center">
                        <Box sx={{ width: 14, height: 14, borderRadius: 0.5, bgcolor: '#42a5f5', flexShrink: 0 }} />
                        <Typography sx={{ flexGrow: 1 }}>売上－経費</Typography>
                        <Typography fontWeight={800}>{yen(salesExpenseRatio.remaining)}</Typography>
                        <Typography color="text.secondary" sx={{ minWidth: 72, textAlign: 'right' }}>
                          {Math.max(0, Math.round((100 - salesExpenseRatio.ratio) * 10) / 10)}%
                        </Typography>
                      </Stack>
                      <Divider />
                      <Stack direction="row" justifyContent="space-between">
                        <Typography fontWeight={800}>売上合計</Typography>
                        <Typography fontWeight={900}>{yen(salesExpenseRatio.sales)}</Typography>
                      </Stack>
                    </Stack>
                  </Grid>
                </Grid>
              ) : (
                <Typography color="text.secondary">売上データはまだありません。</Typography>
              )}
            </CardContent>
          </Card>

          {data.rows.length === 0 && (
            <Alert severity="success">
              月別収支データはまだありません。販売済みの出荷・販売記録、または経費記録があると表示されます。
            </Alert>
          )}

          {data.rows.length > 0 && (
            <>
              <Stack spacing={1.5} sx={{ display: { xs: 'flex', md: 'none' } }} className="no-print">
                {data.rows.map((row) => (
                  <Card key={row.yearMonth}>
                    <CardContent>
                      <Stack spacing={1.25}>
                        <Stack direction="row" justifyContent="space-between" alignItems="center" spacing={1}>
                          <Typography variant="h6" fontWeight={800}>{row.yearMonth}</Typography>
                          <Stack alignItems="flex-end" spacing={0.25}>
                            <Typography variant="caption" color="text.secondary">売上－経費</Typography>
                            <Chip
                              size="small"
                              color={balanceColor(row.balanceAmount) as any}
                              label={yen(row.balanceAmount)}
                            />
                          </Stack>
                        </Stack>
                        <Divider />
                        <DetailLine label="売上合計" value={yen(row.salesTotalAmount)} />
                        <DetailLine label="販売時生産費" value={profitYen(row.salesProductionCostAmount, row.salesProductionCostNeedsReview)} />
                        <DetailLine label="販売利益" value={profitYen(row.salesProfitAmount, row.salesProfitNeedsReview)} />
                        <DetailLine label="経費合計" value={yen(row.expenseTotalAmount)} />
                        <DetailLine label="売上－経費" value={yen(row.balanceAmount)} />
                        <DetailLine label="精算調整額" value={yen(row.settlementAdjustmentAmount)} />
                        <DetailLine label="調整後収支" value={yen(row.adjustedBalanceAmount)} />
                        <DetailLine label="販売頭数" value={`${row.salesSoldCount}頭`} />
                        <DetailLine label="平均販売金額" value={yen(row.salesAverageAmount || rowAverageAmount(row))} />
                        <DetailLine label="平均販売体重" value={kg(row.salesAverageWeight)} />
                        <DetailLine label="経費件数" value={`${row.expenseCount}件`} />
                        <Divider />
                        <DetailLine label="飼料費" value={yen(row.expenseFeedAmount)} />
                        <DetailLine label="診療・医薬品費" value={yen(row.expenseMedicalAmount)} />
                        <DetailLine label="繁殖費" value={yen(row.expenseBreedingAmount)} />
                        <DetailLine label="人件費" value={yen(row.expenseLaborAmount)} />
                        <DetailLine label="その他経費" value={yen(row.expenseOtherAmount)} />
                      </Stack>
                    </CardContent>
                  </Card>
                ))}
              </Stack>

              <Card className="print-card" sx={{ display: { xs: 'none', md: 'block' } }}>
                <CardContent sx={{ p: { xs: 1, sm: 1.5 } }}>
                  <Box sx={{ overflowX: 'auto' }}>
                    <Table size="small" className="print-table" sx={{ minWidth: 920 }}>
                      <TableHead>
                        <TableRow>
                          <TableCell sx={{ whiteSpace: 'nowrap' }}>年月</TableCell>
                          <TableCell sx={{ whiteSpace: 'nowrap' }}>売上－経費・調整後</TableCell>
                          <TableCell sx={{ minWidth: 170 }}>売上・生産費</TableCell>
                          <TableCell sx={{ whiteSpace: 'nowrap' }}>販売利益</TableCell>
                          <TableCell sx={{ whiteSpace: 'nowrap' }}>経費合計</TableCell>
                          <TableCell sx={{ minWidth: 170 }}>販売実績</TableCell>
                          <TableCell sx={{ minWidth: 220 }}>経費内訳</TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {data.rows.map((row) => (
                          <TableRow key={row.yearMonth}>
                            <TableCell sx={{ whiteSpace: 'nowrap', fontWeight: 700, verticalAlign: 'top' }}>{row.yearMonth}</TableCell>
                            <TableCell sx={{ whiteSpace: 'nowrap', verticalAlign: 'top' }}>
                              <Chip
                                size="small"
                                color={balanceColor(row.balanceAmount) as any}
                                label={yen(row.balanceAmount)}
                              />
                              <Typography variant="caption" display="block">調整 {yen(row.settlementAdjustmentAmount)}</Typography>
                              <Typography fontWeight={700} variant="body2">調整後 {yen(row.adjustedBalanceAmount)}</Typography>
                            </TableCell>
                            <TableCell sx={{ verticalAlign: 'top' }}>
                              <Typography variant="body2" fontWeight={800}>{yen(row.salesTotalAmount)}</Typography>
                              <Typography variant="caption" color="text.secondary">生産費 {profitYen(row.salesProductionCostAmount, row.salesProductionCostNeedsReview)}</Typography>
                            </TableCell>
                            <TableCell sx={{ whiteSpace: 'nowrap', fontWeight: 700, verticalAlign: 'top' }}>{profitYen(row.salesProfitAmount, row.salesProfitNeedsReview)}</TableCell>
                            <TableCell sx={{ whiteSpace: 'nowrap', verticalAlign: 'top' }}>{yen(row.expenseTotalAmount)}</TableCell>
                            <TableCell sx={{ verticalAlign: 'top' }}>
                              <Typography variant="body2" fontWeight={700}>{row.salesSoldCount}頭</Typography>
                              <Typography variant="caption" display="block" color="text.secondary">平均 {yen(row.salesAverageAmount || rowAverageAmount(row))}</Typography>
                              <Typography variant="caption" display="block" color="text.secondary">平均体重 {kg(row.salesAverageWeight)}</Typography>
                            </TableCell>
                            <TableCell sx={{ verticalAlign: 'top' }}>
                              <Typography variant="body2" fontWeight={700}>{row.expenseCount}件</Typography>
                              <Typography variant="caption" display="block">飼料 {yen(row.expenseFeedAmount)}</Typography>
                              <Typography variant="caption" display="block">診療・医薬品 {yen(row.expenseMedicalAmount)}</Typography>
                              <Typography variant="caption" display="block">繁殖 {yen(row.expenseBreedingAmount)}</Typography>
                              <Typography variant="caption" display="block">人件 {yen(row.expenseLaborAmount)}</Typography>
                              <Typography variant="caption" display="block">その他 {yen(row.expenseOtherAmount)}</Typography>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </Box>
                </CardContent>
              </Card>
            </>
          )}
        </>
      )}
    </Stack>
  );
}
