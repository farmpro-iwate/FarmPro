import { useEffect, useMemo, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import { getCattleList } from '../services/api';
import { getCalfList } from '../services/calfApi';
import { deleteSale, getSalesList, type SaleRecord } from '../services/salesApi';

import { getExpensesList, type ExpenseRecord } from '../services/expensesApi';
import { getCloudSettlementDetails } from '../services/cloudSettlementStatus';
import { getSavedSettlement } from '../services/manualSettlementSave';
import { getFarmProPlan } from '../plans/policy';
import { getCurrentFarmProPlanId } from '../plans/current-plan';
import { readSaleCostSnapshotForList } from '../services/saleCostSnapshot';
import { settlementProfit } from '../services/settlementSellingFees';

type CattleRow = {
  id: number | string;
  earTag?: string;
  identificationNumber?: string;
  name?: string;
};

type CalfRow = {
  id: number | string;
  calfNumber?: string;
  earTag?: string;
  identificationNumber?: string;
  name?: string;
};

type SoldCattleRow = {
  saleId: string;
  targetType: SaleRecord['targetType'];
  calfId: string;
  cattleId: string;
  saleDate: string;
  name: string;
  earTag: string;
  salePrice: number | null;
  productionCost: number | null;
  profit: number | null;
  profitNeedsReview: boolean;
  statement: StatementSummary;
  breakdown?: SaleRecord['productionCostBreakdownSnapshot'];
};

type StatementSummary = {
  status: 'none' | 'confirmed' | 'unavailable';
  deductions: number | null;
  net: number | null;
  hasAdjustment: boolean;
};
type StatementAmounts = {
  saleId: string;
  grossYen?: number;
  expectedNetYen?: number;
  adjustmentYen?: number;
  deductions?: { amountYen: number }[];
};

const noStatement: StatementSummary = { status: 'none', deductions: null, net: null, hasAdjustment: false };
const unavailableStatement: StatementSummary = { ...noStatement, status: 'unavailable' };
const isYen = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** Use the registered statement, not an estimate from gross revenue or today's costs. */
function statementSummary(sale: SaleRecord, expectedId: string, record: StatementAmounts | null): StatementSummary {
  if (!record) return noStatement;
  const gross = numericValue(sale.salePrice);
  if (record.saleId !== expectedId || !isYen(gross) || !isYen(record.expectedNetYen) ||
      (record.grossYen !== undefined && record.grossYen !== gross)) return unavailableStatement;
  const deductions = Array.isArray(record.deductions) && record.deductions.every(row => row && isYen(row.amountYen))
    ? record.deductions.reduce((total, row) => total + row.amountYen, 0) : null;
  if (deductions !== null && !isYen(deductions)) return unavailableStatement;
  if (record.adjustmentYen !== undefined && !Number.isSafeInteger(record.adjustmentYen)) return unavailableStatement;
  if (deductions !== null && record.adjustmentYen !== undefined &&
      gross - deductions + record.adjustmentYen !== record.expectedNetYen) return unavailableStatement;
  return { status: 'confirmed', deductions, net: record.expectedNetYen,
    hasAdjustment: deductions === null || gross - deductions !== record.expectedNetYen };
}

async function loadStatement(sale: SaleRecord, paid: boolean): Promise<StatementSummary> {
  try {
    if (paid) {
      const key = sale.syncRecordId || `sale:${sale.id}`;
      const details = await getCloudSettlementDetails(key);
      return statementSummary(sale, key, details?.settlement ?? null);
    }
    return statementSummary(sale, sale.id, await getSavedSettlement(sale.id));
  } catch {
    return unavailableStatement;
  }
}

function numericValue(value: unknown): number | null {
  const normalized = String(value ?? '').replace(/[^0-9.-]/g, '');
  if (!normalized) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function yen(value: number | null) {
  return value === null ? '-' : `${Math.round(value).toLocaleString('ja-JP')}円`;
}

function resolveCattle(sale: SaleRecord, cattle: CattleRow[]) {
  const cattleId = String(sale.cattleId || '').trim();
  if (cattleId) {
    const byId = cattle.find((row) => String(row.id) === cattleId);
    if (byId) return byId;
  }

  const targetNumber = String(sale.targetNumber || '').trim();
  if (targetNumber) {
    const byNumber = cattle.find((row) =>
      [row.earTag, row.identificationNumber]
        .map((value) => String(value || '').trim())
        .filter(Boolean)
        .includes(targetNumber),
    );
    if (byNumber) return byNumber;
  }

  const targetName = String(sale.targetName || '').trim();
  if (!targetName) return null;
  const byName = cattle.filter((row) => String(row.name || '').trim() === targetName);
  return byName.length === 1 ? byName[0] : null;
}


function resolveCalf(sale: SaleRecord, calves: CalfRow[]) {
  const calfId = String(sale.calfId || '').trim();
  if (calfId) {
    const byId = calves.find((row) => String(row.id) === calfId);
    if (byId) return byId;
  }

  const targetNumber = String(sale.targetNumber || '').trim();
  if (targetNumber) {
    const byNumber = calves.find((row) =>
      [row.calfNumber, row.earTag, row.identificationNumber]
        .map((value) => String(value || '').trim())
        .filter(Boolean)
        .includes(targetNumber),
    );
    if (byNumber) return byNumber;
  }

  const targetName = String(sale.targetName || '').trim();
  if (!targetName) return null;

  const byName = calves.filter(
    (row) => String(row.name || '').trim() === targetName,
  );

  return byName.length === 1 ? byName[0] : null;
}

export function SoldCattleList() {
  const [sales, setSales] = useState<SaleRecord[]>([]);
  const [cattle, setCattle] = useState<CattleRow[]>([]);
  const [calves, setCalves] = useState<CalfRow[]>([]);
  const [expenses, setExpenses] = useState<ExpenseRecord[]>([]);
  const [expensesUnavailable, setExpensesUnavailable] = useState(false);
  const [statements, setStatements] = useState<Record<string, StatementSummary>>({});
  const [loading, setLoading] = useState(true);
  const [deletingId, setDeletingId] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;

    async function load() {
      const [salesData, cattleData, calfData] = await Promise.all([
        getSalesList().catch(() => []),
        getCattleList().catch(() => []),
        getCalfList().catch(() => []),
      ]);
      if (!active) return;
      const sold = salesData.filter(sale => sale.status === '販売済み' &&
        (sale.targetType === '子牛' || sale.targetType === '成牛'));
      const paid = getFarmProPlan(getCurrentFarmProPlanId()).multiDeviceSync;
      const [expenseResult, statementEntries] = await Promise.all([
        getExpensesList({ requireCloudSync: true }).then(rows => ({ rows, unavailable: false }))
          .catch(() => ({ rows: [] as ExpenseRecord[], unavailable: true })),
        Promise.all(sold.map(async sale => [sale.id, await loadStatement(sale, paid)] as const)),
      ]);
      if (!active) return;
      setExpenses(expenseResult.rows);
      setExpensesUnavailable(expenseResult.unavailable);
      setStatements(Object.fromEntries(statementEntries));
      setSales(salesData as SaleRecord[]);
      setCattle(cattleData as CattleRow[]);
      setCalves(calfData as CalfRow[]);
      setLoading(false);
    }

    void load();
    return () => {
      active = false;
    };
  }, []);

  const rows = useMemo<SoldCattleRow[]>(() => {
    return sales
      .filter((sale) => sale.status === '\u8ca9\u58f2\u6e08\u307f' && (sale.targetType === '\u6210\u725b' || sale.targetType === '\u5b50\u725b'))
      .map((sale) => {
        const matchedCattle =
          sale.targetType === '\u6210\u725b' ? resolveCattle(sale, cattle) : null;
        const matchedCalf =
          sale.targetType === '\u5b50\u725b' ? resolveCalf(sale, calves) : null;
        const matched = matchedCattle ?? matchedCalf;
        const statement = statements[sale.id] ?? unavailableStatement;
        const snapshot = readSaleCostSnapshotForList(sale);
        const calculation = settlementProfit(sale, expenses, snapshot ?? undefined);
        // Never use a frozen pre-settlement profit when the receipt or deductions
        // could not be verified. A payout is not production profit.
        const profitNeedsReview = expensesUnavailable || statement.status === 'unavailable' ||
          calculation.requiresReview ||
          (statement.status === 'confirmed' && (statement.deductions === null ||
            statement.deductions !== calculation.sellingFees || statement.hasAdjustment)) ||
          (statement.status === 'none' && calculation.sellingFees > 0);
        return {
          saleId: sale.id,
          targetType: sale.targetType,
          calfId: matchedCalf ? String(matchedCalf.id) : String(sale.calfId || ''),
          cattleId: matchedCattle ? String(matchedCattle.id) : String(sale.cattleId || ''),
          saleDate: String(sale.saleDate || '').slice(0, 10),
          name: String(matched?.name || sale.targetName || '-'),
          earTag: String(matched?.earTag || sale.targetNumber || '-'),
          salePrice: numericValue(sale.salePrice),
          productionCost: numericValue(sale.productionCostSnapshot),
          profit: profitNeedsReview ? null : calculation.profit ?? null,
          profitNeedsReview,
          statement,
          breakdown: sale.productionCostBreakdownSnapshot,
        };
      })
      .sort((left, right) => right.saleDate.localeCompare(left.saleDate));
  }, [calves, cattle, sales, expenses, expensesUnavailable, statements]);


  const statementYen = (row: SoldCattleRow, field: 'deductions' | 'net') =>
    row.statement.status === 'unavailable' ? '要確認' : yen(row.statement[field]);
  const profitYen = (row: SoldCattleRow) => row.profitNeedsReview ? '要確認'
    : row.profit === null ? (row.statement.status === 'confirmed' ? '未確定' : '要確認') : yen(row.profit);

  async function handleDelete(row: SoldCattleRow) {
    const label = row.name || row.earTag || 'この販売記録';
    const ok = window.confirm(`${label} の販売記録を削除しますか？\n削除すると元に戻せません。`);
    if (!ok) return;

    setDeletingId(row.saleId);
    setError('');
    try {
      await deleteSale(row.saleId);
      setSales((current) => current.filter((sale) => sale.id !== row.saleId));
    } catch (err) {
      setError(err instanceof Error ? err.message : '削除に失敗しました。');
    } finally {
      setDeletingId('');
    }
  }

  if (loading) return <Typography>読み込み中...</Typography>;

  return (
    <Stack spacing={1.5}>
      <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ xs: 'stretch', sm: 'center' }} spacing={1}>
        <Stack spacing={0.25}>
          <Typography variant="h5" fontWeight={900}>販売済み牛一覧</Typography>
          <Typography color="text.secondary">販売時の生産費と登録済み精算書を表示します。差引精算額と利益は別の金額です。</Typography>
        </Stack>
        <Button component={RouterLink} to="/sales" variant="outlined">出荷・販売一覧へ戻る</Button>
      </Stack>

      <Card>
        <CardContent sx={{ py: 1.25, '&:last-child': { pb: 1.25 } }}>
          <Typography fontWeight={900}>販売済み：{rows.length}頭</Typography>
        </CardContent>
      </Card>

      {error && <Alert severity="error">{error}</Alert>}
      {rows.some(row => row.profitNeedsReview) && <Alert severity="warning">精算明細や生産費との二重控除を確認できない記録は、利益を要確認と表示しています。</Alert>}

      {rows.length === 0 ? (
        <Alert severity="info">販売済みの牛はありません。</Alert>
      ) : (
        <>
          <Box sx={{ display: { xs: 'none', md: 'block' } }}>
            <TableContainer component={Card}>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>販売日</TableCell>
                    <TableCell>名号・耳標番号</TableCell>
                    <TableCell align="right">販売額</TableCell>
                    <TableCell align="right">精算控除額</TableCell>
                    <TableCell align="right">差引精算額</TableCell>
                    <TableCell align="right">生産費</TableCell>
                    <TableCell align="right">農場共通経費</TableCell>
                    <TableCell align="right">利益</TableCell>
                    <TableCell align="center">操作</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {rows.map((row) => (
                    <TableRow key={row.saleId} hover>
                      <TableCell>{row.saleDate || '-'}</TableCell>
                      <TableCell>
                        <Typography fontWeight={800}>{row.name}</Typography>
                        <Typography variant="body2" color="text.secondary">耳標 {row.earTag}</Typography>
                      </TableCell>
                      <TableCell align="right">{yen(row.salePrice)}</TableCell>
                      <TableCell align="right">{statementYen(row, 'deductions')}</TableCell>
                      <TableCell align="right">{statementYen(row, 'net')}</TableCell>
                      <TableCell align="right">{row.productionCost === null ? '要確認' : yen(row.productionCost)}</TableCell>
                      <TableCell align="right">{yen(row.breakdown?.farmCommon === undefined ? null : Number(row.breakdown.farmCommon))}</TableCell>
                      <TableCell align="right"><Typography fontWeight={900}>{profitYen(row)}</Typography></TableCell>
                      <TableCell align="center">
                        <Stack direction="row" spacing={0.75} justifyContent="center" flexWrap="wrap" useFlexGap>
                          <Button component={RouterLink} to={`/sales/${row.saleId}/edit`} variant="outlined" size="small">編集</Button>
                          <Button
                            variant="outlined"
                            color="error"
                            size="small"
                            disabled={deletingId === row.saleId}
                            onClick={() => void handleDelete(row)}
                          >
                            {deletingId === row.saleId ? '削除中' : '削除'}
                          </Button>
                          {(row.targetType === '\u5b50\u725b' ? row.calfId : row.cattleId) ? (
                            <Button component={RouterLink} to={row.targetType === '\u5b50\u725b' ? `/calves/${row.calfId}` : `/cattle/${row.cattleId}`} variant="outlined" size="small">カルテ</Button>
                          ) : (
                            <Typography variant="body2" color="text.secondary">未連携</Typography>
                          )}
                        </Stack>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          </Box>

          <Box sx={{ display: { xs: 'block', md: 'none' } }}>
            <Stack spacing={1}>
              {rows.map((row) => (
                <Card key={row.saleId} variant="outlined">
                  <CardContent sx={{ py: 1.25, '&:last-child': { pb: 1.25 } }}>
                    <Stack spacing={0.75}>
                      <Stack direction="row" justifyContent="space-between" spacing={1}>
                        <Typography fontWeight={900}>{row.name}</Typography>
                        <Typography color="text.secondary">{row.saleDate || '-'}</Typography>
                      </Stack>
                      <Typography color="text.secondary">耳標 {row.earTag}</Typography>
                      <Stack direction="row" justifyContent="space-between"><Typography>販売額</Typography><Typography fontWeight={800}>{yen(row.salePrice)}</Typography></Stack>
                      <Stack direction="row" justifyContent="space-between"><Typography>精算控除額</Typography><Typography fontWeight={800}>{statementYen(row, 'deductions')}</Typography></Stack>
                      <Stack direction="row" justifyContent="space-between"><Typography>差引精算額</Typography><Typography fontWeight={800}>{statementYen(row, 'net')}</Typography></Stack>
                      <Stack direction="row" justifyContent="space-between"><Typography>生産費</Typography><Typography fontWeight={800}>{row.productionCost === null ? '要確認' : yen(row.productionCost)}</Typography></Stack>
                      <Stack direction="row" justifyContent="space-between">
                        <Typography>農場共通経費</Typography>
                        <Typography fontWeight={800}>
                          {yen(row.breakdown?.farmCommon === undefined ? null : Number(row.breakdown.farmCommon))}
                        </Typography>
                      </Stack>
                      <Stack direction="row" justifyContent="space-between"><Typography>利益</Typography><Typography fontWeight={900}>{profitYen(row)}</Typography></Stack>
                      <Stack direction="row" spacing={0.75}>
                        <Button component={RouterLink} to={`/sales/${row.saleId}/edit`} variant="outlined" fullWidth>編集</Button>
                        <Button
                          variant="outlined"
                          color="error"
                          fullWidth
                          disabled={deletingId === row.saleId}
                          onClick={() => void handleDelete(row)}
                        >
                          {deletingId === row.saleId ? '削除中' : '削除'}
                        </Button>
                      </Stack>
                      {(row.targetType === '\u5b50\u725b' ? row.calfId : row.cattleId) ? (
                        <Button component={RouterLink} to={row.targetType === '\u5b50\u725b' ? `/calves/${row.calfId}` : `/cattle/${row.cattleId}`} variant="outlined" fullWidth>個体カルテを開く</Button>
                      ) : (
                        <Alert severity="warning">この販売記録は牛台帳との連携先を特定できません。</Alert>
                      )}
                    </Stack>
                  </CardContent>
                </Card>
              ))}
            </Stack>
          </Box>
        </>
      )}
    </Stack>
  );
}
