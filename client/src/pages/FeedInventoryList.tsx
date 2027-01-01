import { weightInventoryByFeed, rollInventoryByFeed, countInventoryByFeed } from '../utils/feedInventorySummary';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link as RouterLink, useLocation } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Grid,
  IconButton,
  Menu,
  MenuItem,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TableContainer,
  TextField,
  Typography
} from '@mui/material';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import { FeedPurchaseExpenseDialog } from '../components/FeedPurchaseExpenseDialog';
import {
  deleteFeedInventory,
  FeedInventoryRecord,
  feedInventoryTransactionTypeOptions,
  feedInventoryUnitOptions,
  getFeedInventoryList,
  updateFeedInventoryCosting,
  previewFeedValuationRecovery, confirmFeedValuationRecovery
} from '../services/feedInventoryApi';
import {
  allocateByWeight,
  inspectFeedInventoryValuation,
  planFeedValuationRecovery,
  feedInventoryUncertainNames,
  calfAgeWeight,
  defaultCalfAgeWeightSettings,
  type CalfAgeWeightSettings,
  type FeedCostAllocationItem,
} from '../services/feedCostAllocation';

type InventoryCardSelection = { feedName: string; unit: string; bagWeightKg?: string };

function cardRegistrationPath(card: InventoryCardSelection, direction: '入庫' | '出庫') {
  const params = new URLSearchParams({ source: 'inventory-card', feedName: card.feedName, unit: card.unit });
  if (direction === '出庫') params.set('mode', 'use');
  if (card.bagWeightKg) params.set('bagWeightKg', card.bagWeightKg);
  return `/feed-inventory/new?${params.toString()}`;
}

function value(v: unknown) {
  if (v === null || v === undefined || v === '') return '-';
  return String(v);
}

function rawValue(v: unknown) {
  if (v === null || v === undefined) return '';
  return String(v);
}

function numberValue(valueText: string) {
  const n = Number(valueText);
  return Number.isNaN(n) ? 0 : n;
}

function canManageIndividualQuantity(row: FeedInventoryRecord) {
  return row.transactionType === '出庫' && Boolean(row.costing?.allocations?.length);
}

function canReviewPurchaseExpense(row: FeedInventoryRecord) {
  return row.transactionType === '入庫' && row.sourceType !== 'homegrown';
}

function formatAllocationNumber(value: number) {
  return value.toLocaleString('ja-JP', { maximumFractionDigits: 3 });
}

function allocationDraftKey(item: {animalType:string;animalId:string}) { return item.animalType + ':' + item.animalId; }

function roundedAllocationDraft(
  allocations: FeedCostAllocationItem[],
  totalQuantity: number,
) {
  const roundQuantity = (value: number) => Math.round(value * 1000) / 1000;
  let assigned = 0;

  return Object.fromEntries(allocations.map((item, index) => {
    const quantity = index === allocations.length - 1
      ? roundQuantity(totalQuantity - assigned)
      : roundQuantity(Number(item.allocatedQuantity) || 0);
    assigned += quantity;
    return [allocationDraftKey(item), String(quantity)];
  }));
}

function inventoryCost(rows: FeedInventoryRecord[], feedName: string, costUnit: string) {
  return inspectFeedInventoryValuation(rows, feedName, costUnit, '9999-12-31');
}

function averageCostLabel(amount: number | null, unit: string, quantityOnHand:number) {
  if (amount === null) return '未確定';
  if (!Number.isFinite(amount) || amount < 0 || quantityOnHand<=0) return '-';
  return `${Math.round(amount).toLocaleString('ja-JP')}円/${unit}`;
}

function inventoryValueLabel(amount: number | null) {
  if (amount === null) return '未確定';
  if (!Number.isFinite(amount) || amount < 0) return '-';
  return `${Math.round(amount).toLocaleString('ja-JP')}円`;
}

function outboundCostUncertain(row: FeedInventoryRecord, uncertain: Set<string>) {
  return row.transactionType === '出庫' && (Boolean(row.costing?.valuationIssue) || uncertain.has(row.feedName.trim()));
}
function yen(valueText: string) {
  const n = Number(valueText);
  if (Number.isNaN(n) || valueText === '') return '-';
  return `${Math.round(n).toLocaleString('ja-JP')}円`;
}

function quantityWithUnit(quantity: string, unit: string) {
  if (!quantity) return '-';
  const n = Number(quantity);
  if (Number.isNaN(n)) return `${quantity}${unit || ''}`;
  return `${n.toLocaleString('ja-JP')}${unit || ''}`;
}

function inventoryQuantity(row: FeedInventoryRecord) {
  const quantity = quantityWithUnit(row.quantity, row.unit);
  if (row.unit !== '袋' || !row.totalWeightKg) return quantity;
  return `${quantity}（${numberValue(row.totalWeightKg).toLocaleString('ja-JP')}kg）`;
}

function transactionColor(transactionType: string) {
  if (transactionType === '入庫') return 'success';
  if (transactionType === '出庫') return 'warning';
  if (transactionType === '調整') return 'info';
  return 'default';
}

function isDateInRange(dateText: string, startDate: string, endDate: string) {
  if (!dateText) return false;
  if (startDate && dateText < startDate) return false;
  if (endDate && dateText > endDate) return false;
  return true;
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

function downloadFeedInventoryCsv(rows: FeedInventoryRecord[], uncertain: Set<string>) {
  const headers = ['入出庫日', '飼料名', '区分', '数量', '単位', '1袋重量kg', '合計重量kg', '単価', '金額', '仕入先', 'メモ', '作成日時', '更新日時'];
  const body = rows.map((row) => [row.transactionDate, row.feedName, row.transactionType, row.quantity, row.unit, row.bagWeightKg, row.totalWeightKg, outboundCostUncertain(row, uncertain) ? '未確定' : row.unitPrice, outboundCostUncertain(row, uncertain) ? '未確定' : row.totalPrice, row.supplier, row.memo, row.createdAt, row.updatedAt]);
  const lines = [headers.map(csvEscape).join(','), ...body.map((line) => line.map((item) => csvEscape(rawValue(item))).join(','))];
  const csv = '\ufeff' + lines.join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `farmpro_feed_inventory_${todayText()}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function inferredAgeDays(item: FeedCostAllocationItem) {
  if (typeof item.ageDays === 'number') return item.ageDays;
  if (item.weight <= 1) return 15;
  if (item.weight <= 2) return 45;
  if (item.weight <= 3) return 75;
  return 91;
}

export function FeedInventoryList() {
  const { hash } = useLocation();
  const purchaseHistoryRef = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState<FeedInventoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [deletingId, setDeletingId] = useState('');
  const [error, setError] = useState('');
  const [receiveError, setReceiveError] = useState('');
  const loadingRequest = useRef(false);
  const loadVersion = useRef(0);
  const [success, setSuccess] = useState('');
  const [mobileMenuAnchor, setMobileMenuAnchor] = useState<null | HTMLElement>(null);
  const [mobileMenuRow, setMobileMenuRow] = useState<FeedInventoryRecord | null>(null);
  const [expenseRecord, setExpenseRecord] = useState<FeedInventoryRecord | null>(null);
  const [allocationRow, setAllocationRow] = useState<FeedInventoryRecord | null>(null);
  const [allocationDraft, setAllocationDraft] = useState<Record<string, string>>({});
  const [ageSettingsDraft, setAgeSettingsDraft] = useState<CalfAgeWeightSettings>({ ...defaultCalfAgeWeightSettings });
  const [allocationSaving, setAllocationSaving] = useState(false);
  const [allocationError, setAllocationError] = useState('');
  const [keyword, setKeyword] = useState('');
  const [transactionTypeFilter, setTransactionTypeFilter] = useState('');
  const [unitFilter, setUnitFilter] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [recoveryPreview,setRecoveryPreview]=useState<Awaited<ReturnType<typeof previewFeedValuationRecovery>>|null>(null);
  const [recoveryBusy,setRecoveryBusy]=useState(false);
  const recoveryBusyRef=useRef(false);
  const [recoveryError,setRecoveryError]=useState('');
  const [correctionCard, setCorrectionCard] = useState<InventoryCardSelection | null>(null);

  async function loadInventory() {
    const version = ++loadVersion.current;
    loadingRequest.current = true;
    setLoading(true);
    setError('');
    try {
      let warning = '';
      const data = await getFeedInventoryList(message => { warning = message; });
      if (version !== loadVersion.current) return;
      setRows(data);
      setReceiveError(warning);
    } catch (err) {
      if (version === loadVersion.current) setError(err instanceof Error ? err.message : '飼料在庫記録を取得できませんでした。');
    } finally {
      if (version === loadVersion.current) {
        loadingRequest.current = false;
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    void loadInventory();
    return () => { loadVersion.current++; loadingRequest.current = false; };
  }, []);

  // PC tab focus and iPhone PWA foreground restoration both need a fresh
  // receipt, even when users leave this list open for a long time.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'hidden' || loadingRequest.current ||
          allocationRow || expenseRecord || deletingId || mobileMenuAnchor || correctionCard || recoveryPreview || recoveryBusyRef.current) return;
      void loadInventory();
    };
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [allocationRow, expenseRecord, deletingId, mobileMenuAnchor, correctionCard, recoveryPreview]);

  useEffect(() => {
    if (!loading && hash === '#purchase-history') {
      purchaseHistoryRef.current?.scrollIntoView?.({ block: 'start' });
    }
  }, [loading, hash]);

  async function handleDelete(row: FeedInventoryRecord) {
    const ok = window.confirm(`この飼料在庫記録を削除しますか？\n\n入出庫日：${row.transactionDate || '-'}\n飼料名：${row.feedName || '-'}\n区分：${row.transactionType || '-'}`);
    if (!ok) return;
    setDeletingId(row.id);
    setError('');
    setSuccess('');
    try {
      await deleteFeedInventory(row.id);
      setSuccess('飼料在庫記録を削除しました。');
      await loadInventory();
    } catch (err) {
      setError(err instanceof Error ? err.message : '飼料在庫記録を削除できませんでした。');
    } finally {
      setDeletingId('');
    }
  }

  function openMobileMenu(anchor: HTMLElement, row: FeedInventoryRecord) { setMobileMenuAnchor(anchor); setMobileMenuRow(row); }
  function closeMobileMenu() { setMobileMenuAnchor(null); setMobileMenuRow(null); }

  function openAllocation(row: FeedInventoryRecord) {
    if (!row.costing) return;
    setAllocationRow(row);
    setAllocationError('');
    setAgeSettingsDraft({ ...(row.costing.ageWeightSettings || defaultCalfAgeWeightSettings) });
    setAllocationDraft(roundedAllocationDraft(row.costing.allocations, row.costing.usedQuantity));
  }

  function closeAllocation() {
    if (allocationSaving) return;
    setAllocationRow(null);
    setAllocationDraft({});
    setAllocationError('');
  }

  function recalculateByAge(settings: CalfAgeWeightSettings) {
    const costing = allocationRow?.costing;
    if (!costing) return;
    const weighted = costing.allocations.map((item) => ({
      ...item,
      ageDays: inferredAgeDays(item),
      weight: calfAgeWeight(inferredAgeDays(item), settings),
    }));
    const recalculated = allocateByWeight(weighted, costing.usedQuantity, costing.usedCost);
    setAllocationDraft(Object.fromEntries(recalculated.map((item) => [allocationDraftKey(item), String(item.allocatedQuantity)])));
  }

  function updateAgeSetting(key: keyof CalfAgeWeightSettings, raw: string) {
    const n = Number(raw);
    const next = { ...ageSettingsDraft, [key]: Number.isFinite(n) && n >= 0 ? n : 0 };
    setAgeSettingsDraft(next);
    setAllocationError('');
    recalculateByAge(next);
  }

  const allocationDraftTotal = useMemo(() => {
    if (!allocationRow?.costing) return 0;
    return allocationRow.costing.allocations.reduce((sum, item) => {
      const n = Number((allocationDraft[allocationDraftKey(item)] ?? '').trim());
      return sum + (Number.isFinite(n) ? n : 0);
    }, 0);
  }, [allocationRow, allocationDraft]);

  const allocationHasChanges = useMemo(() => {
    const costing = allocationRow?.costing;
    if (!costing) return false;

    const originalDraft = roundedAllocationDraft(costing.allocations, costing.usedQuantity);
    const quantityChanged = costing.allocations.some((item) => {
      const draftValue = Number((allocationDraft[allocationDraftKey(item)] ?? '').trim());
      const originalValue = Number(originalDraft[allocationDraftKey(item)]);
      if (!Number.isFinite(draftValue) || !Number.isFinite(originalValue)) return true;
      return Math.abs(draftValue - originalValue) > 0.000001;
    });

    if (quantityChanged) return true;
    if (costing.targetType !== 'calfGroup') return false;

    const originalAgeSettings = costing.ageWeightSettings || defaultCalfAgeWeightSettings;
    return (
      ageSettingsDraft.age0To30 !== originalAgeSettings.age0To30 ||
      ageSettingsDraft.age31To60 !== originalAgeSettings.age31To60 ||
      ageSettingsDraft.age61To90 !== originalAgeSettings.age61To90 ||
      ageSettingsDraft.age91Plus !== originalAgeSettings.age91Plus
    );
  }, [allocationRow, allocationDraft, ageSettingsDraft]);

  async function saveAllocation() {
    const row = allocationRow;
    const costing = row?.costing;
    if (!row || !costing) return;

    const parsed = costing.allocations.map((item) => {
      const n = Number((allocationDraft[allocationDraftKey(item)] ?? '').trim());
      return Number.isFinite(n) && n >= 0 ? n : Number.NaN;
    });
    if (parsed.some((n) => Number.isNaN(n))) {
      setAllocationError('各個体の給与量は0以上の数字で入力してください。');
      return;
    }

    const total = parsed.reduce((sum, n) => sum + n, 0);
    if (Math.abs(total - costing.usedQuantity) > 0.001) {
      setAllocationError(`個体別給与量合計を出庫数量 ${formatAllocationNumber(costing.usedQuantity)}${costing.costUnit} と一致させてください。`);
      return;
    }

    const allocations = costing.allocations.map((item, index) => {
      const ageDays = inferredAgeDays(item);
      const quantity = parsed[index];
      return {
        ...item,
        ageDays,
        weight: costing.targetType === 'calfGroup' ? calfAgeWeight(ageDays, ageSettingsDraft) : item.weight,
        allocatedQuantity: quantity,
        allocatedCost: quantity * costing.averageUnitCost,
      };
    });

    setAllocationSaving(true);
    setAllocationError('');
    try {
      const saved = await updateFeedInventoryCosting(row.id, {
        ...costing,
        allocationMethod: costing.targetType === 'calfGroup' ? 'calfAgeWeighted' : costing.allocationMethod,
        allocations,
        ageWeightSettings: costing.targetType === 'calfGroup' ? { ...ageSettingsDraft } : costing.ageWeightSettings,
        calculatedAt: new Date().toISOString(),
      });
      setRows((current) => current.map((item) => item.id === saved.id ? saved : item));
      setSuccess('個体別給与量を保存しました。');
      setAllocationRow(null);
      setAllocationDraft({});
    } catch (err) {
      setAllocationError(err instanceof Error ? err.message : '個体別給与量を保存できませんでした。');
    } finally {
      setAllocationSaving(false);
    }
  }

  function clearFilters() { setKeyword(''); setTransactionTypeFilter(''); setUnitFilter(''); setStartDate(''); setEndDate(''); }
  const hasFilter = Boolean(keyword || transactionTypeFilter || unitFilter || startDate || endDate);
  const uncertain = useMemo(() => feedInventoryUncertainNames(rows), [rows]);
  const filteredRows = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return rows
      .filter((row) => {
        if (q) {
          const text = [row.transactionDate, row.feedName, row.transactionType, row.quantity, row.unit, row.unitPrice, row.totalPrice, row.supplier, row.memo].join(' ').toLowerCase();
          if (!text.includes(q)) return false;
        }
        if (transactionTypeFilter && row.transactionType !== transactionTypeFilter) return false;
        if (unitFilter && row.unit !== unitFilter) return false;
        if ((startDate || endDate) && !isDateInRange(row.transactionDate, startDate, endDate)) return false;
        return true;
      })
      .sort((a, b) => {
        const dateCompare = String(b.transactionDate || '').localeCompare(String(a.transactionDate || ''));
        if (dateCompare !== 0) return dateCompare;
        return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      });
  }, [rows, keyword, transactionTypeFilter, unitFilter, startDate, endDate]);

  const weightInventoryStatuses = useMemo(() => weightInventoryByFeed(rows), [rows]);
  const rollInventoryStatuses = useMemo(() => rollInventoryByFeed(rows), [rows]);
  const countInventoryStatuses = useMemo(() => countInventoryByFeed(rows), [rows]);
  const inventoryStatusCount = weightInventoryStatuses.length + rollInventoryStatuses.length + countInventoryStatuses.length;
  const correctionRows = useMemo(() => correctionCard ? rows.filter(row =>
    row.feedName === correctionCard.feedName &&
    (correctionCard.unit === 'kg' ? row.unit === 'kg' || row.unit === '袋' : row.unit === correctionCard.unit)
  ).sort((a, b) => String(b.transactionDate || '').localeCompare(String(a.transactionDate || '')) ||
    String(b.createdAt || '').localeCompare(String(a.createdAt || ''))) : [], [rows, correctionCard]);

  async function reviewValuation(card:InventoryCardSelection){
    if(recoveryBusyRef.current)return;
    recoveryBusyRef.current=true;setRecoveryBusy(true);setRecoveryError('');setError('');setSuccess('');
    try{setRecoveryPreview(await previewFeedValuationRecovery(card.feedName,card.unit));}
    catch{setRecoveryError('使用金額をまだ計算できません。過去の入庫日・数量・金額と同期を確認してください。');}
    finally{recoveryBusyRef.current=false;setRecoveryBusy(false);}
  }
  async function applyValuation(){
    if(!recoveryPreview||recoveryBusyRef.current)return;
    recoveryBusyRef.current=true;setRecoveryBusy(true);setRecoveryError('');
    try{await confirmFeedValuationRecovery(recoveryPreview);setRecoveryPreview(null);await loadInventory();setSuccess('確認した使用金額を更新しました。');}
    catch(err){setRecoveryPreview(null);setRecoveryError(err instanceof Error?err.message:'使用金額の更新を確認できません。');}
    finally{recoveryBusyRef.current=false;setRecoveryBusy(false);}
  }
  // Only offer the exceptional confirmation when a calculation is actually
  // possible from the displayed ledger. An unresolved shortage or missing
  // receipt is an instruction to correct facts, not another button to press.
  function canReviewAmount(card:InventoryCardSelection){
    if(receiveError||!rows.some(r=>r.feedName.trim()===card.feedName.trim()&&r.costing?.valuationIssue&&r.costing.costUnit===card.unit))return false;
    try{return planFeedValuationRecovery(rows,card.feedName,card.unit).length>0;}catch{return false;}
  }
  function cardActions(card: InventoryCardSelection) {
    const disabled = loading || Boolean(error) || !card.feedName.trim() || card.feedName === '名称未登録';
    const stocktakeParams = new URLSearchParams({ source: 'inventory-card', feedName: card.feedName, unit: card.unit });
    return <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(4, minmax(0, 1fr))' }, gap: 1 }}>
      <Button component={RouterLink} to={cardRegistrationPath(card, '入庫')} disabled={disabled}
        aria-label={`${card.feedName}（${card.unit}）の入庫`} variant="outlined" fullWidth sx={{ minHeight: 44 }}>入庫</Button>
      <Button component={RouterLink} to={cardRegistrationPath(card, '出庫')} disabled={disabled}
        aria-label={`${card.feedName}（${card.unit}）の出庫`} variant="outlined" fullWidth sx={{ minHeight: 44 }}>出庫</Button>
      <Button disabled={disabled} aria-label={`${card.feedName}（${card.unit}）の修正`} variant="outlined" fullWidth
        onClick={() => setCorrectionCard(card)} sx={{ minHeight: 44 }}>修正</Button>
      <Button component={RouterLink} to={`/feed-inventory/stocktake?${stocktakeParams.toString()}`} disabled={disabled || Boolean(receiveError)}
        aria-label={`${card.feedName}（${card.unit}）の棚卸`} variant="outlined" fullWidth sx={{ minHeight: 44 }}>棚卸</Button>
      {canReviewAmount(card) &&
        <Button disabled={disabled||Boolean(receiveError)||recoveryBusy} onClick={()=>void reviewValuation(card)}
          variant="outlined" sx={{gridColumn:'1 / -1',minHeight:44}}>使用金額を確認</Button>}
    </Box>;
  }

  return (
    <Stack spacing={2}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ xs: 'stretch', sm: 'center' }}>
        <Typography variant="h5" fontWeight={800} sx={{ flexGrow: 1 }}>飼料在庫管理</Typography>
        <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
          <Button component={RouterLink} to="/feed-inventory/new?source=feed-document" variant="outlined" sx={{ minHeight: 44 }}>納品書・請求書から入力</Button>
          <Button component={RouterLink} to="/feed-inventory/new" variant="contained">入出庫を記録</Button>
        </Stack>
      </Stack>

      <Button component="a" href="#purchase-history" sx={{alignSelf:"flex-start"}}>入出庫履歴・経費確認へ</Button>
      {receiveError && <Alert severity="warning" action={<Button color="inherit" disabled={loading} onClick={() => void loadInventory()}>再確認</Button>}>{receiveError}</Alert>}
      {success && <Alert severity="success">{success}</Alert>}

      <Card><CardContent>
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} alignItems={{ md: 'center' }} sx={{ mb: 1.5 }}>
          <Box sx={{ flexGrow: 1 }}>
            <Typography variant="h6" fontWeight={800}>在庫状況</Typography>
            <Typography variant="body2" color="text.secondary">飼料ごとの現在在庫</Typography>
          </Box>
          <Box>
            <Typography color="text.secondary" variant="body2">飼料数</Typography>
            <Typography fontWeight={800}>{inventoryStatusCount}種類</Typography>
          </Box>
        </Stack>

        {inventoryStatusCount === 0 ? (
          <Typography color="text.secondary">在庫記録はありません。</Typography>
        ) : (
          <Grid container spacing={1}>
            {weightInventoryStatuses.map((status) => {
              const cost = inventoryCost(rows, status.feedName, 'kg');
              const bagEquivalent = status.bagWeightKg && numberValue(status.bagWeightKg) > 0
                ? status.quantityKg / numberValue(status.bagWeightKg)
                : null;
              return <Grid item xs={12} sm={6} md={4} key={status.key}><Card variant="outlined"><CardContent sx={{ p: 1.5, '&:last-child': { pb: 1.5 } }}><Stack spacing={1.25}>
                <Stack direction="row" alignItems="center"><Typography fontWeight={900} sx={{ flexGrow: 1 }}>{status.feedName}</Typography><Chip label="kg換算" size="small" variant="outlined" /></Stack>
                {cost.issue && <Alert severity="warning" sx={{ py: 0 }}>{cost.issue === 'stock-shortage'
                  ? '過去に在庫が不足しています。入庫日・数量を確認してください。金額は未確定です。'
                  : cost.issue === 'sync-unconfirmed' ? '同期を確認できていません。同期後に金額を確認してください。' : '入庫数量と金額の記録を確認してください。金額は未確定です。'}</Alert>}
                <Grid container spacing={1}>
                  <Grid item xs={4}>
                    <Typography variant="caption" color="text.secondary">現在在庫</Typography>
                    <Typography fontWeight={900}>{status.quantityKg.toLocaleString('ja-JP', { maximumFractionDigits: 3 })}kg</Typography>
                    {bagEquivalent !== null && (
                      <Typography variant="caption" color="text.secondary">
                        約{bagEquivalent.toLocaleString('ja-JP', { maximumFractionDigits: 2 })}袋相当（1袋{numberValue(status.bagWeightKg).toLocaleString('ja-JP')}kg）
                      </Typography>
                    )}
                  </Grid>
                  <Grid item xs={4}><Typography variant="caption" color="text.secondary">平均単価（税抜）</Typography><Typography fontWeight={700}>{averageCostLabel(cost.averageUnitCost, cost.costUnit,cost.quantityOnHand)}</Typography></Grid>
                  <Grid item xs={4}><Typography variant="caption" color="text.secondary">在庫金額（税抜）</Typography><Typography fontWeight={800}>{inventoryValueLabel(cost.inventoryValue)}</Typography></Grid>
                </Grid>
                {cardActions({ ...status, unit: 'kg' })}
              </Stack></CardContent></Card></Grid>;
            })}
            {rollInventoryStatuses.map((status) => {
              const cost = inventoryCost(rows, status.feedName, 'ロール');
              return <Grid item xs={12} sm={6} md={4} key={status.key}><Card variant="outlined"><CardContent sx={{ p: 1.5, '&:last-child': { pb: 1.5 } }}><Stack spacing={1.25}>
                <Stack direction="row" alignItems="center"><Typography fontWeight={900} sx={{ flexGrow: 1 }}>{status.feedName}</Typography><Chip label="ロール" size="small" variant="outlined" /></Stack>
                {cost.issue && <Alert severity="warning" sx={{ py: 0 }}>{cost.issue === 'stock-shortage'
                  ? '過去に在庫が不足しています。入庫日・数量を確認してください。金額は未確定です。'
                  : cost.issue === 'sync-unconfirmed' ? '同期を確認できていません。同期後に金額を確認してください。' : '入庫数量と金額の記録を確認してください。金額は未確定です。'}</Alert>}
                <Grid container spacing={1}>
                  <Grid item xs={4}><Typography variant="caption" color="text.secondary">現在在庫</Typography><Typography fontWeight={900}>{status.quantity.toLocaleString('ja-JP')}ロール</Typography></Grid>
                  <Grid item xs={4}><Typography variant="caption" color="text.secondary">平均単価（税抜）</Typography><Typography fontWeight={700}>{averageCostLabel(cost.averageUnitCost, cost.costUnit,cost.quantityOnHand)}</Typography></Grid>
                  <Grid item xs={4}><Typography variant="caption" color="text.secondary">在庫金額（税抜）</Typography><Typography fontWeight={800}>{inventoryValueLabel(cost.inventoryValue)}</Typography></Grid>
                </Grid>
                
                {cardActions({ ...status, unit: 'ロール' })}
              </Stack></CardContent></Card></Grid>;
            })}
            {countInventoryStatuses.map((status) => {
              const cost = inventoryCost(rows, status.feedName, status.unit);
              return <Grid item xs={12} sm={6} md={4} key={status.key}><Card variant="outlined"><CardContent sx={{ p: 1.5, '&:last-child': { pb: 1.5 } }}><Stack spacing={1.25}>
                <Stack direction="row" alignItems="center"><Typography fontWeight={900} sx={{ flexGrow: 1 }}>{status.feedName}</Typography><Chip label={status.unit} size="small" variant="outlined" /></Stack>
                {cost.issue && <Alert severity="warning" sx={{ py: 0 }}>{cost.issue === 'stock-shortage'
                  ? '過去に在庫が不足しています。入庫日・数量を確認してください。金額は未確定です。'
                  : cost.issue === 'sync-unconfirmed' ? '同期を確認できていません。同期後に金額を確認してください。' : '入庫数量と金額の記録を確認してください。金額は未確定です。'}</Alert>}
                <Grid container spacing={1}>
                  <Grid item xs={4}><Typography variant="caption" color="text.secondary">現在在庫</Typography><Typography fontWeight={900}>{status.quantity.toLocaleString('ja-JP')}{status.unit}</Typography></Grid>
                  <Grid item xs={4}><Typography variant="caption" color="text.secondary">平均単価（税抜）</Typography><Typography fontWeight={700}>{averageCostLabel(cost.averageUnitCost, cost.costUnit,cost.quantityOnHand)}</Typography></Grid>
                  <Grid item xs={4}><Typography variant="caption" color="text.secondary">在庫金額（税抜）</Typography><Typography fontWeight={800}>{inventoryValueLabel(cost.inventoryValue)}</Typography></Grid>
                </Grid>
                
                {cardActions(status)}
              </Stack></CardContent></Card></Grid>;
            })}
          </Grid>
        )}
      </CardContent></Card>

      <Stack id="purchase-history" ref={purchaseHistoryRef} direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ sm: 'center' }} sx={{ scrollMarginTop: 96 }}>
        <Box sx={{ flexGrow: 1 }}>
          <Typography variant="h6" fontWeight={800}>入出庫履歴</Typography>
          <Typography variant="body2" color="text.secondary">「︙」から記録の修正・削除・購入経費の確認ができます。</Typography>
        </Box>
        <Box sx={{ minWidth: 90 }}>
          <Typography color="text.secondary" variant="body2">表示件数</Typography>
          <Typography fontWeight={800}>{filteredRows.length}件{hasFilter ? `／全${rows.length}件` : ''}</Typography>
        </Box>
      </Stack>

      <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
          <Button variant="outlined" onClick={() => setSearchOpen((v) => !v)}>{searchOpen ? '検索を閉じる' : hasFilter ? '検索・絞り込み中' : '検索・絞り込み'}</Button>
          <Button variant="outlined" onClick={() => downloadFeedInventoryCsv(filteredRows, uncertain)} disabled={filteredRows.length === 0}>CSV出力</Button>
      </Stack>
      {searchOpen && (
        <Card><CardContent sx={{ py: 1.5 }}><Stack spacing={1}>
          <Typography fontWeight={700} color="text.secondary">検索・絞り込み</Typography>
          <Grid container spacing={1}>
            <Grid item xs={12} md={6}><TextField label="キーワード検索" placeholder="日付、飼料名、区分、仕入先、メモなど" value={keyword} onChange={(e) => setKeyword(e.target.value)} fullWidth size="small" /></Grid>
            <Grid item xs={12} md={3}><TextField select label="区分" value={transactionTypeFilter} onChange={(e) => setTransactionTypeFilter(e.target.value)} fullWidth size="small"><MenuItem value="">すべて</MenuItem>{feedInventoryTransactionTypeOptions.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}</TextField></Grid>
            <Grid item xs={12} md={3}><TextField select label="単位" value={unitFilter} onChange={(e) => setUnitFilter(e.target.value)} fullWidth size="small"><MenuItem value="">すべて</MenuItem>{feedInventoryUnitOptions.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}</TextField></Grid>
            <Grid item xs={12} md={3}><TextField label="開始日" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} fullWidth size="small" InputLabelProps={{ shrink: true }} /></Grid>
            <Grid item xs={12} md={3}><TextField label="終了日" type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} fullWidth size="small" InputLabelProps={{ shrink: true }} /></Grid>
            <Grid item xs={12} md={6}><Stack direction="row" spacing={1} alignItems="center" sx={{ height: '100%' }}><Button variant="outlined" onClick={clearFilters} disabled={!hasFilter} size="small">条件クリア</Button>{hasFilter && <Typography color="text.secondary">条件あり：{filteredRows.length}件表示中</Typography>}</Stack></Grid>
          </Grid>
        </Stack></CardContent></Card>
      )}

      {loading && <Typography>読み込み中...</Typography>}
      {error && <Alert severity="error">{error}</Alert>}
      {!loading && !error && filteredRows.length === 0 && <Alert severity="success">条件に合う飼料在庫記録はありません。</Alert>}

      {!loading && !error && filteredRows.length > 0 && <>
        <Stack spacing={1.25} sx={{ display: { xs: 'flex', md: 'none' } }}>
          {filteredRows.map((row) => <Card key={row.id} variant="outlined"><CardContent sx={{ p: 1.5, '&:last-child': { pb: 1.5 } }}><Stack spacing={1.25}>
            <Stack direction="row" spacing={1} alignItems="flex-start"><Box sx={{ flexGrow: 1 }}><Typography fontWeight={800}>{value(row.feedName)}</Typography><Typography variant="body2" color="text.secondary">{value(row.transactionDate)}</Typography></Box><Chip size="small" color={transactionColor(row.transactionType) as any} label={value(row.transactionType)} /><IconButton size="small" aria-label="その他の操作" onClick={(event) => openMobileMenu(event.currentTarget, row)}><MoreVertIcon /></IconButton></Stack>
            <Grid container spacing={1}><Grid item xs={6}><Typography variant="caption" color="text.secondary">数量</Typography><Typography fontWeight={700}>{inventoryQuantity(row)}</Typography></Grid><Grid item xs={6}><Typography variant="caption" color="text.secondary">{row.transactionType==='出庫'?'使用金額（税抜）':row.transactionType==='入庫'&&row.sourceType!=='homegrown'?'購入金額（税込）':'金額'}</Typography><Typography fontWeight={700}>{outboundCostUncertain(row, uncertain) ? '未確定' : yen(row.totalPrice)}</Typography></Grid><Grid item xs={6}><Typography variant="caption" color="text.secondary">単価</Typography><Typography>{outboundCostUncertain(row, uncertain) ? '未確定' : yen(row.unitPrice)}</Typography></Grid><Grid item xs={6}><Typography variant="caption" color="text.secondary">入庫元</Typography><Typography>{row.transactionType === '入庫' && row.sourceType === 'homegrown' ? '自家製' : value(row.supplier)}</Typography></Grid></Grid>
            {row.memo && <Box sx={{ pt: 1, borderTop: 1, borderColor: 'divider' }}><Typography variant="caption" color="text.secondary">メモ</Typography><Typography sx={{ whiteSpace: 'pre-wrap' }}>{row.memo}</Typography></Box>}
            {canManageIndividualQuantity(row) && <Button variant="outlined" fullWidth onClick={() => openAllocation(row)}>個体別内訳</Button>}
          </Stack></CardContent></Card>)}
        </Stack>

        <Menu anchorEl={mobileMenuAnchor} open={Boolean(mobileMenuAnchor)} onClose={closeMobileMenu}>
          {mobileMenuRow && canReviewPurchaseExpense(mobileMenuRow) && <MenuItem onClick={() => { const row = mobileMenuRow; closeMobileMenu(); setExpenseRecord(row); }}>経費を確認・登録</MenuItem>}
          {mobileMenuRow && canManageIndividualQuantity(mobileMenuRow) && <MenuItem onClick={() => { const row = mobileMenuRow; closeMobileMenu(); if (row) openAllocation(row); }}>個体別内訳</MenuItem>}
          <MenuItem component={RouterLink} to={mobileMenuRow ? `/feed-inventory/${mobileMenuRow.id}/edit` : '/feed-inventory'} onClick={closeMobileMenu}>記録を修正</MenuItem>
          <MenuItem onClick={() => { const row = mobileMenuRow; closeMobileMenu(); if (row) void handleDelete(row); }} sx={{ color: 'error.main' }}>削除</MenuItem>
        </Menu>

        <Card sx={{ display: { xs: 'none', md: 'block' } }}><CardContent sx={{ p: 0, '&:last-child': { pb: 0 } }}><TableContainer><Table size="small"><TableHead><TableRow>
          <TableCell sx={{ width: 130, whiteSpace: 'nowrap' }}>入出庫日</TableCell>
          <TableCell sx={{ minWidth: 200 }}>飼料名</TableCell>
          <TableCell sx={{ width: 90, whiteSpace: 'nowrap' }}>区分</TableCell>
          <TableCell align="right" sx={{ width: 120, whiteSpace: 'nowrap' }}>数量</TableCell>
          <TableCell align="right" sx={{ width: 110, whiteSpace: 'nowrap' }}>単価</TableCell>
          <TableCell align="right" sx={{ width: 130, whiteSpace: 'nowrap' }}>金額</TableCell>
          <TableCell sx={{ minWidth: 140 }}>入庫元</TableCell>
          <TableCell align="right" sx={{ width: 160, whiteSpace: 'nowrap' }}>操作</TableCell>
        </TableRow></TableHead><TableBody>
          {filteredRows.map((row) => <TableRow key={row.id} hover>
            <TableCell sx={{ whiteSpace: 'nowrap', fontWeight: 700 }}>{value(row.transactionDate)}</TableCell>
            <TableCell><Typography fontWeight={800}>{value(row.feedName)}</Typography></TableCell>
            <TableCell sx={{ whiteSpace: 'nowrap' }}><Chip size="small" color={transactionColor(row.transactionType) as any} label={value(row.transactionType)} /></TableCell>
            <TableCell align="right" sx={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{inventoryQuantity(row)}</TableCell>
            <TableCell align="right" sx={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{outboundCostUncertain(row, uncertain) ? '未確定' : yen(row.unitPrice)}</TableCell>
            <TableCell align="right" sx={{ whiteSpace: 'nowrap', fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{outboundCostUncertain(row, uncertain) ? '未確定' : yen(row.totalPrice)}</TableCell>
            <TableCell>{row.transactionType === '入庫' && row.sourceType === 'homegrown' ? '自家製' : value(row.supplier)}</TableCell>
            <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
              <Stack direction="row" spacing={0.5} justifyContent="flex-end" alignItems="center">
                {canManageIndividualQuantity(row) && <Button variant="outlined" size="small" onClick={() => openAllocation(row)} sx={{ minWidth: 0, px: 1.25 }}>個体別内訳</Button>}
                <IconButton size="small" aria-label="その他の操作" onClick={(event) => openMobileMenu(event.currentTarget, row)}>
                  <MoreVertIcon fontSize="small" />
                </IconButton>
              </Stack>
            </TableCell>
          </TableRow>)}
        </TableBody></Table></TableContainer></CardContent></Card>
      </>}

      {recoveryError && <Alert severity="warning">{recoveryError}</Alert>}
      <Dialog open={Boolean(recoveryPreview)} onClose={()=>{if(!recoveryBusy)setRecoveryPreview(null);}} fullWidth maxWidth="sm">
        <DialogTitle>未確定の使用金額</DialogTitle>
        <DialogContent>
          <Alert severity="info">入出庫数量と確定済みの金額は変えません。入庫記録を確認できた出庫の金額だけを更新します。</Alert>
          {recoveryPreview?.changes.map(change=>{
            const row=recoveryPreview.localRows.find(r=>r.id===change.id||r.syncRecordId===change.id||'feed-inventory:'+r.id===change.id);
            return <Box key={change.id} sx={{py:1}}>
            <Typography>{row ? row.transactionDate+' 出庫 '+inventoryQuantity(row) : '対象出庫'}：{change.usedCost.toLocaleString('ja-JP',{maximumFractionDigits:2})}円</Typography>
            <Typography color="text.secondary" variant="body2">平均単価 {change.averageUnitCost.toLocaleString('ja-JP',{maximumFractionDigits:2})}円/{recoveryPreview.unit}</Typography>
          </Box>;})}
        </DialogContent>
        <DialogActions><Button disabled={recoveryBusy} onClick={()=>setRecoveryPreview(null)}>キャンセル</Button>
          <Button disabled={recoveryBusy} variant="contained" onClick={()=>void applyValuation()}>金額を確定</Button></DialogActions>
      </Dialog>
      <Dialog open={Boolean(correctionCard)} onClose={() => setCorrectionCard(null)} fullWidth maxWidth="sm">
        <DialogTitle>{correctionCard?.feedName}の記録を修正（{correctionCard?.unit === 'kg' ? 'kg・袋' : correctionCard?.unit}）</DialogTitle>
        <DialogContent dividers>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>修正する入出庫・調整記録を選択してください。</Typography>
          <Stack spacing={1}>
            {correctionRows.map(row => <Stack key={row.id} direction="row" spacing={1} alignItems="center"
              sx={{ borderBottom: 1, borderColor: 'divider', pb: 1 }}>
              <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                <Typography fontWeight={700}>{value(row.transactionDate)}</Typography>
                <Typography variant="body2">{row.transactionType} ／ {inventoryQuantity(row)}{row.memo ? ` ／ ${row.memo}` : ''}</Typography>
              </Box>
              <Button component={RouterLink} to={`/feed-inventory/${row.id}/edit`} variant="outlined"
                onClick={() => setCorrectionCard(null)} sx={{ minHeight: 44, flexShrink: 0 }}>記録を修正</Button>
            </Stack>)}
            {correctionRows.length === 0 && <Typography color="text.secondary">該当する記録はありません。</Typography>}
          </Stack>
        </DialogContent>
        <DialogActions><Button onClick={() => setCorrectionCard(null)} sx={{ minHeight: 44 }}>閉じる</Button></DialogActions>
      </Dialog>

      <FeedPurchaseExpenseDialog record={expenseRecord} onClose={() => setExpenseRecord(null)}
        onSaved={() => setSuccess('飼料購入と経費を関連付けました。経費管理・月別収支で確認できます。')} />

      <Dialog open={Boolean(allocationRow)} onClose={closeAllocation} fullWidth maxWidth="md">
        <DialogTitle>個体別給与量</DialogTitle>
        <DialogContent dividers>
          {allocationRow?.costing ? <Stack spacing={2}>
            <Alert severity="info">FarmProが日齢から自動計算します。日齢区分の比率や、各個体の給与量は必要に応じて修正できます。</Alert>
            <Grid container spacing={1.5}>
              <Grid item xs={12} sm={4}><Typography variant="body2" color="text.secondary">飼料</Typography><Typography fontWeight={700}>{allocationRow.feedName}</Typography></Grid>
              <Grid item xs={12} sm={4}><Typography variant="body2" color="text.secondary">出庫数量</Typography><Typography fontWeight={700}>{formatAllocationNumber(allocationRow.costing.usedQuantity)}{allocationRow.costing.costUnit}</Typography></Grid>
              <Grid item xs={12} sm={4}><Typography variant="body2" color="text.secondary">個体合計</Typography><Typography fontWeight={800}>{formatAllocationNumber(allocationDraftTotal)}{allocationRow.costing.costUnit}</Typography></Grid>
            </Grid>

            {allocationRow.costing.targetType === 'calfGroup' && <Card variant="outlined"><CardContent>
              <Typography fontWeight={800} sx={{ mb: 1 }}>日齢別の按分比率</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>初期値は 1・2・3・4 です。数字を変えると個体の給与量を自動で再計算します。</Typography>
              <Grid container spacing={1}>
                <Grid item xs={6} sm={3}><TextField label="0〜30日齢" type="number" value={ageSettingsDraft.age0To30} onChange={(e) => updateAgeSetting('age0To30', e.target.value)} fullWidth size="small" inputProps={{ min: 0, step: 'any' }} /></Grid>
                <Grid item xs={6} sm={3}><TextField label="31〜60日齢" type="number" value={ageSettingsDraft.age31To60} onChange={(e) => updateAgeSetting('age31To60', e.target.value)} fullWidth size="small" inputProps={{ min: 0, step: 'any' }} /></Grid>
                <Grid item xs={6} sm={3}><TextField label="61〜90日齢" type="number" value={ageSettingsDraft.age61To90} onChange={(e) => updateAgeSetting('age61To90', e.target.value)} fullWidth size="small" inputProps={{ min: 0, step: 'any' }} /></Grid>
                <Grid item xs={6} sm={3}><TextField label="91日齢以上" type="number" value={ageSettingsDraft.age91Plus} onChange={(e) => updateAgeSetting('age91Plus', e.target.value)} fullWidth size="small" inputProps={{ min: 0, step: 'any' }} /></Grid>
              </Grid>
            </CardContent></Card>}

            {allocationError && <Alert severity="error">{allocationError}</Alert>}
            <Stack spacing={1}>
              <Typography fontWeight={800}>個体別給与量</Typography>
              {allocationRow.costing.allocations.map((item) => {
                const ageDays = inferredAgeDays(item);
                const raw = allocationDraft[allocationDraftKey(item)] ?? '';
                const quantity = Number(raw);
                const cost = Number.isFinite(quantity) ? quantity * allocationRow.costing!.averageUnitCost : 0;
                return <Box key={`${item.animalType}-${item.animalId}`} sx={{ p: 1.25, border: 1, borderColor: 'divider', borderRadius: 1.5 }}>
                  <Grid container spacing={1} alignItems="center">
                    <Grid item xs={12} sm={4}><Typography fontWeight={800}>{item.animalName || '名称未登録'}</Typography><Typography variant="body2" color="text.secondary">耳標 {item.earTag || '-'}{item.animalType === 'calf' ? ` ／ ${ageDays}日齢` : ''}</Typography></Grid>
                    <Grid item xs={7} sm={4}><TextField label="給与量" value={raw} onChange={(e) => { setAllocationDraft((current) => ({ ...current, [allocationDraftKey(item)]: e.target.value })); setAllocationError(''); }} type="number" size="small" fullWidth inputProps={{ min: 0, step: 'any' }} InputProps={{ endAdornment: <Typography color="text.secondary">{allocationRow.costing?.costUnit}</Typography> }} /></Grid>
                    <Grid item xs={5} sm={4}><Typography variant="body2" color="text.secondary">給与飼料費</Typography><Typography fontWeight={800}>{outboundCostUncertain(allocationRow, uncertain) ? '未確定' : Math.round(cost).toLocaleString('ja-JP') + '円'}</Typography></Grid>
                  </Grid>
                </Box>;
              })}
            </Stack>
          </Stack> : <Alert severity="info">個体別給与量を計算できる対象牛がいません。</Alert>}
        </DialogContent>
        <DialogActions><Button onClick={closeAllocation} disabled={allocationSaving}>キャンセル</Button><Button variant="contained" onClick={() => void saveAllocation()} disabled={allocationSaving || !allocationRow?.costing || !allocationHasChanges}>{allocationSaving ? '保存中...' : '変更を保存'}</Button></DialogActions>
      </Dialog>
    </Stack>
  );
}

