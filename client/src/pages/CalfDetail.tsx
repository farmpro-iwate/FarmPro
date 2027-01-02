import { feedingAlertCalfLink, resolveFeedingAlertCalf, type FeedingAlertCalfLink } from '../services/feedingAlertCalfIdentity';
import { getAnimalActivityItems } from '../utils/activityRegistration';
import { useEffect, useMemo, useState } from 'react';
import { AnimalActivityRecords } from '../components/AnimalActivityRecords';
import { QrAnimalLabelButton } from '../components/QrAnimalLabelButton';
import { resolveTreatmentAnimal, TreatmentHistoryPanel } from '../components/TreatmentHistory';
import { AnimalLifecycleCard } from '../components/AnimalLifecycleCard';
import { isAnimalBreedingInactive, isAnimalDeceased } from '../utils/animalLifecycle';
import { animalLifecycleLabel } from '../utils/animalLifecycleDisplay';
import { Link as RouterLink, useLocation, useParams } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Divider,
  Grid,
  MenuItem,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import type { Calf } from '../types/calf';
import { ageDaysJst } from '../utils/jstCalendarAge';
import { getAllRecords, getRecordById } from '../storage/repository';
import type { StoredRecord } from '../storage/types';
import { promoteCalf, registerCalfEarTag, registerCalfName } from '../services/calfApi';
import { getAnimalFeedCostTotal } from '../services/feedInventoryApi';
import { getAnimalExpenseTotals, getExpensesList, type ExpenseRecord, type AnimalExpenseTotals } from '../services/expensesApi';
import { expenseAnimalMatchForLedger } from '../services/expenseAnimalLink';
import { selectUniqueHistorySale } from '../services/legacyHistoryAnimal';
import { getCalfYearlyFarmExpenseAllocation } from '../services/farmExpenseAllocation';
import { getAllFarmExpenseAllocation } from '../services/allFarmExpenseAllocation';
import {
  getBreedingCattleAcquisitionAllocationForCalf,
  type BreedingCattleAcquisitionAllocationResult,
} from '../services/breedingCattleAcquisitionAllocation';
import { getSalesList, type SaleProductionCostBreakdownSnapshot, type SaleRecord } from '../services/salesApi';
import { assertFeedingAlertActionSyncContext, fetchFeedingAlertActions, getFeedingAlertActionSyncContext } from '../services/feedingAlertActionsApi';
import { formatSex } from '../utils/sex';
import { getTreatmentList } from '../services/treatmentApi';
import type { Treatment } from '../types/treatment';
import { getVaccineList } from '../services/vaccineApi';
import type { Vaccine } from '../types/vaccine';
import { getSavedSettlement, type SavedSettlement } from '../services/manualSettlementSave';
import { getCloudSettlementDetails, type CloudSettlementDetails } from '../services/cloudSettlementStatus';
import { confirmVaccineDeductionLink, getVaccineDeductionLinks, type VaccineDeductionLink } from '../services/vaccineDeductionLinksApi';

type FeedingAlertAction = StoredRecord & FeedingAlertCalfLink & {
  id: string;
  actionDate?: string;
  calfId?: string | number;
  calfName?: string;
  ageDays?: string | number;
  alertType?: string;
  actionType?: string;
  status?: string;
  nextCheckDate?: string;
  memo?: string;
};

type CalfStoryItem = { id: string; date: string; category: string; title: string; detail: string; to?: string; listPath?: string };

type FeedingGuide = StoredRecord & {
  id: string | number;
  ageDays?: string | number;
  stageName?: string;
  starterKg?: string | number;
  growingFeedKg?: string | number;
  roughageKg?: string | number;
  memo?: string;
};

const emptyAcquisitionAllocation: BreedingCattleAcquisitionAllocationResult = { amount: 0, allocationParity: 7 };

function value(v: unknown) {
  if (v === null || v === undefined || v === '') return '-';
  return String(v);
}

function ageDaysFromBirthday(birthday?: string, at?: string) {
  return ageDaysJst(birthday, at);
}

function calfNameOf(calf: Calf | null) {
  if (!calf) return '';
  return String(calf.name || calf.calfNumber || '');
}

function statusColor(status: string) {
  if (status.includes('済み')) return 'success';
  if (status.includes('対応中')) return 'warning';
  if (status.includes('様子見')) return 'info';
  if (status.includes('再確認')) return 'error';
  return 'default';
}

function alertColor(alertType: string) {
  if (alertType.includes('不足')) return 'warning';
  if (alertType.includes('多め')) return 'error';
  if (alertType.includes('実績なし')) return 'info';
  return 'default';
}

function nearestGuide(ageDays: number | null, guides: FeedingGuide[]) {
  if (ageDays === null || guides.length === 0) return null;
  return [...guides].sort((a, b) => {
    const da = Math.abs(Number(a.ageDays || 0) - ageDays);
    const db = Math.abs(Number(b.ageDays || 0) - ageDays);
    return da - db;
  })[0];
}

function newActionLink(calf: Calf | null, ageDays: number | null) {
  const params = new URLSearchParams();
  params.set('calfId', String(calf?.id || ''));
  params.set('calfName', calfNameOf(calf));
  if (calf) for (const [key, value] of Object.entries(feedingAlertCalfLink(calf))) params.set(key, value);
  params.set('ageDays', ageDays === null ? '' : String(ageDays));
  params.set('alertType', 'その他');
  params.set('memo', '子牛情報から登録');
  return `/feeding-alert-actions/new?${params.toString()}`;
}


function feedingMethodLabel(method?: string) {
  if (method === '母乳哺育') return '自然哺育（母牛から哺乳）';
  if (method === '人工哺育') return '人工哺育（ミルク哺育）';
  return method || '-';
}

function hasFixedCost(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function fixedCostText(value: unknown) {
  return hasFixedCost(value) ? `${Math.round(value).toLocaleString('ja-JP')}円` : '要確認';
}

function SoldCalfCostChart({ sale }: { sale: SaleRecord }) {
  const breakdown = sale.productionCostBreakdownSnapshot as (SaleProductionCostBreakdownSnapshot & { farmCommon?: number; adjustment?: number }) | undefined;
  const salePrice = Number(sale.salePrice || 0);
  const productionCost = Number(sale.productionCostSnapshot || 0);
  const profit = Number(sale.profitSnapshot || 0);

  if (!hasFixedCost(sale.productionCostSnapshot) || !hasFixedCost(sale.profitSnapshot)) return <Alert severity="warning">販売時の生産費・利益は未確定です。販売記録は保持されています。</Alert>;
  if (!breakdown) return <Alert severity="info">販売時の生産費内訳がまだありません。個体の原価を確認してから販売記録を更新してください。</Alert>;

  const baseCost = Number(breakdown.acquisition || 0) + Number(breakdown.feed || 0) + Number(breakdown.medical || 0) + Number(breakdown.breeding || 0) + Number(breakdown.other || 0) + Number(breakdown.farmCommon || 0);
  const adjustment = breakdown.adjustment === undefined ? Math.round(productionCost - baseCost) : Number(breakdown.adjustment || 0);
  const items = [
    { key: 'acquisition', label: '母牛取得原価配賦', amount: Number(breakdown.acquisition || 0), color: '#1565c0' },
    { key: 'feed', label: '飼料費', amount: Number(breakdown.feed || 0), color: '#2e7d32' },
    { key: 'medical', label: '診療・医薬品費', amount: Number(breakdown.medical || 0), color: '#8e24aa' },
    { key: 'breeding', label: '繁殖費', amount: Number(breakdown.breeding || 0), color: '#ef6c00' },
    { key: 'other', label: 'その他経費', amount: Number(breakdown.other || 0), color: '#546e7a' },
    { key: 'farmCommon', label: '農場共通経費', amount: Number(breakdown.farmCommon || 0), color: '#00838f' },
    { key: 'adjustment', label: '販売時調整額', amount: adjustment, color: '#6d4c41' },
    { key: 'profit', label: profit >= 0 ? '利益' : '損失', amount: Math.max(0, profit), color: '#f9a825' },
  ];
  const positiveItems = items.filter((item) => item.amount > 0);
  const chartTotal = positiveItems.reduce((sum, item) => sum + item.amount, 0);
  let cursor = 0;
  const gradientParts = positiveItems.map((item) => {
    const start = chartTotal > 0 ? (cursor / chartTotal) * 360 : 0;
    cursor += item.amount;
    const end = chartTotal > 0 ? (cursor / chartTotal) * 360 : 0;
    return `${item.color} ${start}deg ${end}deg`;
  });

  return (
    <Card variant="outlined"><CardContent sx={{ py: 1.25, '&:last-child': { pb: 1.25 } }}><Stack spacing={1}>
      <Stack spacing={0.2}><Typography fontWeight={900}>販売額の内訳</Typography><Typography variant="body2" color="text.secondary">販売時に固定した生産費の内訳と利益です。</Typography></Stack>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={2.5} alignItems="center">
        <Box aria-label="販売額の内訳円グラフ" sx={{ width: { xs: 210, sm: 240 }, height: { xs: 210, sm: 240 }, borderRadius: '50%', background: gradientParts.length > 0 ? `conic-gradient(${gradientParts.join(', ')})` : '#e0e0e0', position: 'relative', flexShrink: 0, '&::after': { content: '""', position: 'absolute', inset: '25%', borderRadius: '50%', backgroundColor: 'background.paper' } }}>
          <Stack alignItems="center" justifyContent="center" sx={{ position: 'absolute', inset: 0, zIndex: 1, textAlign: 'center' }}><Typography variant="body2" color="text.secondary">販売額</Typography><Typography variant="h6" fontWeight={900}>{Math.round(salePrice).toLocaleString('ja-JP')}円</Typography></Stack>
        </Box>
        <Stack spacing={0.75} sx={{ width: '100%', maxWidth: 600 }}>
          {items.map((item) => <Stack key={item.key} direction="row" spacing={1} alignItems="center" justifyContent="space-between"><Stack direction="row" spacing={0.8} alignItems="center"><Box sx={{ width: 14, height: 14, borderRadius: 0.5, backgroundColor: item.color, flexShrink: 0 }} /><Typography>{item.label}</Typography></Stack><Typography fontWeight={800}>{Math.round(item.key === 'profit' ? profit : item.amount).toLocaleString('ja-JP')}円</Typography></Stack>)}
          <Divider /><Stack direction="row" justifyContent="space-between"><Typography fontWeight={900}>生産費合計</Typography><Typography fontWeight={900}>{Math.round(productionCost).toLocaleString('ja-JP')}円</Typography></Stack><Stack direction="row" justifyContent="space-between"><Typography fontWeight={900}>利益</Typography><Typography fontWeight={900}>{Math.round(profit).toLocaleString('ja-JP')}円</Typography></Stack>
        </Stack>
      </Stack>
    </Stack></CardContent></Card>
  );
}

export function CalfDetail() {
  const params = useParams();
  const location = useLocation();
  const openedForQrRecording = new URLSearchParams(location.search).get('qrAction') === 'record';
  const calfId = String(params.id || '');
  const [calf, setCalf] = useState<Calf | null>(null);
  const [actions, setActions] = useState<FeedingAlertAction[]>([]);
  const [actionCalfLedger, setActionCalfLedger] = useState<Calf[]>([]);
  const [guides, setGuides] = useState<FeedingGuide[]>([]);
  const [treatments, setTreatments] = useState<Treatment[]>([]);
  const [vaccines, setVaccines] = useState<Vaccine[]>([]);
  const [vaccineError, setVaccineError] = useState('');
  const [treatmentError, setTreatmentError] = useState('');
  const [soldSale, setSoldSale] = useState<SaleRecord | null>(null);
  const [saleIdentityHold, setSaleIdentityHold] = useState(false);
  const [localSettlement, setLocalSettlement] = useState<SavedSettlement | null>(null);
  const [settlementReadError, setSettlementReadError] = useState(false);
  const [cloudSettlement, setCloudSettlement] = useState<CloudSettlementDetails | null>(null);
  const [cloudSettlementState, setCloudSettlementState] = useState<'idle' | 'loading' | 'available' | 'missing' | 'error'>('idle');
  const [deductionLinks, setDeductionLinks] = useState<VaccineDeductionLink[]>([]);
  const [deductionLinkError, setDeductionLinkError] = useState('');
  const [selectedDeduction, setSelectedDeduction] = useState('');
  const [selectedVaccines, setSelectedVaccines] = useState<string[]>([]);
  const [linkSaving, setLinkSaving] = useState(false);
  const [feedCostTotal, setFeedCostTotal] = useState<number | null>(null);
  const [expenseTotals, setExpenseTotals] = useState<AnimalExpenseTotals | null>(null);
  const [individualExpenses, setIndividualExpenses] = useState<ExpenseRecord[]>([]);
  const [expenseHistoryError, setExpenseHistoryError] = useState('');
  const [farmExpenseAllocation, setFarmExpenseAllocation] = useState(0);
  const [acquisitionAllocation, setAcquisitionAllocation] = useState<BreedingCattleAcquisitionAllocationResult>(emptyAcquisitionAllocation);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [expandedStoryId, setExpandedStoryId] = useState<string | null>(null);
  const [earTagInput, setEarTagInput] = useState('');
  const [earTagSaving, setEarTagSaving] = useState(false);
  const [earTagMessage, setEarTagMessage] = useState('');
  const [earTagError, setEarTagError] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [nameSaving, setNameSaving] = useState(false);
  const [nameMessage, setNameMessage] = useState('');
  const [nameError, setNameError] = useState('');
  const [promoting, setPromoting] = useState(false);
  const [promotionMessage, setPromotionMessage] = useState('');
  const [promotionError, setPromotionError] = useState('');

  const syncContext = getFeedingAlertActionSyncContext();

  useEffect(() => {
    let active = true;
    const current = () => {
      if (!active) return false;
      try { assertFeedingAlertActionSyncContext(syncContext); return true; }
      catch { return false; }
    };
    async function load() {
      setLoading(true); setActions([]); setActionCalfLedger([]); setError(''); setSoldSale(null); setSaleIdentityHold(false); setFeedCostTotal(null); setExpenseTotals(null); setTreatments([]); setTreatmentError(''); setVaccines([]); setVaccineError(''); setIndividualExpenses([]); setExpenseHistoryError('');
      try {
        const numericId = Number(calfId);
        const recordId = Number.isFinite(numericId) ? numericId : calfId;
        const [calfData, actionsData, guidesData, salesData] = await Promise.all([getRecordById<Calf>('calves', recordId), fetchFeedingAlertActions(), getAllRecords<FeedingGuide>('feedingGuide'), getSalesList().catch(() => null)]);
        if (!current()) return;
        if (!calfData) throw new Error('子牛台帳に該当する子牛が見つかりませんでした。');
        const calfEarTag = String(calfData.calfNumber || '');
        const [feedCost, animalExpenses, allocatedFarmExpense, allocatedAcquisitionCost, treatmentHistory, vaccineRecords] = await Promise.all([
          getAnimalFeedCostTotal('calf', calfId, calfEarTag).catch(() => null),
          getAnimalExpenseTotals('calf', calfId, calfEarTag).catch(() => null),
          Promise.all([getCalfYearlyFarmExpenseAllocation(calfId).catch(() => 0), getAllFarmExpenseAllocation('calf', calfId).catch(() => 0)]).then(([calfOnly, all]) => calfOnly + all),
          getBreedingCattleAcquisitionAllocationForCalf(calfData).catch(() => emptyAcquisitionAllocation),
          getTreatmentList().then(async records => {
            const [cattle, calves] = await Promise.all([getAllRecords('cattle'), getAllRecords<Calf>('calves')]);
            return { records, ledger: {
              cattle, calves: [calfData, ...calves.filter(row => String(row.id) !== String(calfData.id))],
            } };
          }).catch(() => null),
          getVaccineList().catch(() => null),
        ]);
        if (!current()) return;
        if (treatmentHistory) {
          setTreatments(treatmentHistory.records.filter(row => {
            const matched = resolveTreatmentAnimal(row, treatmentHistory.ledger);
            return matched?.kind === 'calf' && String(matched.animal.id) === String(calfData.id);
          }));
        } else setTreatmentError('治療・投薬の履歴を読み込めませんでした。画面を開き直してください。');
        if (vaccineRecords) {
          const calfNumbers = [calfData.calfNumber, calfData.identificationNumber, calfData.temporaryCalfNumber]
            .map(value => String(value || '').trim()).filter(value => value && !value.startsWith('TEMP-'));
          setVaccines(vaccineRecords.filter(row => row.targetType === '子牛' &&
            calfNumbers.includes(String(row.targetNumber || '').trim())));
        } else setVaccineError('ワクチン履歴を確認できませんでした。画面を開き直してください。');
        const calfLedger = treatmentHistory?.ledger.calves ?? await getAllRecords<Calf>('calves').catch(() => []);
        if (!current()) return;
        setFeedCostTotal(feedCost); setExpenseTotals(animalExpenses); setFarmExpenseAllocation(allocatedFarmExpense); setAcquisitionAllocation(allocatedAcquisitionCost); setCalf(calfData); setActionCalfLedger(calfLedger); setActions(actionsData); setGuides(guidesData); const verifiedSale = selectUniqueHistorySale(calfData, calfLedger, salesData);
        setSoldSale(verifiedSale.sale || null); setSaleIdentityHold(verifiedSale.held);
      } catch (err) { if (current()) setError(err instanceof Error ? err.message : '子牛情報を読み込めませんでした。'); }
      finally { if (current()) setLoading(false); }
    }
    void load();
    return () => { active = false; };
  }, [calfId, syncContext.farmId, syncContext.userId, syncContext.token, syncContext.planId, syncContext.cloudEnabled]);

  // Expense history is supplemental: a slow or unavailable expense store must
  // never block the calf chart, treatment history, or feeding records.
  useEffect(() => {
    if (!calf || String(calf.id) !== calfId) return;
    let active = true;
    setIndividualExpenses([]);
    setExpenseHistoryError('');
    void Promise.all([getExpensesList(), getAllRecords<Calf>('calves')]).then(([records, ledger]) => {
      if (!active) return;
      try { assertFeedingAlertActionSyncContext(syncContext); } catch { return; }
      const assessed = records.map(row => ({row, result: expenseAnimalMatchForLedger(row, ledger, 'calf', String(calf.id), String(calf.calfNumber || ''))}));
      setIndividualExpenses(assessed.filter(entry => entry.result === 'match').map(entry => entry.row));
      if (assessed.some(entry => entry.result === 'uncertain')) setExpenseHistoryError('個体との紐付けを確認できない経費があります。元の記録は経費管理に保持しています。');
    }).catch(() => {
      if (active) setExpenseHistoryError('経費履歴を読み込めませんでした。経費管理で確認してください。');
    });
    return () => { active = false; };
  }, [calf, calfId, syncContext.farmId, syncContext.userId, syncContext.token, syncContext.planId, syncContext.cloudEnabled]);

  useEffect(() => {
    let active = true;
    setLocalSettlement(null);
    setSettlementReadError(false);
    if (soldSale?.id) {
      void getSavedSettlement(soldSale.id)
        .then(value => { if (active) setLocalSettlement(value); })
        .catch(() => { if (active) setSettlementReadError(true); });
    }
    return () => { active = false; };
  }, [soldSale?.id]);

  useEffect(() => {
    let active = true;
    setCloudSettlement(null);
    if (!soldSale?.id || !syncContext.cloudEnabled) {
      setCloudSettlementState('idle');
      return () => { active = false; };
    }
    setCloudSettlementState('loading');
    const cloudSaleId = soldSale.syncRecordId || `sale:${soldSale.id}`;
    void getCloudSettlementDetails(cloudSaleId)
      .then(details => {
        if (!active) return;
        setCloudSettlement(details);
        setCloudSettlementState(details ? 'available' : 'missing');
      })
      .catch(() => { if (active) setCloudSettlementState('error'); });
    return () => { active = false; };
  }, [soldSale?.id, soldSale?.syncRecordId, syncContext.cloudEnabled,
      syncContext.farmId, syncContext.userId, syncContext.token, syncContext.planId]);

  useEffect(() => {
    let active = true;
    setDeductionLinks([]);
    setSelectedDeduction('');
    setSelectedVaccines([]);
    setDeductionLinkError('');
    if (!cloudSettlement || !soldSale?.id || !syncContext.cloudEnabled) return () => { active = false; };
    const saleId = soldSale.syncRecordId || `sale:${soldSale.id}`;
    void getVaccineDeductionLinks(saleId)
      .then(links => { if (active) setDeductionLinks(links); })
      .catch(() => { if (active) setDeductionLinkError('照合済みの関連付けを取得できません。確認結果は保存しないでください。'); });
    return () => { active = false; };
  }, [cloudSettlement, soldSale?.id, soldSale?.syncRecordId, syncContext.cloudEnabled,
      syncContext.farmId, syncContext.userId, syncContext.token]);

  async function handleConfirmDeductionLink() {
    if (!cloudSettlement || !soldSale?.id || !selectedDeduction || selectedVaccines.length === 0 ||
        deductionLinkError || linkSaving) return;
    const index = Number(selectedDeduction);
    const deduction = cloudSettlement.settlement.deductions?.[index];
    const selected = selectedVaccines.map(id => vaccines.find(row => {
      const synced = row as Vaccine & { syncRecordId?: string; cloudUpdatedAt?: string; cloudSyncPending?: boolean };
      return synced.syncRecordId === id && !!synced.cloudUpdatedAt && !synced.cloudSyncPending;
    }));
    if (!deduction || selected.some(row => !row)) return;
    const names = selected.map(row => row!.vaccineName).join('・');
    if (!window.confirm(`精算書の「${deduction.label}」${deduction.amountYen.toLocaleString('ja-JP')}円を「${names}」の接種履歴と関連付けますか？\n金額は分割せず経費は1件のままです。接種日・精算書は変更しません。`)) return;
    setLinkSaving(true);
    setDeductionLinkError('');
    try {
      const saleId = soldSale.syncRecordId || `sale:${soldSale.id}`;
      await confirmVaccineDeductionLink(saleId, index, selectedVaccines);
      setDeductionLinks(await getVaccineDeductionLinks(saleId));
      setSelectedDeduction('');
      setSelectedVaccines([]);
    } catch (error) {
      setDeductionLinkError(error instanceof Error ? error.message : '関連付けを確認できませんでした');
    } finally { setLinkSaving(false); }
  }

  async function handleRegisterEarTag() { setEarTagMessage(''); setEarTagError(''); try { setEarTagSaving(true); const updated = await registerCalfEarTag(calfId, earTagInput); setCalf(updated); setEarTagInput(''); setEarTagMessage(`耳標番号 ${updated.calfNumber} を登録しました。`); } catch (err) { setEarTagError(err instanceof Error ? err.message : '耳標番号を登録できませんでした。'); } finally { setEarTagSaving(false); } }
  async function handleRegisterName() { setNameMessage(''); setNameError(''); try { setNameSaving(true); const updated = await registerCalfName(calfId, nameInput); setCalf(updated); setNameInput(''); setNameMessage(`名号 ${updated.name} を登録しました。`); } catch (err) { setNameError(err instanceof Error ? err.message : '名号を登録できませんでした。'); } finally { setNameSaving(false); } }

  const isTemporaryCalfNumber = calf?.calfNumber?.startsWith('TEMP-') ?? false;
  const displayedEarTag = isTemporaryCalfNumber ? '未装着' : value(calf?.calfNumber);
  
  const nameMissing = !calf?.name || calf.name === '耳標未装着' || calf.name.startsWith('TEMP-');
  const displayedName = nameMissing ? '未登録' : calf?.name;
  const isDeceased = isAnimalDeceased(calf);
  const breedingInactive = isAnimalBreedingInactive(calf);
  const lifecycleLabel = animalLifecycleLabel(calf);
  const ageDays = isDeceased ? (calf?.lifecycle?.death?.date ? ageDaysFromBirthday(calf.birthday, calf.lifecycle.death.date) : null) : ageDaysFromBirthday(calf?.birthday);
  const guide = nearestGuide(ageDays, guides);
  const productionCostTotal = feedCostTotal === null || expenseTotals === null ? null : feedCostTotal + expenseTotals.nonFeedTotal + farmExpenseAllocation + acquisitionAllocation.amount;
  const promotedCattleId = calf?.promotedCattleId;
  const canPromote = Boolean(calf && !breedingInactive && !promotedCattleId && !isTemporaryCalfNumber && !saleIdentityHold && productionCostTotal !== null);
  const isSold = Boolean(soldSale);
  const canRegisterActivity = !isSold && !isDeceased;
  const lifecycleQuery = new URLSearchParams({ animalKind: 'calf', animalId: calfId, returnTo: `/calves/${calfId}` });
  const treatmentQuery = new URLSearchParams({ calfId, targetNumber: calf?.calfNumber || '', targetName: calf?.name || '', returnTo: `/calves/${calfId}` });
  const isWeaned = calf?.weaningStatus === '離乳済み' || Boolean(calf?.weaningDate);
  const usesMilk = calf?.feedingMethod === '人工哺育' || calf?.feedingMethod === '混合哺育';
  const currentMilkAmount = Number(calf?.milkAmount || 0);

  async function handlePromoteCalf() {
    if (!calf || calf.promotedCattleId || breedingInactive || saleIdentityHold || productionCostTotal === null) return;
    if (!window.confirm(`${displayedName}を牛台帳へ移行しますか？\n現在の生産費を自家留保の取得原価として引き継ぎます。`)) return;
    setPromotionMessage(''); setPromotionError('');
    try { setPromoting(true); const cattle = await promoteCalf(calfId); setPromotionMessage(`牛台帳へ移行しました。取得原価 ${Math.round(productionCostTotal).toLocaleString('ja-JP')}円を引き継ぎました。`); setCalf((current) => current ? { ...current, promotedCattleId: cattle.id, managementStatus: '牛台帳へ移行済み' } : current); } catch (err) { setPromotionError(err instanceof Error ? err.message : '牛台帳へ移行できませんでした。'); } finally { setPromoting(false); }
  }

  const calfActions = useMemo(() => actions.filter(item =>
    String(resolveFeedingAlertCalf(item, actionCalfLedger)?.id ?? '') === calfId
  ).sort((a, b) => String(b.actionDate || '').localeCompare(String(a.actionDate || ''))), [actions, actionCalfLedger, calfId]);
  const heldActions = actions.some(item => !resolveFeedingAlertCalf(item, actionCalfLedger));

  const vaccineSettlementDeductions = useMemo(() => {
    // Prefer the authoritative cloud statement when present. Never combine
    // local and cloud entries because the same deduction could appear twice.
    if (cloudSettlement) return (cloudSettlement.settlement.deductions || [])
      .filter(row => /注射|ワクチン|5種|五種|ヘモフィルス|ヘモフィラス/i.test(row.label))
      .map(row => ({
        label: row.label,
        amountYen: row.amountYen,
        expenseStatus: row.expenseId
          ? (cloudSettlement.settlement.linkedExpenseIds || []).includes(row.expenseId)
            ? '登録済み経費と関連付け済み' : '精算時に作成した経費と関連付け済み'
          : '経費の関連付けを確認してください',
      }));
    return (localSettlement?.deductions || [])
      .filter(row => /注射|ワクチン|5種|五種|ヘモフィルス|ヘモフィラス/i.test(row.label))
      .map(row => ({ label: row.label, amountYen: row.amountYen,
        expenseStatus: row.existingExpenseId ? '既存経費と関連付け済み' : '精算時に新規経費として登録' }));
  }, [localSettlement, cloudSettlement]);

  const calfStory = useMemo<CalfStoryItem[]>(() => {
    if (!calf) return [];
    const items: CalfStoryItem[] = [];
    const date = (value?: string) => String(value || '').slice(0, 10);
    if (date(calf.birthday)) items.push({ id: 'birth', date: date(calf.birthday), category: '出生', title: '出生', detail: calf.startWeight ? `出生体重：${calf.startWeight}kg` : '', to: !isSold ? `/calves/${calfId}/edit` : undefined });
    if (date(calf.motherSeparationDate)) items.push({ id: 'separation', date: date(calf.motherSeparationDate), category: '哺育', title: '母牛から分離', detail: '', to: !isSold ? `/calf-feeding-weaning/${calfId}/edit` : undefined });
    // Show one completed weaning event; keep a differing milk-end date in its details.
    if (date(calf.weaningDate)) items.push({ id: 'weaning', date: date(calf.weaningDate), category: '哺育', title: '離乳', detail: [
      calf.weaningWeight ? `体重：${calf.weaningWeight}kg` : '',
      date(calf.milkEndDate) && date(calf.milkEndDate) !== date(calf.weaningDate) ? `ミルク終了日：${date(calf.milkEndDate)}` : '',
    ].filter(Boolean).join(' / '), to: !isSold ? `/calf-feeding-weaning/${calfId}/edit` : undefined });
    else if (date(calf.milkEndDate)) items.push({ id: 'milk-end', date: date(calf.milkEndDate), category: '哺育', title: 'ミルク終了', detail: '離乳日は未登録', to: !isSold ? `/calf-feeding-weaning/${calfId}/edit` : undefined });
    vaccines.forEach(item => {
      if (!date(item.vaccinationDate)) return;
      items.push({ id: `vaccine-${item.id}`, date: date(item.vaccinationDate), category: 'ワクチン',
        title: item.vaccineName || 'ワクチン', detail: [item.status, item.paymentMethod, item.paymentMethod === '現金払い' && item.vaccineCost ? `費用：${Number(item.vaccineCost).toLocaleString('ja-JP')}円` : '', item.note].filter(Boolean).join(' / '),
        to: !isSold ? `/vaccines/${item.id}/edit` : undefined, listPath: !isSold ? `/vaccines?recordId=${encodeURIComponent(String(item.id))}` : undefined });
    });
    treatments.forEach(item => {
      if (!date(item.treatmentDate)) return;
      items.push({ id: `treatment-${item.id}`, date: date(item.treatmentDate), category: item.recordType === '削蹄' ? '削蹄' : '治療・投薬',
        title: item.recordType === '削蹄' ? item.procedurePurpose || '削蹄' : item.symptom || item.diagnosis || '治療・投薬', detail: [item.procedureOutcome && `実施後：${item.procedureOutcome}`, item.medicine, item.note].filter(Boolean).join(' / '),
        to: !isSold ? `/treatments/${item.id}/edit` : undefined, listPath: !isSold ? `/treatments?recordId=${encodeURIComponent(String(item.id))}` : undefined });
    });
    calfActions.forEach(item => {
      if (!date(item.actionDate)) return;
      items.push({ id: `feeding-action-${item.id}`, date: date(item.actionDate), category: '哺育',
        title: item.actionType || '給与アラート対応',
        detail: [item.alertType && `内容：${item.alertType}`, item.status && `状態：${item.status}`, item.memo].filter(Boolean).join(' / '),
        to: !isSold ? `/feeding-alert-actions/${item.id}/edit` : undefined,
        listPath: !isSold ? `/feeding-alert-actions?recordId=${encodeURIComponent(String(item.id))}` : undefined });
    });
    individualExpenses.forEach(item => {
      if (!date(item.paymentDate)) return;
      items.push({ id: `expense-${item.id}`, date: date(item.paymentDate), category: '経費',
        title: item.description || item.category || '個体経費',
        detail: [item.category, item.amount === '' ? '金額未確定' : `${Number(item.amount).toLocaleString('ja-JP')}円`, item.vendor, item.memo].filter(Boolean).join(' / '),
        to: !isSold ? `/expenses/${item.id}/edit` : undefined,
        listPath: !isSold ? `/expenses?recordId=${encodeURIComponent(String(item.id))}&month=all` : undefined });
    });
    if (soldSale?.shippingDate) items.push({ id: 'shipping', date: date(soldSale.shippingDate), category: '販売', title: '出荷', detail: soldSale.marketName || '', to: !isSold ? `/sales/${soldSale.id}/edit` : undefined });
    if (soldSale?.saleDate) items.push({ id: 'sale', date: date(soldSale.saleDate), category: '販売', title: '販売', detail: soldSale.salePrice ? `販売価格：${Number(soldSale.salePrice).toLocaleString('ja-JP')}円` : '' });
    return items.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
  }, [calf, calfId, calfActions, vaccines, treatments, individualExpenses, soldSale, isSold]);

  return (
    <Stack spacing={1.25}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ xs: 'stretch', sm: 'center' }}>
        <Stack direction="row" spacing={0.75} alignItems="center" sx={{ flexGrow: 1 }}><Typography variant="h5" fontWeight={800}>子牛カルテ</Typography>{isSold && <Chip label="販売済み" size="small" />}{!isSold && lifecycleLabel && <Chip label={lifecycleLabel} size="small" />}</Stack>
        {!loading && (isSold ? <Button component={RouterLink} to="/cattle/sold" variant="outlined">販売済み牛一覧へ戻る</Button> : <Button component={RouterLink} to={isDeceased ? "/calves?state=deceased" : "/calves"} variant="outlined">{isDeceased ? "死亡履歴へ戻る" : "子牛台帳へ戻る"}</Button>)}
        {!loading && !error && canRegisterActivity && !promotedCattleId && calf && <QrAnimalLabelButton kind="calf" animal={calf} />}
      </Stack>

      {!loading && !error && canRegisterActivity && <Card variant="outlined"><CardContent sx={{ py: 1, px: { xs: 1.25, sm: 1.5 }, '&:last-child': { pb: 1 } }}><Stack direction={{ xs: 'column', md: 'row' }} spacing={1} alignItems={{ md: 'center' }}><Stack spacing={0.1} sx={{ flexGrow: 1 }}><Typography fontWeight={900}>次の操作</Typography><Typography variant="body2" color="text.secondary">市場出荷の候補を確認するか、繁殖・育成用として牛台帳へ移すかをここから選べます。</Typography></Stack><Stack direction={{ xs: 'column', sm: 'row' }} spacing={0.75}><Button component={RouterLink} to="/market-shipping-plan" variant="outlined" disabled={!calf || Boolean(promotedCattleId)}>市場出荷予定</Button>{promotedCattleId ? <Button component={RouterLink} to={`/cattle/${promotedCattleId}`} variant="contained" color="success">牛台帳を見る</Button> : <Button variant="outlined" onClick={handlePromoteCalf} disabled={!canPromote || promoting}>{promoting ? '移行中...' : '牛台帳へ移行'}</Button>}<Button component={RouterLink} to="/feeding-alert-actions" variant="outlined">対応記録</Button><Button component={RouterLink} to={`/animal-lifecycle/new?${lifecycleQuery}`} variant="outlined">死亡・廃用</Button></Stack></Stack>{isTemporaryCalfNumber && !promotedCattleId && <Alert severity="info" sx={{ mt: 1 }}>牛台帳へ移行するには、先に正式な耳標番号を登録してください。</Alert>}{promotionMessage && <Alert severity="success" sx={{ mt: 1 }}>{promotionMessage}</Alert>}{promotionError && <Alert severity="error" sx={{ mt: 1 }}>{promotionError}</Alert>}</CardContent></Card>}

      {!loading && !error && openedForQrRecording && canRegisterActivity && !promotedCattleId && calf && (
        <Card variant="outlined" className="no-print"><CardContent>
          <Stack spacing={1}>
            <Typography variant="h6" fontWeight={900}>QRからの活動登録</Typography>
            <Alert severity="info">対象の子牛を確認してから記録を入力してください。QRを読み取るだけでは保存しません。</Alert>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} useFlexGap flexWrap="wrap">
              {getAnimalActivityItems({ kind: 'calf', id: calfId, number: calf.calfNumber || '', name: calf.name || '',
                sex: calf.sex, birthday: calf.birthday, motherName: calf.motherName, isSold, isDeceased, breedingInactive,
                isWeaned: calf.weaningStatus === '離乳済み' || Boolean(calf.weaningDate) }).map(item => (
                <Button key={item.key} component={RouterLink} variant="outlined" to={item.path}>{item.label}</Button>
              ))}
            </Stack>
          </Stack>
        </CardContent></Card>
      )}
      {loading && <Typography>読み込み中...</Typography>}
      {error && <Alert severity="warning">{error}</Alert>}
      {!loading && !error && <>
        {calf && <AnimalLifecycleCard animal={calf} kind="calf" animalId={calfId} />}
        {soldSale && <Card variant="outlined"><CardContent sx={{ py: 1.25, '&:last-child': { pb: 1.25 } }}><Stack spacing={0.8}><Typography fontWeight={900}>販売結果</Typography><Stack direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0.75, sm: 4 }} useFlexGap flexWrap="wrap"><Stack spacing={0.05} sx={{ minWidth: 130 }}><Typography variant="body2" color="text.secondary">販売日</Typography><Typography fontWeight={800}>{value(soldSale.saleDate)}</Typography></Stack><Stack spacing={0.05} sx={{ minWidth: 150 }}><Typography variant="body2" color="text.secondary">販売額</Typography><Typography variant="h6" fontWeight={900}>{Math.round(Number(soldSale.salePrice || 0)).toLocaleString('ja-JP')}円</Typography></Stack><Stack spacing={0.05} sx={{ minWidth: 150 }}><Typography variant="body2" color="text.secondary">販売時生産費</Typography><Typography variant="h6" fontWeight={900}>{fixedCostText(soldSale.productionCostSnapshot)}</Typography></Stack><Stack spacing={0.05} sx={{ minWidth: 150 }}><Typography variant="body2" color="text.secondary">利益</Typography><Typography variant="h6" fontWeight={900}>{fixedCostText(soldSale.profitSnapshot)}</Typography></Stack></Stack><Typography variant="body2" color="text.secondary">{hasFixedCost(soldSale.productionCostSnapshot) && hasFixedCost(soldSale.profitSnapshot) ? '販売時に確定した生産費・利益を表示しています。' : '生産費・利益の未確定項目は要確認と表示しています。'}</Typography></Stack></CardContent></Card>}
        {saleIdentityHold && <Alert severity="warning">販売記録の個体を確認できません。元の販売記録は販売一覧で確認してください。牛台帳への移行は確認後に行ってください。</Alert>}
        {soldSale && <SoldCalfCostChart sale={soldSale} />}

        <Grid container spacing={1.25} alignItems="flex-start">
          <Grid item xs={12} md={isSold ? 12 : 8}><Card><CardContent sx={{ py: 1.1, px: { xs: 1.25, sm: 1.5 }, '&:last-child': { pb: 1.1 } }}><Stack spacing={0.75}><Typography variant="h6" fontWeight={800}>基本情報</Typography><Grid container spacing={0.75}><Grid item xs={6} md={3}><Typography variant="body2" color="text.secondary">耳標番号</Typography><Typography fontWeight={800}>{displayedEarTag}</Typography></Grid><Grid item xs={6} md={3}><Typography variant="body2" color="text.secondary">名号</Typography><Typography fontWeight={800}>{displayedName}</Typography></Grid><Grid item xs={6} md={3}><Typography variant="body2" color="text.secondary">生年月日</Typography><Typography fontWeight={800}>{value(calf?.birthday)}</Typography></Grid><Grid item xs={6} md={3}><Typography variant="body2" color="text.secondary">日齢</Typography><Typography fontWeight={800}>{ageDays === null ? '-' : `${ageDays}日`}</Typography></Grid><Grid item xs={6} md={3}><Typography variant="body2" color="text.secondary">性別</Typography><Typography fontWeight={800}>{formatSex(calf?.sex)}</Typography></Grid>{calf?.breedingMethod === '受精卵移植' ? <><Grid item xs={6} md={3}><Typography variant="body2" color="text.secondary">供卵牛</Typography><Typography fontWeight={800}>{value(calf?.geneticMotherCowName || calf?.motherName)}</Typography></Grid><Grid item xs={6} md={3}><Typography variant="body2" color="text.secondary">受卵牛</Typography><Typography fontWeight={800}>{value(calf?.recipientCowName)}</Typography></Grid></> : <Grid item xs={6} md={3}><Typography variant="body2" color="text.secondary">母牛</Typography><Typography fontWeight={800}>{value(calf?.motherName)}</Typography></Grid>}<Grid item xs={6} md={3}><Typography variant="body2" color="text.secondary">父牛</Typography><Typography fontWeight={800}>{value(calf?.sireName)}</Typography></Grid><Grid item xs={6} md={3}><Typography variant="body2" color="text.secondary">状態</Typography><Typography fontWeight={800}>{isSold ? '販売済み' : lifecycleLabel || value(calf?.managementStatus)}</Typography></Grid></Grid></Stack></CardContent></Card></Grid>
          {!isSold && <Grid item xs={12} md={4}><Card><CardContent sx={{ py: 1.1, px: { xs: 1.25, sm: 1.5 }, '&:last-child': { pb: 1.1 } }}><Stack spacing={0.6}><Typography variant="h6" fontWeight={800}>生産費</Typography>{feedCostTotal === null && <Alert severity="warning">飼料費を確認できないため生産費は要確認です。牛台帳への移行は原価確認後に行ってください。</Alert>}{expenseTotals === null && <Alert severity="warning">個体別経費を確認できないため生産費は要確認です。経費管理で確認してください。</Alert>}<Grid container spacing={0.6}><Grid item xs={6}><Typography variant="body2" color="text.secondary">飼料費</Typography><Typography fontWeight={800}>{feedCostTotal === null ? '要確認' : `${Math.round(feedCostTotal).toLocaleString('ja-JP')}円`}</Typography></Grid><Grid item xs={6}><Typography variant="body2" color="text.secondary">診療・医薬品費</Typography><Typography fontWeight={800}>{expenseTotals === null ? '要確認' : `${Math.round(expenseTotals.medical).toLocaleString('ja-JP')}円`}</Typography></Grid>{expenseTotals !== null && expenseTotals.other > 0 && <Grid item xs={6}><Typography variant="body2" color="text.secondary">その他</Typography><Typography fontWeight={800}>{Math.round(expenseTotals.other).toLocaleString('ja-JP')}円</Typography></Grid>}<Grid item xs={6}><Typography variant="body2" color="text.secondary">農場共通経費</Typography><Typography fontWeight={800}>{Math.round(farmExpenseAllocation).toLocaleString('ja-JP')}円</Typography></Grid>{acquisitionAllocation.amount > 0 && <Grid item xs={6}><Typography variant="body2" color="text.secondary">繁殖牛取得原価配賦</Typography><Typography fontWeight={800}>{Math.round(acquisitionAllocation.amount).toLocaleString('ja-JP')}円</Typography><Typography variant="caption" color="text.secondary">{acquisitionAllocation.motherName || '母牛'}の取得原価を{acquisitionAllocation.allocationParity}産で配賦</Typography></Grid>}<Grid item xs={6}><Typography variant="body2" color="text.secondary">生産費合計</Typography><Typography variant="h6" fontWeight={900}>{productionCostTotal === null ? '要確認' : `${Math.round(productionCostTotal).toLocaleString('ja-JP')}円`}</Typography></Grid></Grid></Stack></CardContent></Card></Grid>}
        </Grid>

        {calf && <Card><CardContent>
          <TreatmentHistoryPanel rows={treatments} returnTo={`/calves/${calfId}`}
            createPath={canRegisterActivity ? `/treatments/new?${treatmentQuery}` : undefined}
            hoofCreatePath={canRegisterActivity ? `/hoof-care/new?${treatmentQuery}` : undefined}
            loadError={treatmentError} canEdit={!isSold} onRecordDeleted={id => setTreatments(current => current.filter(row => String(row.id) !== id))} />
        </CardContent></Card>}
        <Card><CardContent><Stack spacing={1.25}>
          <Typography variant="h6" fontWeight={800}>個体ストーリー</Typography>
          <Typography color="text.secondary" variant="body2">出生から販売までの記録を日付順で表示します。編集・削除は元の記録で確認して行います。履歴の表示だけでは元データを変更しません。</Typography>
          {calf && (Number(calf.currentWeight) > 0 || Number(calf.startWeight) > 0) && <Card variant="outlined" sx={{ p: 1.25 }}>
            <Typography fontWeight={800}>成長・体重の情報</Typography>
            <Stack direction="row" spacing={2} flexWrap="wrap" useFlexGap>
              {Number(calf.startWeight) > 0 && <Typography variant="body2">出生時：{calf.startWeight}kg</Typography>}
              {Number(calf.currentWeight) > 0 && <Typography variant="body2">台帳の現在体重：{calf.currentWeight}kg</Typography>}
              {Number(calf.weaningWeight) > 0 && <Typography variant="body2">離乳時：{calf.weaningWeight}kg</Typography>}
            </Stack>
            <Typography variant="caption" color="text.secondary">現在体重には測定日が保存されていないため、日付付きの成長履歴としては表示しません。</Typography>
            {!isSold && <Button component={RouterLink} to={`/calves/${calfId}/edit`} size="small" sx={{ display: 'block', mt: 0.5 }}>体重を確認・修正</Button>}
          </Card>}
          {vaccineError && <Alert severity="warning">{vaccineError}</Alert>}
          {expenseHistoryError && <Alert severity="warning">{expenseHistoryError}</Alert>}
          {calfStory.length === 0
            ? <Alert severity="info">表示できる日付付きの履歴はまだありません。</Alert>
            : calfStory.map(item => <Stack key={item.id} spacing={0.4}>
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ sm: 'center' }}>
                  <Typography color="text.secondary" sx={{ minWidth: 100 }}>{item.date.replace(/-/g, '/')}</Typography>
                  <Chip label={item.category} size="small" variant="outlined" />
                  <Typography fontWeight={700} sx={{ flexGrow: 1 }}>{item.title}</Typography>
                  <Button size="small" variant="outlined" onClick={() => setExpandedStoryId(expandedStoryId === item.id ? null : item.id)}>
                    {expandedStoryId === item.id ? '閉じる' : '詳細'}
                  </Button>
                </Stack>
                {expandedStoryId === item.id && <Card variant="outlined" sx={{ p: 1.5, bgcolor: 'action.hover' }}>
                  <Stack spacing={1}>
                    <Typography variant="body2">日付：{item.date}　区分：{item.category}</Typography>
                    <Typography fontWeight={700}>{item.title}</Typography>
                    <Typography variant="body2">{item.detail || '追加の記録内容はありません。'}</Typography>
                    {!isSold && (item.to || item.listPath) && <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                      {item.to && <Button component={RouterLink} to={item.to} size="small" variant="contained">変更・修正</Button>}
                      {(item.id === 'separation' || item.id === 'weaning' || item.id === 'milk-end') && item.to && (
                        <Button component={RouterLink} to={item.to} size="small" variant="outlined" color="error">削除の確認へ</Button>
                      )}
                      {item.listPath && <Button component={RouterLink} to={item.listPath} size="small" variant="outlined" color="error">
                        削除の確認へ
                      </Button>}
                    </Stack>}
                    {!isSold && !item.to && !item.listPath && <Typography variant="body2" color="text.secondary">この履歴は元の記録から管理します。ここから直接削除しません。</Typography>}
                  </Stack>
                </Card>}
                <Divider />
              </Stack>)}
          {vaccines.filter(item => !item.vaccinationDate).length > 0 && <Alert severity="info">日付未入力のワクチン記録が{vaccines.filter(item => !item.vaccinationDate).length}件あります。接種日を推測せず、ワクチン管理で確認してください。</Alert>}
          {isSold && <Typography variant="body2" color="text.secondary">販売済みの個体については履歴を閲覧するだけです。</Typography>}
          {isSold && <Stack spacing={1} sx={{ pt: 1 }}>
            <Divider />
            <Typography fontWeight={800}>販売精算の注射代・ワクチン記録の確認</Typography>
            <Typography color="text.secondary" variant="body2">保存済みの精算明細と、子牛のワクチン記録を照らし合わせるための表示です。接種日や費用を自動登録しません。</Typography>
            {syncContext.cloudEnabled && cloudSettlementState === 'loading' && <Alert severity="info">クラウドの正式な精算明細を確認中です。</Alert>}
            {syncContext.cloudEnabled && cloudSettlementState === 'error' && <Alert severity="warning">クラウドの精算明細を取得できませんでした。通信やログイン状態を確認し、販売精算画面から登録状況をご確認ください。再登録はしないでください。</Alert>}
            {syncContext.cloudEnabled && cloudSettlementState === 'missing' && <Alert severity="info">クラウドに登録済みの精算明細は確認できませんでした。保存状況は販売精算画面で確認してください。</Alert>}
            {cloudSettlement && <Typography variant="body2" color="text.secondary">クラウド正式精算：{cloudSettlement.settlement.settlementNumber}（閲覧のみ）</Typography>}
            {!cloudSettlement && !syncContext.cloudEnabled && settlementReadError && <Alert severity="warning">この端末の精算明細を確認できませんでした。販売精算画面でご確認ください。</Alert>}
            {!cloudSettlement && cloudSettlementState !== 'loading' && !localSettlement && <Alert severity="info">表示できる精算明細がありません。精算の登録状況を販売精算画面でご確認ください。</Alert>}
            {(cloudSettlement || localSettlement) && vaccineSettlementDeductions.length === 0 && <Alert severity="info">保存済みの精算明細に、注射代・ワクチン関連の控除項目は見つかりません。</Alert>}
            {vaccineSettlementDeductions.map((row, index) => <Stack key={`${row.label}-${index}`} direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ sm: 'center' }}>
              <Chip size="small" label="精算書の控除" variant="outlined" />
              <Typography sx={{ flexGrow: 1 }}>{row.label}</Typography>
              <Typography fontWeight={700}>{row.amountYen.toLocaleString('ja-JP')}円</Typography>
              <Typography variant="body2" color="text.secondary">{row.expenseStatus}</Typography>
            </Stack>)}
            {cloudSettlement && <Stack spacing={1}>
              <Typography fontWeight={700}>注射代と接種記録を確認して関連付ける</Typography>
              <Typography variant="body2" color="text.secondary">精算書の注射代1件に対し、接種済みのワクチンを1件以上選べます。5種混合とヘモフィルスの内訳は推測せず、金額は分割しません。</Typography>
              {deductionLinks.map(link => <Typography key={`${link.deductionIndex}-${link.vaccineSyncId}`} variant="body2">
                確認済み：{link.deductionLabel}（共通控除 {link.deductionAmountYen.toLocaleString('ja-JP')}円・按分なし）→ {link.vaccineName}（接種日：{link.vaccinationDate || '未登録'}）
              </Typography>)}
              {deductionLinkError && <Alert severity="warning">{deductionLinkError}</Alert>}
              <TextField select size="small" label="対象の注射代" value={selectedDeduction} fullWidth
                onChange={event => setSelectedDeduction(event.target.value)}>
                <MenuItem value="">選択してください</MenuItem>
                {(cloudSettlement.settlement.deductions || []).map((row, index) =>
                  /注射|ワクチン|5種|五種|ヘモフィルス|ヘモフィラス/i.test(row.label) &&
                  !deductionLinks.some(link => link.deductionIndex === index)
                    ? <MenuItem key={index} value={String(index)}>{row.label}：{row.amountYen.toLocaleString('ja-JP')}円</MenuItem>
                    : null)}
              </TextField>
              <Typography variant="body2" fontWeight={700}>対象の接種記録（複数選択可）</Typography>
              {vaccines.filter(row => {
                const item = row as Vaccine & { syncRecordId?: string; cloudUpdatedAt?: string; cloudSyncPending?: boolean };
                return item.status === '接種済み' && !!item.syncRecordId && !!item.cloudUpdatedAt &&
                  !item.cloudSyncPending && !deductionLinks.some(link => link.vaccineSyncId === item.syncRecordId);
              }).map(row => {
                const id = (row as Vaccine & { syncRecordId: string }).syncRecordId;
                return <Button key={id} variant={selectedVaccines.includes(id) ? 'contained' : 'outlined'}
                  aria-pressed={selectedVaccines.includes(id)} disabled={linkSaving}
                  onClick={() => setSelectedVaccines(items => items.includes(id) ? items.filter(item => item !== id) : [...items, id])}>
                  {selectedVaccines.includes(id) ? '選択済み：' : '選択：'}{row.vaccineName}（{row.vaccinationDate || '接種日未登録'}）
                </Button>;
              })}
              <Button variant="outlined" disabled={linkSaving || !!deductionLinkError || !selectedDeduction || selectedVaccines.length === 0}
                onClick={() => { void handleConfirmDeductionLink(); }}>
                {linkSaving ? '確認結果を保存中' : '選択した対応を確認して保存'}
              </Button>
              <Typography variant="caption" color="text.secondary">この操作は照合の確認結果だけを農場別クラウドに保存します。元の販売精算・接種記録・経費は変更しません。</Typography>
            </Stack>}
            <Typography fontWeight={700}>既存の接種記録</Typography>
            {vaccines.length === 0
              ? <Alert severity="info">この子牛に紐づくワクチン記録は未確認です。</Alert>
              : vaccines.map(row => <Stack key={row.id} direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ sm: 'center' }}>
                  <Chip size="small" label="接種記録" variant="outlined" />
                  <Typography sx={{ flexGrow: 1 }}>{row.vaccineName || 'ワクチン名未登録'}</Typography>
                  <Typography variant="body2" color="text.secondary">接種日：{row.vaccinationDate || '未登録'}</Typography>
                </Stack>)}
            <Alert severity="info">精算書の注射代が5種混合・ヘモフィルスのどちらに相当するかは自動確定しません。対応を利用者が確認して保存しても、接種日・費用・経費は追加・修正されません。</Alert>
          </Stack>}
          <Typography color="text.secondary" variant="caption">販売精算書の注射代と接種記録の自動照合は未対応です。経費の二重計上防止のため、この画面では費用を作成しません。</Typography>
        </Stack></CardContent></Card>

        <Card variant="outlined"><CardContent sx={{ py: 1.1, px: { xs: 1.25, sm: 1.5 }, '&:last-child': { pb: 1.1 } }}><Stack spacing={0.9}>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={0.75} alignItems={{ sm: 'center' }}><Typography variant="h6" fontWeight={800} sx={{ flexGrow: 1 }}>哺育・離乳</Typography>{canRegisterActivity && <Button component={RouterLink} to={`/calf-feeding-weaning/${calfId}/edit`} size="small" variant={isWeaned ? 'outlined' : 'contained'}>{isWeaned ? '確認・修正' : '入力'}</Button>}</Stack>
          <Grid container spacing={0.75}>
            <Grid item xs={6} md={3}><Typography variant="body2" color="text.secondary">哺育方法</Typography><Typography fontWeight={800}>{feedingMethodLabel(calf?.feedingMethod)}</Typography></Grid>
            <Grid item xs={6} md={3}><Typography variant="body2" color="text.secondary">離乳状態</Typography><Chip size="small" label={isWeaned ? '離乳済み' : '離乳前'} color={isWeaned ? 'success' : 'warning'} /></Grid>
            {calf?.motherSeparationDate && <Grid item xs={6} md={3}><Typography variant="body2" color="text.secondary">母牛から離した日</Typography><Typography fontWeight={800}>{calf.motherSeparationDate}</Typography></Grid>}
            {!isWeaned && usesMilk && <Grid item xs={6} md={3}><Typography variant="body2" color="text.secondary">現在のミルク量</Typography><Typography fontWeight={800}>{currentMilkAmount > 0 ? `${currentMilkAmount}L` : '-'}</Typography></Grid>}
            {isWeaned && <Grid item xs={6} md={3}><Typography variant="body2" color="text.secondary">実際の離乳日</Typography><Typography fontWeight={800}>{value(calf?.weaningDate)}</Typography></Grid>}
            {calf?.milkEndDate && <Grid item xs={6} md={3}><Typography variant="body2" color="text.secondary">{calf.feedingMethod === '混合哺育' ? '補助ミルク終了日' : 'ミルク終了日'}</Typography><Typography fontWeight={800}>{calf.milkEndDate}</Typography></Grid>}
            {isWeaned && <><Grid item xs={6} md={3}><Typography variant="body2" color="text.secondary">離乳時体重</Typography><Typography fontWeight={800}>{calf?.weaningWeight ? `${calf.weaningWeight}kg` : '-'}</Typography></Grid><Grid item xs={6} md={3}><Typography variant="body2" color="text.secondary">離乳時スターター量</Typography><Typography fontWeight={800}>{calf?.weaningStarterAmount ? `${calf.weaningStarterAmount}kg` : '-'}</Typography></Grid></>}
          </Grid>
        </Stack></CardContent></Card>

        {canRegisterActivity && isTemporaryCalfNumber && <Card variant="outlined"><CardContent><Stack spacing={1.25}><Typography fontWeight={800}>耳標を装着したらここで登録</Typography><Typography color="text.secondary">この子牛の記録・母牛との親子関係をそのまま維持して、正式な耳標番号へ切り替えます。</Typography>{earTagMessage && <Alert severity="success">{earTagMessage}</Alert>}{earTagError && <Alert severity="error">{earTagError}</Alert>}<Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}><TextField label="正式な耳標番号" value={earTagInput} onChange={(e) => setEarTagInput(e.target.value)} fullWidth /><Button variant="contained" onClick={handleRegisterEarTag} disabled={earTagSaving || !earTagInput.trim()} sx={{ minWidth: 180 }}>{earTagSaving ? '登録中...' : '耳標番号を登録'}</Button></Stack></Stack></CardContent></Card>}
        {canRegisterActivity && nameMissing && <Card variant="outlined"><CardContent><Stack spacing={1.25}><Typography fontWeight={800}>名号を登録</Typography><Typography color="text.secondary">決まった名号を、この子牛の情報にそのまま登録します。</Typography>{nameMessage && <Alert severity="success">{nameMessage}</Alert>}{nameError && <Alert severity="error">{nameError}</Alert>}<Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}><TextField label="名号" value={nameInput} onChange={(e) => setNameInput(e.target.value)} fullWidth /><Button variant="contained" onClick={handleRegisterName} disabled={nameSaving || !nameInput.trim()} sx={{ minWidth: 180 }}>{nameSaving ? '登録中...' : '名号を登録'}</Button></Stack></Stack></CardContent></Card>}

        {canRegisterActivity && <Card><CardContent sx={{ py: 1.25, '&:last-child': { pb: 1.25 } }}><Stack spacing={1}><Typography variant="h6" fontWeight={800}>給与目安</Typography>{ageDays === null ? <Alert severity="info">生年月日がないため、日齢から給与目安を表示できません。</Alert> : !guide ? <Alert severity="info">給与目安が登録されていません。</Alert> : <Grid container spacing={1}><Grid item xs={6} md={3}><Typography variant="body2" color="text.secondary">近い日齢</Typography><Typography fontWeight={800}>{value(guide.ageDays)}日</Typography></Grid><Grid item xs={6} md={3}><Typography variant="body2" color="text.secondary">ステージ</Typography><Typography fontWeight={800}>{value(guide.stageName)}</Typography></Grid><Grid item xs={4} md={2}><Typography variant="body2" color="text.secondary">スターター</Typography><Typography fontWeight={800}>{value(guide.starterKg)}kg</Typography></Grid><Grid item xs={4} md={2}><Typography variant="body2" color="text.secondary">育成配合</Typography><Typography fontWeight={800}>{value(guide.growingFeedKg)}kg</Typography></Grid><Grid item xs={4} md={2}><Typography variant="body2" color="text.secondary">粗飼料</Typography><Typography fontWeight={800}>{value(guide.roughageKg)}kg</Typography></Grid></Grid>}</Stack></CardContent></Card>}

        <Card><CardContent><Stack spacing={2}><Stack direction="row" spacing={1} alignItems="center"><Typography variant="h6" fontWeight={800} sx={{ flexGrow: 1 }}>給与アラート対応履歴</Typography>{canRegisterActivity && <Button component={RouterLink} to={newActionLink(calf, ageDays)} variant="contained">対応記録を追加</Button>}</Stack><Alert severity="info">この子牛に対して登録された給与アラート対応記録を表示します。</Alert>{calfActions.length === 0 ? <Alert severity="success">この子牛の給与アラート対応記録はまだありません。</Alert> : <Table size="small"><TableHead><TableRow><TableCell>対応日</TableCell><TableCell>アラート</TableCell><TableCell>対応内容</TableCell><TableCell>状態</TableCell><TableCell>次回確認日</TableCell><TableCell>メモ</TableCell><TableCell>操作</TableCell></TableRow></TableHead><TableBody>{calfActions.map((item) => <TableRow key={item.id}><TableCell>{value(item.actionDate)}</TableCell><TableCell><Chip size="small" color={alertColor(String(item.alertType || '')) as any} label={value(item.alertType)} /></TableCell><TableCell>{value(item.actionType)}</TableCell><TableCell><Chip size="small" color={statusColor(String(item.status || '')) as any} label={value(item.status)} /></TableCell><TableCell>{value(item.nextCheckDate)}</TableCell><TableCell>{value(item.memo)}</TableCell><TableCell>{isSold ? '-' : <Button component={RouterLink} to={`/feeding-alert-actions/${item.id}/edit`} size="small" variant="outlined">編集</Button>}</TableCell></TableRow>)}</TableBody></Table>}<Typography color="text.secondary">端末間で個体を照合できた対応記録を表示しています。</Typography>{heldActions && <Alert severity="warning">個体を照合できない対応記録は、<Button component={RouterLink} to="/feeding-alert-actions" size="small">対応記録一覧</Button>に保持しています。</Alert>}</Stack></CardContent></Card>
        {calf && <AnimalActivityRecords kind="calf" animal={calf} canAdd={canRegisterActivity} />}
      </>}
    </Stack>
  );
}

export default CalfDetail;
