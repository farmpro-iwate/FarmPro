import { pregnancyHistory } from '../../../server/src/shared/pregnancyCheckHistory';
import { hasBreedingAnimalLink,resolveBoundBreedingCow } from '../services/breedingAnimalLink';
import { resolveHistoryCalvingCow, resolveHistorySaleCow } from '../services/legacyHistoryAnimal';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { AnimalActivityRecords } from '../components/AnimalActivityRecords';
import { QrAnimalLabelButton } from '../components/QrAnimalLabelButton';
import { medicationHistoryDetail, resolveTreatmentAnimal, TreatmentHistoryPanel, treatmentHistoryEditPath } from '../components/TreatmentHistory';
import { AnimalLifecycleCard } from '../components/AnimalLifecycleCard';
import { isAnimalBreedingInactive, isAnimalDeceased } from '../utils/animalLifecycle';
import { animalLifecycleLabel } from '../utils/animalLifecycleDisplay';
import { isBreedingLifecycleSchedule } from '../utils/animalLifecycleAlerts';
import { Link as RouterLink, useLocation, useParams } from 'react-router-dom';
import { Alert, Box, Button, Card, CardActionArea, CardContent, Chip, Divider, Stack, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';
import { getCattle } from '../services/api';
import { getCattlePlanSnapshot } from '../services/cattlePlanSnapshot';
import { CattleBreedingPlanItems } from '../components/CattleBreedingPlanItems';
import { localCattlePlanToday, planAnimalMatch, resolveCattleBreedingPlans, type CattlePlanSnapshot } from '../utils/cattleBreedingPlans';
import { getVaccineList } from '../services/vaccineApi';
import { completedScheduleIds, isPendingSchedule } from '../../../server/src/shared/scheduleCompletion';
import { getScheduleList } from '../services/scheduleApi';
import { getTreatmentList } from '../services/treatmentApi';
import { isTreatmentRecovered } from '../utils/treatmentRecovery';
import { unmatchedMedicationHintsForCattle } from '../utils/treatmentIdentityDiagnostics';
import { getAllRecords } from '../storage/repository';
import { getAnimalFeedCostTotal } from '../services/feedInventoryApi';
import { getAnimalExpenseTotals, type AnimalExpenseTotals } from '../services/expensesApi';
import { getBreedingCattleUnallocatedAcquisitionCost, type BreedingCattleUnallocatedAcquisitionCost } from '../services/breedingCattleUnallocatedAcquisitionCost';
import { getCattleFarmExpenseAllocation } from '../services/cattleFarmExpenseAllocation';
import { getAllFarmExpenseAllocation } from '../services/allFarmExpenseAllocation';
import type { Cattle } from '../types/cattle';
import { formatSex } from '../utils/sex';
import { withEtHeatBasedSchedule } from '../utils/breeding';
import { formatAnimalAge } from '../utils/animalAge';

type AnyRow = Record<string, any>;
type TimelineItem = { id: string; date: string; category: string; title: string; detail: string; to: string };
type NextAction = { id: string; title: string; date: string; note?: string; to?: string; actionLabel?: string };
type SoldCostBreakdown = {
  acquisition?: number;
  feed?: number;
  medical?: number;
  breeding?: number;
  other?: number;
  total?: number;
};


function value(v: unknown) {
  return v === undefined || v === null || v === '' ? '-' : String(v);
}

function dateOnly(v: unknown) {
  return v ? String(v).slice(0, 10) : '';
}

function normalizeText(v: unknown) {
  return String(v || '').replace(/\s+/g, '').toLowerCase();
}

function dayDiff(startDate?: string, endDate?: string) {
  if (!startDate || !endDate) return null;
  const start = new Date(`${startDate}T00:00:00`);
  const end = new Date(`${endDate}T00:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
  return Math.round((end.getTime() - start.getTime()) / 86400000);
}

function averageDays(values: number[]) {
  return values.length > 0 ? Math.round(values.reduce((sum, current) => sum + current, 0) / values.length) : null;
}

function numericValue(input: unknown) {
  const normalized = String(input ?? '').replace(/[^0-9.-]/g, '');
  if (!normalized) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatYen(input: unknown) {
  const parsed = numericValue(input);
  return parsed !== null ? `${Math.round(parsed).toLocaleString('ja-JP')}円` : '-';
}

function acquisitionMethodLabel(method: unknown) {
  if (method === 'retained') return '自家留保';
  if (method === 'purchased-calf') return '子牛で購入';
  if (method === 'purchased-pregnant') return '妊娠牛で購入';
  return '-';
}

function daysUntil(dateString?: string) {
  if (!dateString) return null;
  const target = new Date(`${dateString}T00:00:00`);
  if (Number.isNaN(target.getTime()) || !Number.isFinite(target.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.floor((target.getTime() - today.getTime()) / 86400000);
}

function sameCow(row: AnyRow, cattle: AnyRow) {
  const cattleId = String(cattle.id ?? '');
  const rowCattleId = String(row.cattleId ?? row.targetCattleId ?? '');
  if (cattleId && rowCattleId && cattleId === rowCattleId) return true;
  return [row.cowId, row.cowEarTag, row.targetNumber, row.earTag].includes(cattle.earTag) ||
    [row.cowName, row.targetName, row.name].includes(cattle.name);
}

function isChildOf(calf: AnyRow, cattle: AnyRow) {
  const earTag = String(cattle.earTag || '');
  const name = String(cattle.name || '');
  const motherIds = [calf.recipientCowId, calf.motherCowId, calf.geneticMotherCowId].map((v) => String(v || ''));
  const motherNames = [calf.recipientCowName, calf.motherName, calf.motherCowName, calf.geneticMotherCowName].map((v) => String(v || ''));
  return (earTag && motherIds.includes(earTag)) || (name && motherNames.includes(name));
}

function calfDisplayName(calf: AnyRow) {
  const name = String(calf.name || '').trim();
  if (name && name !== '耳標未装着' && !name.startsWith('TEMP-')) return name;
  return '未登録';
}

function calfEarTag(calf: AnyRow) {
  const number = String(calf.earTag || calf.calfNumber || '').trim();
  if (!number || number.startsWith('TEMP-')) return '未装着';
  return number;
}

function SmallTable({ columns, rows }: { columns: { key: string; label: string }[]; rows: AnyRow[] }) {
  return (
    <Table size="small">
      <TableHead><TableRow>{columns.map((col) => <TableCell key={col.key}>{col.label}</TableCell>)}</TableRow></TableHead>
      <TableBody>{rows.map((row, index) => (
        <TableRow key={row.id || index}>{columns.map((col) => <TableCell key={col.key}>{value(row[col.key])}</TableCell>)}</TableRow>
      ))}</TableBody>
    </Table>
  );
}

function SoldCostPieChart({ breakdown, profit, salePrice }: { breakdown: SoldCostBreakdown; profit: number; salePrice: number }) {
  const items = [
    { key: 'acquisition', label: '取得原価残額', amount: Number(breakdown.acquisition || 0), color: '#1565c0' },
    { key: 'feed', label: '飼料費', amount: Number(breakdown.feed || 0), color: '#2e7d32' },
    { key: 'medical', label: '診療・医薬品費', amount: Number(breakdown.medical || 0), color: '#8e24aa' },
    { key: 'breeding', label: '繁殖費', amount: Number(breakdown.breeding || 0), color: '#ef6c00' },
    { key: 'other', label: 'その他経費', amount: Number(breakdown.other || 0), color: '#546e7a' },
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
    <Card variant="outlined">
      <CardContent sx={{ py: 1.25, '&:last-child': { pb: 1.25 } }}>
        <Stack spacing={1}>
          <Stack spacing={0.2}>
            <Typography fontWeight={900}>販売額の内訳</Typography>
            <Typography variant="body2" color="text.secondary">販売時に固定した生産費の内訳と利益です。</Typography>
          </Stack>
          <Stack direction={{ xs: 'column', md: 'row' }} spacing={2.5} alignItems={{ xs: 'center', md: 'center' }}>
            <Box
              aria-label="販売額の内訳円グラフ"
              sx={{
                width: { xs: 210, sm: 240 },
                height: { xs: 210, sm: 240 },
                borderRadius: '50%',
                background: gradientParts.length > 0 ? `conic-gradient(${gradientParts.join(', ')})` : '#e0e0e0',
                position: 'relative',
                flexShrink: 0,
                '&::after': {
                  content: '""',
                  position: 'absolute',
                  inset: '25%',
                  borderRadius: '50%',
                  backgroundColor: 'background.paper',
                },
              }}
            >
              <Stack
                spacing={0}
                alignItems="center"
                justifyContent="center"
                sx={{ position: 'absolute', inset: 0, zIndex: 1, textAlign: 'center' }}
              >
                <Typography variant="body2" color="text.secondary">販売額</Typography>
                <Typography variant="h6" fontWeight={900}>{Math.round(salePrice).toLocaleString('ja-JP')}円</Typography>
              </Stack>
            </Box>
            <Stack spacing={0.75} sx={{ width: '100%', maxWidth: 560 }}>
              {items.map((item) => (
                <Stack key={item.key} direction="row" spacing={1} alignItems="center" justifyContent="space-between">
                  <Stack direction="row" spacing={0.8} alignItems="center">
                    <Box sx={{ width: 14, height: 14, borderRadius: 0.5, backgroundColor: item.color, flexShrink: 0 }} />
                    <Typography>{item.label}</Typography>
                  </Stack>
                  <Typography fontWeight={800}>{Math.round(item.key === 'profit' ? profit : item.amount).toLocaleString('ja-JP')}円</Typography>
                </Stack>
              ))}
              <Divider />
              <Stack direction="row" justifyContent="space-between">
                <Typography fontWeight={900}>生産費合計</Typography>
                <Typography fontWeight={900}>{Math.round(Number(breakdown.total || 0)).toLocaleString('ja-JP')}円</Typography>
              </Stack>
              <Stack direction="row" justifyContent="space-between">
                <Typography fontWeight={900}>利益</Typography>
                <Typography fontWeight={900}>{Math.round(profit).toLocaleString('ja-JP')}円</Typography>
              </Stack>
            </Stack>
          </Stack>
        </Stack>
      </CardContent>
    </Card>
  );
}

export function CattleDetail() {
  const { id } = useParams();
  const location = useLocation();
  const [cattle, setCattle] = useState<AnyRow | null>(null);
  const [planSnapshot, setPlanSnapshot] = useState<CattlePlanSnapshot | null>(null);
  const [readError, setReadError] = useState('');
  const [breedings, setBreedings] = useState<AnyRow[]>([]);
  const [vaccines, setVaccines] = useState<AnyRow[]>([]);
  const [schedules, setSchedules] = useState<AnyRow[]>([]);
  const [treatments, setTreatments] = useState<AnyRow[]>([]);
  const [verifiedTreatmentIds, setVerifiedTreatmentIds] = useState<Set<string>>(new Set());
  const [treatmentIdentityHints, setTreatmentIdentityHints] = useState<string[]>([]);
  const [historyIdentityHoldCount, setHistoryIdentityHoldCount] = useState(0);
  const [treatmentLoadWarning, setTreatmentLoadWarning] = useState(false);
  const [calvings, setCalvings] = useState<AnyRow[]>([]);
  const [calves, setCalves] = useState<AnyRow[]>([]);
  const [sales, setSales] = useState<AnyRow[]>([]);
  const [feedCostTotal, setFeedCostTotal] = useState<number | null>(null);
  const [expenseTotals, setExpenseTotals] = useState<AnimalExpenseTotals | null>(null);
  const [farmExpenseAllocation, setFarmExpenseAllocation] = useState(0);
  const [acquisitionAllocation, setAcquisitionAllocation] = useState<BreedingCattleUnallocatedAcquisitionCost | null>(null);
  const [loading, setLoading] = useState(true);
  const [showActivityChoices, setShowActivityChoices] = useState(() => new URLSearchParams(location.search).get('qrAction') === 'record');
  useEffect(() => {
    if (new URLSearchParams(location.search).get('qrAction') === 'record') setShowActivityChoices(true);
  }, [location.search]);

  useEffect(() => {
    let active = true;
    async function load() {
      if (!id) return;
      setLoading(true);
      setFeedCostTotal(null);
      setExpenseTotals(null);
      setReadError('');
      setPlanSnapshot(null);
      setTreatmentIdentityHints([]);
      setHistoryIdentityHoldCount(0);
      setTreatmentLoadWarning(false);
      const cattleData = await getCattle(id);
      if (!active) return;
      setCattle(cattleData as AnyRow);
      const selected = cattleData as AnyRow;
      const [feedCost, animalExpenses, unallocatedAcquisitionCost, allocatedFarmExpense] = await Promise.all([
        getAnimalFeedCostTotal('cattle', id, String(selected.earTag || '')).catch(() => null),
        getAnimalExpenseTotals('cattle', id, String(selected.earTag || '')).catch(() => null),
        getBreedingCattleUnallocatedAcquisitionCost(cattleData as Cattle).catch(() => null),
        Promise.all([
          getCattleFarmExpenseAllocation(id).catch(() => 0),
          getAllFarmExpenseAllocation('cattle', id).catch(() => 0),
        ]).then(([cattleOnly, all]) => cattleOnly + all),
      ]);
      if (!active) return;
      setFeedCostTotal(feedCost);
      setExpenseTotals(animalExpenses);
      setFarmExpenseAllocation(allocatedFarmExpense);
      setAcquisitionAllocation(unallocatedAcquisitionCost);
      const [snapshot, vaccineData, scheduleData, treatmentData] = await Promise.all([
        getCattlePlanSnapshot(),
        getVaccineList().catch(() => []),
        getScheduleList().catch(() => []),
        getTreatmentList().then(rows => ({ rows, failed: false }), () => ({ rows: [], failed: true })),
      ]);
      if (!active) return;
      setTreatmentLoadWarning(treatmentData.failed);
      const [calfData, cattleLedger] = await Promise.all([
        getAllRecords<AnyRow & { id: string | number }>('calves'),
        getAllRecords<AnyRow & { id: string | number }>('cattle'),
      ]);
      if (!active) return;
      setPlanSnapshot(snapshot);
      const breedingData = [...snapshot.breedings] as AnyRow[];
      const calvingData = [...snapshot.calvings] as AnyRow[];
      const salesData = [...snapshot.sales] as AnyRow[];
      const cycleDays = snapshot.cycleDays || 21;
      setBreedings(breedingData.map((row) => withEtHeatBasedSchedule(row, cycleDays)).filter((row) => hasBreedingAnimalLink(row) ? String(resolveBoundBreedingCow(row,cattleLedger)?.id ?? '')===String(selected.id) : sameCow(row, selected)));
      setVaccines((vaccineData as AnyRow[]).filter((row) => sameCow(row, selected)));
      const completed = completedScheduleIds(scheduleData, { cattle: cattleLedger, calves: calfData }, { treatments: treatmentData.rows, vaccines: vaccineData, ...snapshot }, localCattlePlanToday());
      setSchedules((scheduleData as AnyRow[]).filter((row) => sameCow(row, selected)).map(row => completed.has(String(row.id)) ? { ...row, status: '完了' } : row));
      const treatmentLedger = {
        cattle: [selected, ...cattleLedger.filter(row => String(row.id) !== String(selected.id))], calves: calfData,
      };
      setTreatmentIdentityHints(Array.from(new Set(unmatchedMedicationHintsForCattle(selected, treatmentData.rows as AnyRow[], treatmentLedger))));
      const matchesSelected = (row: AnyRow) => {
        const matched = resolveTreatmentAnimal(row, treatmentLedger);
        return matched?.kind === 'cattle' && String(matched.animal.id) === String(selected.id);
      };
      const rows = treatmentData.rows as AnyRow[];
      setVerifiedTreatmentIds(new Set(rows.filter(matchesSelected).map(row => String(row.id))));
      setTreatments(rows.filter(row => {
        if (row.recordType !== '投薬' && row.recordType !== '経過観察') return sameCow(row, selected);
        return matchesSelected(row);
      }));
      const calvingHistory = calvingData.map(row => ({row, cow: resolveHistoryCalvingCow(row, cattleLedger)}));
      const saleHistory = salesData.map(row => ({row, cow: resolveHistorySaleCow(row, calfData, cattleLedger)}));
      const selectedHistory = (entry: {row: AnyRow; cow: Readonly<Record<string, any>> | undefined}) =>
        entry.cow && String(entry.cow.id) === String(selected.id);
      setCalvings(calvingHistory.filter(selectedHistory).map(entry => entry.row));
      setCalves((calfData as AnyRow[]).filter((row) => isChildOf(row, selected)));
      setSales(saleHistory.filter(selectedHistory).map(entry => entry.row));
      setHistoryIdentityHoldCount([...calvingHistory,...saleHistory].filter(entry =>
        !entry.cow && (sameCow(entry.row, selected) ||
          (entry.row.targetType === '子牛' && String(entry.row.motherName || '').trim() !== '' &&
           String(entry.row.motherName).trim() === String(selected.name || '').trim()))).length);
      setLoading(false);
    }
    void load().catch(() => {
      if (!active) return;
      setReadError('個体カルテを読み込めませんでした。画面を開き直してください。');
      setLoading(false);
    });
    return () => { active = false; };
  }, [id]);

  const timeline = useMemo(() => {
    const items: TimelineItem[] = [];
    if (cattle) {
      const registeredDate = dateOnly(cattle.createdAt || cattle.updatedAt || cattle.birthday);
      if (registeredDate) items.push({ id: `cattle-${cattle.id}`, date: registeredDate, category: '個体', title: '個体を登録', detail: `耳標 ${value(cattle.earTag)}　${value(cattle.name)}`, to: `/cattle/${cattle.id}/edit` });
    }
    breedings.forEach((row) => {
      const common = `種雄牛・受精卵：${value(row.bullName || row.embryoSireName || row.embryoNumber)}`;
      const to = `/breedings/${row.id}/edit`;
      const heatDate = dateOnly(row.heatDate);
      if (heatDate) items.push({ id: `heat-${row.id}`, date: heatDate, category: '発情', title: '発情を確認', detail: value(row.heatMemo || row.note), to });
      const inseminationDate = dateOnly(row.inseminationDate || row.serviceDate);
      if (inseminationDate) items.push({ id: `insemination-${row.id}`, date: inseminationDate, category: '種付', title: '人工授精・種付', detail: common, to });
      const transferDate = dateOnly(row.transferDate || row.actualTransferDate);
      if (transferDate) items.push({ id: `transfer-${row.id}`, date: transferDate, category: '移植', title: '受精卵移植', detail: common, to });
      for(const check of pregnancyHistory(row)) items.push({id:`pregnancy-${row.id}-${check.id||'initial'}`,date:check.date,category:'妊娠鑑定',
        title:`結果：${check.result}（過去の鑑定）`, detail:value(check.note),to:`/pregnancy-checks/${row.id}/edit?returnTo=${encodeURIComponent(`/cattle/${id}`)}`});
      const pregnancyDate = dateOnly(row.pregnancyCheckDate || row.pregnancyDiagnosisDate);
      if (pregnancyDate) items.push({ id: `pregnancy-${row.id}`, date: pregnancyDate, category: '妊娠鑑定', title: `結果：${value(row.pregnancyResult)}`, detail: value(row.pregnancyMemo || row.note), to: `/pregnancy-checks/${row.id}/edit?returnTo=${encodeURIComponent(`/cattle/${id}`)}` });
    });
    calvings.forEach((row) => {
      const date = dateOnly(row.actualCalvingDate || row.calvingDate);
      if (date) items.push({ id: `calving-${row.id}`, date, category: '分娩', title: `結果：${value(row.calvingResult)}`, detail: `子牛：${value(row.calfName)}　性別：${formatSex(row.calfSex)}`, to: `/calvings/${row.id}/edit` });
    });
    treatments.forEach((row) => {
      const date = dateOnly(row.treatmentDate);
      const medication = row.recordType === '投薬';
      const observation = row.recordType === '経過観察';
      if (date) items.push({ id: `treatment-${row.id}`, date, category: row.recordType === '削蹄' ? '削蹄' : medication ? '投薬' : observation ? '経過観察' : '治療',
        title: row.recordType === '削蹄' ? value(row.procedurePurpose || '削蹄') : medication ? '投薬を記録' : observation ? value(row.symptom || '経過・様子見を記録') : value(row.symptom || '治療記録'),
        detail: medication ? medicationHistoryDetail(row) : observation ? `経過：${value(row.progress)}　${value(row.note)}` : `薬剤：${value(row.medicine)}　経過：${value(row.progress)}`,
        to: treatmentHistoryEditPath(row, `/cattle/${cattle?.id || id}`) });
    });
    vaccines.forEach((row) => {
      const date = dateOnly(row.vaccinationDate);
      if (date) items.push({ id: `vaccine-${row.id}`, date, category: 'ワクチン', title: value(row.vaccineName), detail: `状態：${value(row.status)}　次回：${value(row.nextDueDate)}`, to: `/vaccines/${row.id}/edit` });
    });
    sales.forEach((row) => {
      const date = dateOnly(row.saleDate || row.shippingDate || row.shippingPlanDate || row.createdAt);
      if (!date) return;
      const isCalfSale = row.targetType === '子牛' && Boolean(row.motherName || row.cowName);
      items.push({
        id: `sale-${row.id}`,
        date,
        category: isCalfSale ? '子牛販売' : '販売',
        title: isCalfSale ? `${value(row.targetName || row.targetNumber)}を${value(row.status || '販売')}` : value(row.status || '出荷・販売'),
        detail: `市場・買受人：${value(row.marketName || row.buyer)}　価格：${formatYen(row.salePrice)}`,
        to: `/sales/${row.id}/edit`,
      });
    });
    schedules.forEach((row) => {
      if (row.status !== '完了') return;
      const date = dateOnly(row.dueDate);
      if (date) items.push({ id: `schedule-${row.id}`, date, category: 'その他', title: value(row.title || row.scheduleType), detail: value(row.memo || row.status), to: `/schedules/${row.id}/edit` });
    });
    const unique = new Map<string, TimelineItem>();
    items.forEach((item) => {
      const key = [item.date, item.category, normalizeText(item.title), normalizeText(item.detail)].join('|');
      if (!unique.has(key)) unique.set(key, item);
    });
    return Array.from(unique.values()).sort((a, b) => b.date.localeCompare(a.date));
  }, [breedings, calvings, cattle, id, sales, schedules, treatments, vaccines]);

  const serviceHistory = useMemo(() => {
    const rows = breedings
      .filter((row) => Boolean(dateOnly(row.inseminationDate || row.serviceDate) || dateOnly(row.transferDate || row.actualTransferDate)))
      .sort((a, b) => {
        const aDate = dateOnly(a.transferDate || a.actualTransferDate || a.inseminationDate || a.serviceDate);
        const bDate = dateOnly(b.transferDate || b.actualTransferDate || b.inseminationDate || b.serviceDate);
        return bDate.localeCompare(aDate);
      });
    const unique = new Map<string, AnyRow>();
    rows.forEach((row) => {
      const serviceDate = dateOnly(row.transferDate || row.actualTransferDate || row.inseminationDate || row.serviceDate);
      const method = row.transferDate || row.actualTransferDate || row.breedingMethod === '受精卵移植' ? 'et' : 'ai';
      const source = normalizeText(row.bullName || row.embryoSireName || row.embryoNumber);
      const key = [serviceDate, method, source].join('|');
      const current = unique.get(key);
      if (!current) {
        unique.set(key, row);
        return;
      }
      const rowScore = [row.pregnancyCheckDate, row.pregnancyDiagnosisDate, row.pregnancyResult, row.expectedCalvingDate, row.breedingStatus, row.calvingId].filter(Boolean).length;
      const currentScore = [current.pregnancyCheckDate, current.pregnancyDiagnosisDate, current.pregnancyResult, current.expectedCalvingDate, current.breedingStatus, current.calvingId].filter(Boolean).length;
      if (rowScore > currentScore) unique.set(key, row);
    });
    return Array.from(unique.values());
  }, [breedings]);

  const totalRecords = timeline.length;
  const serviceCount = serviceHistory.length;
  const calvingHistory = useMemo(
    () => calvings
      .filter((row) => Boolean(dateOnly(row.actualCalvingDate || row.calvingDate)))
      .sort((a, b) => dateOnly(b.actualCalvingDate || b.calvingDate).localeCompare(dateOnly(a.actualCalvingDate || a.calvingDate))),
    [calvings]
  );
  const importedOffspringHistory = useMemo<AnyRow[]>(
    () => Array.isArray(cattle?.importedOffspringHistory) ? cattle.importedOffspringHistory : [],
    [cattle]
  );
  const importedLastParity = useMemo(() => {
    const parities = importedOffspringHistory
      .map((row) => numericValue(row.parity))
      .filter((row): row is number => row !== null && row > 0);
    return parities.length > 0 ? Math.max(...parities) : importedOffspringHistory.length;
  }, [importedOffspringHistory]);
  const currentOffspringHistory = useMemo(() => {
    const calvingsAsc = [...calvingHistory].reverse();
    return calvingsAsc.map((calving, index) => {
      const birthday = dateOnly(calving.actualCalvingDate || calving.calvingDate);
      const calvingId = String(calving.id || '');
      const linkedByCalvingId = calves.filter((calf) => calvingId && String(calf.calvingId || '') === calvingId);
      const linkedByBirthday = calves.filter((calf) => birthday && dateOnly(calf.birthDate || calf.birthday) === birthday);
      const calfCandidates = linkedByCalvingId.length > 0 ? linkedByCalvingId : linkedByBirthday;
      const calf = calfCandidates.length === 1
        ? calfCandidates[0]
        : calfCandidates.find((item) => calving.calfName && String(item.name || '') === String(calving.calfName)) || calfCandidates[0];
      const calfBirthday = dateOnly(calf?.birthDate || calf?.birthday || birthday);
      const sale = sales.find((row) => {
        if (row.targetType !== '子牛') return false;
        if (calf && row.calfId && String(row.calfId) === String(calf.id)) return true;
        if (calvingId && row.calvingId && String(row.calvingId) === calvingId) return true;
        if (!calf || !calfBirthday || dateOnly(row.birthday) !== calfBirthday) return false;
        const calfNumbers = [calf.calfNumber, calf.earTag, calf.identificationNumber]
          .map((item) => String(item || '').trim())
          .filter(Boolean);
        const targetNumber = String(row.targetNumber || '').trim();
        const targetName = String(row.targetName || '').trim();
        return Boolean(targetNumber && calfNumbers.includes(targetNumber)) ||
          Boolean(targetName && String(calf.name || '').trim() === targetName);
      });
      const linkedBreeding = breedings.find((row) => calving.breedingId && String(row.id) === String(calving.breedingId)) ||
        breedings.find((row) => calf?.breedingId && String(row.id) === String(calf.breedingId));

      return {
        id: `current-${calving.id || index}`,
        parity: importedLastParity + index + 1,
        birthday: calfBirthday || birthday,
        sex: calf?.sex || calving.calfSex || '',
        sire: calf?.sire || calf?.sireName || calving.calfSire || calving.sire || linkedBreeding?.bullName || linkedBreeding?.embryoSireName || '',
        salePrice: sale?.salePrice || '',
      };
    });
  }, [breedings, calves, calvingHistory, importedLastParity, sales]);
  const offspringHistory = useMemo(() => {
    const importedRows = importedOffspringHistory.map((row, index) => ({
      id: `imported-${row.parity || index}`,
      parity: numericValue(row.parity) || index + 1,
      birthday: dateOnly(row.birthday),
      sex: row.sex || '',
      sire: row.sire || '',
      salePrice: row.salePrice || '',
    }));
    return [...importedRows, ...currentOffspringHistory].sort((a, b) => Number(a.parity) - Number(b.parity));
  }, [currentOffspringHistory, importedOffspringHistory]);
  const parityCount = offspringHistory.length > 0
    ? Math.max(...offspringHistory.map((row) => Number(row.parity) || 0))
    : Number(cattle?.parity || 0);
  const latestCalvingDate = calvingHistory.length > 0 ? dateOnly(calvingHistory[0].actualCalvingDate || calvingHistory[0].calvingDate) : '';
  const latestCalf = useMemo(() => {
    if (calves.length === 0) return null;
    const sorted = [...calves].sort((a, b) => dateOnly(b.birthDate || b.birthday).localeCompare(dateOnly(a.birthDate || a.birthday)));
    return sorted[0] || null;
  }, [calves]);

  const breedingPerformance = useMemo(() => {
    const calvingsAsc = [...calvingHistory].reverse();
    const calvingIntervals: number[] = [];
    for (let index = 1; index < calvingsAsc.length; index += 1) {
      const previous = dateOnly(calvingsAsc[index - 1].actualCalvingDate || calvingsAsc[index - 1].calvingDate);
      const current = dateOnly(calvingsAsc[index].actualCalvingDate || calvingsAsc[index].calvingDate);
      const diff = dayDiff(previous, current);
      if (diff !== null && diff >= 250 && diff <= 800) calvingIntervals.push(diff);
    }

    const gestationDays: number[] = [];
    const openDaysHistory: number[] = [];
    calvingsAsc.forEach((calving, index) => {
      const calvingDate = dateOnly(calving.actualCalvingDate || calving.calvingDate);
      const linked = breedings.find((row) => calving.breedingId && String(row.id) === String(calving.breedingId));
      const candidate = linked || [...breedings]
        .filter((row) => ['受胎', '妊娠'].includes(String(row.pregnancyResult || '')))
        .filter((row) => {
          const serviceDate = dateOnly(row.serviceDate || row.inseminationDate || row.transferDate || row.actualTransferDate);
          return Boolean(serviceDate && serviceDate <= calvingDate);
        })
        .sort((a, b) => dateOnly(b.serviceDate || b.inseminationDate || b.transferDate || b.actualTransferDate).localeCompare(dateOnly(a.serviceDate || a.inseminationDate || a.transferDate || a.actualTransferDate)))[0];
      const conceptionDate = candidate ? dateOnly(candidate.serviceDate || candidate.inseminationDate || candidate.transferDate || candidate.actualTransferDate) : '';
      const gestation = dayDiff(conceptionDate, calvingDate);
      const validGestation = gestation !== null && gestation >= 240 && gestation <= 320;
      if (validGestation && gestation !== null) gestationDays.push(gestation);
      if (validGestation && index > 0) {
        const previousCalvingDate = dateOnly(calvingsAsc[index - 1].actualCalvingDate || calvingsAsc[index - 1].calvingDate);
        const open = dayDiff(previousCalvingDate, conceptionDate);
        if (open !== null && open >= 0 && open <= 400) openDaysHistory.push(open);
      }
    });

    return {
      averageOpenDays: averageDays(openDaysHistory),
      averageGestationDays: averageDays(gestationDays),
      averageCalvingInterval: averageDays(calvingIntervals)
    };
  }, [breedings, calvingHistory]);

  const openDays = useMemo(() => {
    if (!latestCalvingDate) return null;
    const conceptionDate = breedings.filter((row) => ['妊娠', '受胎'].includes(String(row.pregnancyResult || '')))
      .map((row) => dateOnly(row.serviceDate || row.inseminationDate || row.transferDate || row.actualTransferDate))
      .filter((date) => date && date >= latestCalvingDate).sort((a, b) => b.localeCompare(a))[0];
    const start = new Date(`${latestCalvingDate}T00:00:00`);
    const end = new Date(`${conceptionDate || dateOnly(new Date().toISOString())}T00:00:00`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
    return { days: Math.max(0, Math.floor((end.getTime() - start.getTime()) / 86400000)), status: conceptionDate ? '確定' : '現在', latestCalvingDate };
  }, [breedings, latestCalvingDate]);

  const currentBreedingState = useMemo(() => {
    const pregnantRows = breedings
      .filter((row) => ['妊娠', '受胎'].includes(String(row.pregnancyResult || '')))
      .filter((row) => String(row.breedingStatus || row.status || '') !== '分娩済み')
      .filter((row) => {
        const activityDate = dateOnly(row.serviceDate || row.inseminationDate || row.transferDate || row.actualTransferDate || row.heatDate);
        return !latestCalvingDate || !activityDate || activityDate > latestCalvingDate;
      })
      .sort((a, b) => {
        const aDate = dateOnly(a.pregnancyCheckDate || a.pregnancyDiagnosisDate || a.transferDate || a.inseminationDate || a.heatDate);
        const bDate = dateOnly(b.pregnancyCheckDate || b.pregnancyDiagnosisDate || b.transferDate || b.inseminationDate || b.heatDate);
        return bDate.localeCompare(aDate);
      });

    const currentPregnancy = pregnantRows[0];
    if (currentPregnancy) {
      const expected = dateOnly(currentPregnancy.expectedCalvingDate);
      const days = expected ? daysUntil(expected) : null;
      return {
        title: '受胎中',
        primary: expected ? `分娩予定日：${expected}` : '分娩予定日：未登録',
        secondary: days === null
          ? '妊娠鑑定：受胎'
          : days >= 0
            ? `分娩予定まであと${days}日`
            : `分娩予定日を${Math.abs(days)}日超過`,
      };
    }

    if (openDays) {
      return {
        title: '空胎',
        primary: `空胎日数：${openDays.days}日（${openDays.status}）`,
        secondary: `直近分娩日：${openDays.latestCalvingDate}`,
      };
    }

    return {
      title: '繁殖状況',
      primary: '現在の繁殖状態を記録から判定できません',
      secondary: latestCalvingDate ? `直近分娩日：${latestCalvingDate}` : '直近分娩日：-',
    };
  }, [breedings, latestCalvingDate, openDays]);

  const hasPostCalvingBreeding = useMemo(() => {
    if (!latestCalvingDate) return false;
    return breedings.some((row) => {
      const date = dateOnly(row.serviceDate || row.inseminationDate || row.transferDate || row.actualTransferDate || row.heatDate);
      return Boolean(date && date > latestCalvingDate);
    });
  }, [breedings, latestCalvingDate]);

  const nextActions = useMemo(() => {
    const actions: NextAction[] = [];

    const latestEtActivityDate = breedings
      .filter((row) => row.breedingMethod === '受精卵移植')
      .map((row) => dateOnly(row.transferDate || row.actualTransferDate || row.transferPlannedDate))
      .filter(Boolean)
      .sort((a, b) => b.localeCompare(a))[0] || '';

    const latestEtDoneDate = breedings
      .filter((row) => row.breedingMethod === '受精卵移植')
      .map((row) => dateOnly(row.transferDate || row.actualTransferDate))
      .filter(Boolean)
      .sort((a, b) => b.localeCompare(a))[0] || '';

    breedings.forEach((row) => {
      const breedingActivityDate = dateOnly(row.serviceDate || row.inseminationDate || row.transferDate || row.actualTransferDate || row.heatDate);
      if (latestCalvingDate && breedingActivityDate && breedingActivityDate <= latestCalvingDate) return;

      const pregnancyResult = String(row.pregnancyResult || '未鑑定');
      const breedingStatus = String(row.breedingStatus || row.status || '');
      const isCalved = breedingStatus === '分娩済み';
      const isPregnant = ['受胎', '妊娠'].includes(pregnancyResult);
      const isEmpty = ['空胎', '不受胎'].includes(pregnancyResult);
      const needsRecheck = pregnancyResult === '再鑑定予定';
      const hasPregnancyCheck = Boolean(dateOnly(row.pregnancyCheckDate || row.pregnancyDiagnosisDate));
      if (isCalved) return;

      if (!isPregnant && !needsRecheck && !hasPregnancyCheck) {
        const date = dateOnly(row.pregnancyCheckExpectedDate);
        if (date) actions.push({ id: `pregnancy-${row.id}`, title: '妊娠鑑定', date, to: `/pregnancy-checks/${row.id}/edit?returnTo=${encodeURIComponent(`/cattle/${id}`)}`, actionLabel: '妊娠鑑定を登録' });
      }

      const transferPlannedDate = dateOnly(row.transferPlannedDate);
      const transferDoneDate = dateOnly(row.transferDate || row.actualTransferDate);
      const hasNewerEtActivity = Boolean(latestEtActivityDate && transferPlannedDate && transferPlannedDate < latestEtActivityDate);
      if (row.breedingMethod === '受精卵移植' && transferPlannedDate && !transferDoneDate && !hasNewerEtActivity) {
        actions.push({
          id: `transfer-${row.id}`,
          title: '受精卵移植（ET）',
          date: transferPlannedDate,
          to: `/breedings/${row.id}/transfer?returnTo=${encodeURIComponent(`/cattle/${id}`)}`,
          actionLabel: '受精卵移植を実施',
        });
      }
      if (pregnancyResult === '未鑑定' || isEmpty) {
        const date = dateOnly(row.nextHeatExpectedDate);
        if (date) actions.push({ id: `next-heat-${row.id}`, title: '次回発情確認', date });
      }
      if (needsRecheck) {
        const date = dateOnly(row.recheckExpectedDate);
        if (date) actions.push({ id: `recheck-${row.id}`, title: '再鑑定', date });
      }
      if (isPregnant) {
        const date = dateOnly(row.expectedCalvingDate);
        if (date) {
          const days = daysUntil(date);
          if (days !== null && days <= 60) actions.push({ id: `feed-${row.id}`, title: '増し飼い検討', date, note: '分娩登録まで継続。配合飼料を通常より1～2kg程度増やすのは目安で、母牛の体況・飼料内容・獣医師や飼料設計に応じて調整します。' });
          actions.push({ id: `calving-${row.id}`, title: '分娩予定', date });
        }
      }
    });

    treatments.filter(row => !isAnimalBreedingInactive(cattle) || row.recordType !== '繁殖治療')
      .filter((row) => dateOnly(row.nextScheduledDate) && !isTreatmentRecovered(row, treatments)).forEach((row) => actions.push({ id: `treatment-followup-${row.id}`, title: row.progress === '要再診' ? '再診' : '治療後の次回確認', date: dateOnly(row.nextScheduledDate), note: row.symptom || row.diagnosis || row.note || undefined }));
    sales.filter((row) => row.status === '出荷予定' && dateOnly(row.shippingPlanDate)).forEach((row) => actions.push({ id: `shipping-${row.id}`, title: '出荷予定', date: dateOnly(row.shippingPlanDate), note: row.marketName || row.buyer || row.reason || undefined }));
    schedules
      .filter(row => !isAnimalBreedingInactive(cattle) || !isBreedingLifecycleSchedule(row))
      .filter((row) => isPendingSchedule(row) && dateOnly(row.dueDate))
      .filter((row) => {
        const label = `${row.scheduleType || ''} ${row.title || ''}`;
        const dueDate = dateOnly(row.dueDate);

        if (label.includes('受精卵移植')) {
          if (latestEtDoneDate && dueDate && dueDate <= latestEtDoneDate) return false;
          if (latestEtActivityDate && dueDate && dueDate < latestEtActivityDate) return false;
        }

        if (!label.includes('妊娠鑑定')) return true;
        return !latestCalvingDate || hasPostCalvingBreeding;
      })
      .forEach((row) => actions.push({ id: `schedule-${row.id}`, title: value(row.title || row.scheduleType), date: dateOnly(row.dueDate), note: row.memo || undefined }));

    const unique = new Map<string, NextAction>();
    actions.forEach((action) => {
      const key = `${action.title}|${action.date}`;
      if (!unique.has(key)) unique.set(key, action);
    });
    return Array.from(unique.values()).sort((a, b) => a.date.localeCompare(b.date));
  }, [breedings, cattle, hasPostCalvingBreeding, id, latestCalvingDate, sales, schedules, treatments]);

  if (loading) return <Typography>読み込み中...</Typography>;
  if (readError) return <Alert severity="error">{readError}</Alert>;
  if (!cattle) return <Alert severity="error">牛の情報が見つかりません。</Alert>;

  const query = new URLSearchParams({ targetNumber: cattle.earTag || '', targetName: cattle.name || '', cattleId: cattle.id || '', returnTo: `/cattle/${cattle.id}` }).toString();
  const breedingCheckQuery = new URLSearchParams({ targetNumber: cattle.earTag || '', targetName: cattle.name || '', cattleId: cattle.id || '', recordType: '繁殖治療', entry: 'breeding-check', returnTo: `/cattle/${cattle.id}` }).toString();
  const compactCellSx = { py: 0.45, px: 1.25 };
  const productionCostTotal = feedCostTotal === null || expenseTotals === null ? null : feedCostTotal + expenseTotals.nonFeedTotal + farmExpenseAllocation;
  const acquisitionCostValue = numericValue(cattle.acquisitionCost ?? cattle.acquisitionPrice) ?? 0;
  const acquisitionDateValue = dateOnly(cattle.acquisitionDate);
  const hasAcquisitionInfo = Boolean(cattle.acquisitionMethod || acquisitionDateValue || acquisitionCostValue > 0);
  const soldSale = sales.find((row) => row.status === '販売済み' && row.targetType === '成牛' && !row.deletedAt && planAnimalMatch(row, cattle) === 'match');
  const isSold = Boolean(soldSale);
  const isDeceased = isAnimalDeceased(cattle);
  const breedingInactive = isAnimalBreedingInactive(cattle);
  const canRegisterActivity = !isSold && !isDeceased;
  const lifecycleLabel = animalLifecycleLabel(cattle);
  const lifecycleQuery = new URLSearchParams({ animalKind: 'cattle', animalId: String(cattle.id), returnTo: `/cattle/${cattle.id}` });
  const soldSalePrice = numericValue(soldSale?.salePrice);
  const soldProductionCost = numericValue(soldSale?.productionCostSnapshot);
  const soldProfit = numericValue(soldSale?.profitSnapshot);
  const soldCostBreakdown = soldSale?.productionCostBreakdownSnapshot as SoldCostBreakdown | undefined;

  const todayDate = localCattlePlanToday();
  const cattleListPath = cattle.stage === '育成牛' ? '/cattle/growing' : '/cattle';
  const growingAgeLabel = cattle.stage === '育成牛' ? formatAnimalAge(cattle, todayDate) : '';
  const sharedPlanSummary = planSnapshot ? resolveCattleBreedingPlans(cattle, planSnapshot, todayDate) : null;
  // Preserve existing manual/care/shipping extraction. Automatic breeding plans
  // displayed below come only from the shared projection used by the cattle list.
  const otherNextActions = nextActions.filter((action) => ['schedule-', 'treatment-followup-', 'shipping-'].some((prefix) => action.id.startsWith(prefix)));

  return (
    <Stack spacing={1.5}>
      <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" className="no-print">
        <Button component={RouterLink} to={isSold ? '/cattle/sold' : isDeceased ? `${cattleListPath}?state=deceased` : cattleListPath} variant="outlined">{isSold ? '販売済み牛一覧へ戻る' : isDeceased ? '死亡履歴へ戻る' : '個体一覧へ戻る'}</Button>
        <Button component={RouterLink} to={`/cattle/${cattle.id}/edit`} variant="outlined">編集</Button>
        <Button variant="contained" onClick={() => window.print()}>印刷する</Button>
        {canRegisterActivity && <QrAnimalLabelButton kind="cattle" animal={cattle} />}
      </Stack>
      <Card className="print-card"><CardContent sx={{ p: { xs: 1.5, sm: 2 }, '&:last-child': { pb: { xs: 1.5, sm: 2 } } }}><Stack spacing={1.25}>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={0.75} alignItems={{ sm: 'center' }}>
          <Typography variant="h5" fontWeight={800}>個体カルテ：{value(cattle.name)}</Typography>
          {isSold && <Chip label="販売済み" size="small" />}
          {!isSold && lifecycleLabel && <Chip label={lifecycleLabel} size="small" color={isDeceased ? 'default' : 'warning'} />}
        </Stack>
        <Typography color="text.secondary">耳標 {value(cattle.earTag)}　個体識別番号 {value(cattle.identificationNumber)}</Typography>
        <AnimalLifecycleCard animal={cattle} kind="cattle" animalId={cattle.id} />
        {isSold ? (
          <Card variant="outlined">
            <CardContent sx={{ py: 1.25, '&:last-child': { pb: 1.25 } }}>
              <Stack spacing={0.8}>
                <Typography fontWeight={900}>販売結果</Typography>
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0.75, sm: 4 }} useFlexGap flexWrap="wrap">
                  <Stack spacing={0.05} sx={{ minWidth: 130 }}>
                    <Typography variant="body2" color="text.secondary">販売日</Typography>
                    <Typography fontWeight={800}>{dateOnly(soldSale?.saleDate) || '-'}</Typography>
                  </Stack>
                  <Stack spacing={0.05} sx={{ minWidth: 150 }}>
                    <Typography variant="body2" color="text.secondary">販売額</Typography>
                    <Typography variant="h6" fontWeight={900}>{soldSalePrice !== null ? `${Math.round(soldSalePrice).toLocaleString('ja-JP')}円` : '-'}</Typography>
                  </Stack>
                  <Stack spacing={0.05} sx={{ minWidth: 150 }}>
                    <Typography variant="body2" color="text.secondary">販売時生産費</Typography>
                    <Typography variant="h6" fontWeight={900}>{soldProductionCost !== null ? `${Math.round(soldProductionCost).toLocaleString('ja-JP')}円` : '要確認'}</Typography>
                  </Stack>
                  <Stack spacing={0.05} sx={{ minWidth: 150 }}>
                    <Typography variant="body2" color="text.secondary">利益</Typography>
                    <Typography variant="h6" fontWeight={900}>{soldProfit !== null ? `${Math.round(soldProfit).toLocaleString('ja-JP')}円` : '要確認'}</Typography>
                  </Stack>
                </Stack>
                <Typography variant="body2" color="text.secondary">{soldProductionCost !== null && soldProfit !== null ? '販売時に確定した生産費・利益を表示しています。' : '生産費・利益の未確定項目は要確認と表示しています。'}</Typography>
              </Stack>
            </CardContent>
          </Card>
        ) : !isDeceased ? (
          <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
            <Card variant="outlined" sx={{ flex: 1 }}><CardContent sx={{ py: 1.25, '&:last-child': { pb: 1.25 } }}><Stack spacing={0.5}><Typography fontWeight={900}>今の状態</Typography><Typography variant="h6" fontWeight={900}>{breedingInactive ? lifecycleLabel : currentBreedingState.title}</Typography><Typography fontWeight={800}>{breedingInactive ? '繁殖対象外' : currentBreedingState.primary}</Typography><Typography color="text.secondary">{breedingInactive ? '販売・出荷までは在籍として管理します。' : currentBreedingState.secondary}</Typography></Stack></CardContent></Card>
            <Card variant="outlined" sx={{ flex: 1 }}>
              <CardContent sx={{ py: 1.25, '&:last-child': { pb: 1.25 } }}>
                <Stack spacing={0.5}>
                  <Typography fontWeight={900}>次の予定</Typography>
                  {!breedingInactive && <CattleBreedingPlanItems animal={cattle} summary={sharedPlanSummary} today={todayDate} hideEmpty={otherNextActions.length > 0} />}
                  {otherNextActions.slice(0, 3).map((action) => <Stack key={action.id} spacing={0.25}><Typography fontWeight={800}>{action.title}</Typography><Typography color="text.secondary">予定日：{action.date}</Typography>{action.note && <Typography variant="body2" color="text.secondary">{action.note}</Typography>}{action.to && <Button component={RouterLink} to={action.to} variant="outlined" size="small" className="no-print" sx={{ alignSelf: 'flex-start' }}>{action.actionLabel || '登録する'}</Button>}</Stack>)}
                </Stack>
              </CardContent>
            </Card>
            <Card variant="outlined" sx={{ flex: 1 }}><CardContent sx={{ py: 1.25, '&:last-child': { pb: 1.25 } }}><Stack spacing={0.5}><Typography fontWeight={900}>子牛情報</Typography>{latestCalf ? <><Typography fontWeight={800}>直近の子牛：{calfDisplayName(latestCalf)}</Typography><Typography color="text.secondary">耳標番号：{calfEarTag(latestCalf)}</Typography><Typography color="text.secondary">生年月日：{value(dateOnly(latestCalf.birthDate || latestCalf.birthday))}</Typography><Typography color="text.secondary">性別：{formatSex(latestCalf.sex)}</Typography><Button component={RouterLink} to={`/calves/${latestCalf.id}`} variant="outlined" size="small" className="no-print" sx={{ alignSelf: 'flex-start' }}>子牛を見る</Button></> : <Typography color="text.secondary">この個体に連動する子牛はまだありません。</Typography>}</Stack></CardContent></Card>
          </Stack>
        ) : null}
        <Card variant="outlined"><CardContent sx={{ py: 1.25, '&:last-child': { pb: 1.25 } }}>
          <TreatmentHistoryPanel rows={treatments} returnTo={`/cattle/${cattle.id}`}
            createPath={canRegisterActivity ? `/treatments/new?${query}` : undefined}
            hoofCreatePath={canRegisterActivity ? `/hoof-care/new?${query}` : undefined}
            loadError={treatmentLoadWarning ? '治療・投薬の一覧を読み込めませんでした。履歴がないわけではありません。画面を開き直して確認してください。' : undefined}
            canEdit={!isSold} canDeleteRecord={row => verifiedTreatmentIds.has(String(row.id))} onRecordDeleted={id => setTreatments(current => current.filter(row => String(row.id) !== id))} />
          {historyIdentityHoldCount > 0 && <Alert severity="warning" className="no-print">個体との紐付けが確認できない販売・分娩記録が{historyIdentityHoldCount}件あります。元の記録は各一覧に保持しています。</Alert>}
          {treatmentIdentityHints.length > 0 && <Alert severity="warning" className="no-print"><Typography fontWeight={800}>個体との照合を確認できない投薬・経過観察記録があります</Typography>{treatmentIdentityHints.map((hint, index) => <Typography key={index} variant="body2">{hint}</Typography>)}<Typography variant="body2">元の記録と子牛台帳の移行元を確認してください。安全のため記録は自動的に結合していません。</Typography></Alert>}
        </CardContent></Card>
        {isSold && soldCostBreakdown && soldSalePrice !== null && soldProductionCost !== null && soldProfit !== null && (
          <SoldCostPieChart breakdown={soldCostBreakdown} profit={soldProfit} salePrice={soldSalePrice} />
        )}
        {isSold && !soldCostBreakdown && (
          <Alert severity="info">販売時の生産費内訳がまだありません。個体の原価を確認してから販売記録を更新してください。</Alert>
        )}
        {hasAcquisitionInfo && (
          <Card variant="outlined">
            <CardContent sx={{ py: 1, px: { xs: 1.25, sm: 1.5 }, '&:last-child': { pb: 1 } }}>
              <Stack spacing={0.6}>
                <Typography fontWeight={900}>取得情報</Typography>
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0.75, sm: 4 }} useFlexGap flexWrap="wrap">
                  <Stack spacing={0.05} sx={{ minWidth: 140 }}>
                    <Typography variant="body2" color="text.secondary">取得方法</Typography>
                    <Typography fontWeight={800}>{acquisitionMethodLabel(cattle.acquisitionMethod)}</Typography>
                  </Stack>
                  <Stack spacing={0.05} sx={{ minWidth: 140 }}>
                    <Typography variant="body2" color="text.secondary">取得日</Typography>
                    <Typography fontWeight={800}>{acquisitionDateValue || '-'}</Typography>
                  </Stack>
                  <Stack spacing={0.05} sx={{ minWidth: 160 }}>
                    <Typography variant="body2" color="text.secondary">取得原価</Typography>
                    <Typography variant="h6" fontWeight={900}>{Math.round(acquisitionCostValue).toLocaleString('ja-JP')}円</Typography>
                  </Stack>
                  {acquisitionAllocation && acquisitionAllocation.acquisitionCost > 0 && <>
                    <Stack spacing={0.05} sx={{ minWidth: 130 }}>
                      <Typography variant="body2" color="text.secondary">配賦予定</Typography>
                      <Typography fontWeight={800}>{acquisitionAllocation.allocationParity}産</Typography>
                    </Stack>
                    <Stack spacing={0.05} sx={{ minWidth: 170 }}>
                      <Typography variant="body2" color="text.secondary">配賦済み</Typography>
                      <Typography fontWeight={800}>{acquisitionAllocation.allocatedParityCount}産 / {acquisitionAllocation.allocatedAmount.toLocaleString('ja-JP')}円</Typography>
                    </Stack>
                    <Stack spacing={0.05} sx={{ minWidth: 170 }}>
                      <Typography variant="body2" color="text.secondary">未配賦残額</Typography>
                      <Typography variant="h6" fontWeight={900}>{acquisitionAllocation.remainingAmount.toLocaleString('ja-JP')}円</Typography>
                    </Stack>
                  </>}
                </Stack>
                {cattle.acquisitionMethod === 'retained' && (
                  <Typography variant="body2" color="text.secondary">子牛台帳から移行した時点の生産費を取得原価として固定しています。</Typography>
                )}
                {acquisitionAllocation && acquisitionAllocation.acquisitionCost > 0 && (
                  <Typography variant="body2" color="text.secondary">取得後に生まれた産だけを配賦済みとして数えています。</Typography>
                )}
              </Stack>
            </CardContent>
          </Card>
        )}
        {!isSold && (
          <Card variant="outlined">
            <CardContent sx={{ py: 1, px: { xs: 1.25, sm: 1.5 }, '&:last-child': { pb: 1 } }}>
              <Stack spacing={0.6}>
                <Typography fontWeight={900}>生産費</Typography>
                {feedCostTotal === null && <Alert severity="warning">飼料費を確認できないため生産費は要確認です。</Alert>}
                {expenseTotals === null && <Alert severity="warning">個体別経費を確認できないため生産費は要確認です。経費管理で確認してください。</Alert>}
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0.75, sm: 3 }} alignItems={{ sm: 'flex-end' }}>
                  <Stack spacing={0.05} sx={{ minWidth: 120 }}>
                    <Typography variant="body2" color="text.secondary">飼料費</Typography>
                    <Typography fontWeight={800}>{feedCostTotal === null ? '要確認' : `${Math.round(feedCostTotal).toLocaleString('ja-JP')}円`}</Typography>
                  </Stack>
                  <Stack spacing={0.05} sx={{ minWidth: 150 }}>
                    <Typography variant="body2" color="text.secondary">診療・医薬品費</Typography>
                    <Typography fontWeight={800}>{expenseTotals === null ? '要確認' : `${Math.round(expenseTotals.medical).toLocaleString('ja-JP')}円`}</Typography>
                  </Stack>
                  <Stack spacing={0.05} sx={{ minWidth: 120 }}>
                    <Typography variant="body2" color="text.secondary">繁殖費</Typography>
                    <Typography fontWeight={800}>{expenseTotals === null ? '要確認' : `${Math.round(expenseTotals.breeding).toLocaleString('ja-JP')}円`}</Typography>
                  </Stack>
                  {expenseTotals !== null && expenseTotals.other > 0 && (
                    <Stack spacing={0.05} sx={{ minWidth: 120 }}>
                      <Typography variant="body2" color="text.secondary">その他</Typography>
                      <Typography fontWeight={800}>{Math.round(expenseTotals.other).toLocaleString('ja-JP')}円</Typography>
                    </Stack>
                  )}
                  <Stack spacing={0.05} sx={{ minWidth: 140 }}>
                    <Typography variant="body2" color="text.secondary">農場共通経費</Typography>
                    <Typography fontWeight={800}>{Math.round(farmExpenseAllocation).toLocaleString('ja-JP')}{'\u5186'}</Typography>
                  </Stack>
                  <Stack spacing={0.05} sx={{ ml: { sm: 'auto' }, minWidth: 150 }}>
                    <Typography variant="body2" color="text.secondary">生産費合計</Typography>
                    <Typography variant="h6" fontWeight={900}>{productionCostTotal === null ? '要確認' : `${Math.round(productionCostTotal).toLocaleString('ja-JP')}円`}</Typography>
                  </Stack>
                </Stack>
              </Stack>
            </CardContent>
          </Card>
        )}
        <Typography color="text.secondary">個体ストーリー：{totalRecords}件</Typography>
        {canRegisterActivity && <>
          <Stack spacing={0.75} className="no-print">
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={0.75}>
              <Button variant="contained" size="large" fullWidth onClick={() => setShowActivityChoices((current) => !current)}>活動を登録</Button>
              <Button component={RouterLink} to={`/schedules/new?${query}`} variant="outlined" size="large" fullWidth>予定を登録</Button>
            </Stack>
            <Card variant="outlined" sx={{ bgcolor: 'action.hover' }}>
              <CardContent sx={{ py: 0.9, px: 1.25, '&:last-child': { pb: 0.9 } }}>
                <Stack spacing={0.15}>
                  <Typography variant="body2" fontWeight={900}>
                    この牛の記録は AI相談で確認できます。
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    前回授精・分娩予定・現在の繁殖段階などを確認できます。
                  </Typography>
                </Stack>
              </CardContent>
            </Card>
          </Stack>
          {showActivityChoices && <Card variant="outlined" className="no-print"><CardContent sx={{ py: 1.25, '&:last-child': { pb: 1.25 } }}><Stack spacing={1}><Typography fontWeight={900}>登録する活動を選んでください</Typography><Stack direction={{ xs: 'column', sm: 'row' }} spacing={0.75} useFlexGap flexWrap="wrap">{!breedingInactive && <><Button component={RouterLink} to={`/breedings/new?${query}`} variant="outlined">発情・種付・移植</Button><Button component={RouterLink} to={`/treatments/new?${breedingCheckQuery}`} variant="outlined">繁殖検診</Button><Button component={RouterLink} to={`/calvings/new?${query}`} variant="outlined">分娩</Button></>}<Button component={RouterLink} to={`/treatments/new?${query}`} variant="outlined">治療・投薬</Button><Button component={RouterLink} to={`/hoof-care/new?${query}`} variant="outlined">削蹄</Button><Button component={RouterLink} to={`/vaccines/new?${query}`} variant="outlined">ワクチン</Button><Button component={RouterLink} to={`/sales/new?${query}`} variant="outlined">出荷・販売</Button><Button component={RouterLink} to={`/animal-lifecycle/new?${lifecycleQuery}`} variant="outlined">死亡・廃用</Button></Stack></Stack></CardContent></Card>}
        </>}
        <Divider sx={{ my: 0.25 }} />
        <Typography variant="h5" fontWeight={900}>個体ストーリー</Typography>
        <Typography color="text.secondary">「記録を確認」を押すと、その記録の確認・編集画面を開きます。</Typography>
        {timeline.length === 0 ? <Alert severity="info">この牛の活動記録はまだありません。</Alert> : <Stack spacing={0.6}>{timeline.map((item) => <Card key={item.id} variant="outlined"><CardActionArea component={RouterLink} to={item.to}><CardContent sx={{ py: 0.75, px: 1.25, '&:last-child': { pb: 0.75 } }}><Stack direction={{ xs: 'column', sm: 'row' }} spacing={0.75} alignItems={{ sm: 'center' }}><Typography fontWeight={900} sx={{ minWidth: 105 }}>{item.date}</Typography><Chip size="small" label={item.category} /><Stack spacing={0.1} sx={{ flexGrow: 1 }}><Typography fontWeight={800}>{item.title}</Typography><Typography color="text.secondary">{item.detail}</Typography></Stack><Typography color="primary" fontWeight={800}>記録を確認 →</Typography></Stack></CardContent></CardActionArea></Card>)}</Stack>}
        <Divider sx={{ my: 0.25 }} />
        <Typography variant="h6" fontWeight={800}>基本情報</Typography>
        <Table size="small" sx={{ display: { xs: 'none', sm: 'table' }, '& td': compactCellSx }}>
          <TableBody>
            <TableRow><TableCell sx={{ fontWeight: 700 }}>耳標番号</TableCell><TableCell>{value(cattle.earTag)}</TableCell><TableCell sx={{ fontWeight: 700 }}>個体識別番号</TableCell><TableCell>{value(cattle.identificationNumber)}</TableCell></TableRow>
            <TableRow><TableCell sx={{ fontWeight: 700 }}>名号</TableCell><TableCell>{value(cattle.name)}</TableCell><TableCell sx={{ fontWeight: 700 }}>生年月日</TableCell><TableCell>{value(cattle.birthday)}{growingAgeLabel && <Typography variant="body2" color="text.secondary">{growingAgeLabel}</Typography>}</TableCell></TableRow>
            <TableRow><TableCell sx={{ fontWeight: 700 }}>産次</TableCell><TableCell>{parityCount > 0 ? `${parityCount}産` : '未経産'}</TableCell><TableCell sx={{ fontWeight: 700 }}>父牛</TableCell><TableCell>{value(cattle.sire)}</TableCell></TableRow>
            <TableRow><TableCell sx={{ fontWeight: 700 }}>母牛</TableCell><TableCell>{value(cattle.dam)}</TableCell><TableCell sx={{ fontWeight: 700 }}>備考</TableCell><TableCell>{value(cattle.note)}</TableCell></TableRow>
            {cattle.sourceCalfId && <TableRow><TableCell sx={{ fontWeight: 700 }}>移行元</TableCell><TableCell colSpan={3}><Button component={RouterLink} to={`/calves/${cattle.sourceCalfId}`} size="small" variant="outlined" className="no-print">子牛の元記録を見る</Button></TableCell></TableRow>}
          </TableBody>
        </Table>
        <Table size="small" sx={{ display: { xs: 'table', sm: 'none' }, '& td': compactCellSx }}><TableBody><TableRow><TableCell>耳標番号</TableCell><TableCell>{value(cattle.earTag)}</TableCell></TableRow><TableRow><TableCell>個体識別番号</TableCell><TableCell>{value(cattle.identificationNumber)}</TableCell></TableRow><TableRow><TableCell>名号</TableCell><TableCell>{value(cattle.name)}</TableCell></TableRow><TableRow><TableCell>生年月日</TableCell><TableCell>{value(cattle.birthday)}{growingAgeLabel && <Typography variant="body2" color="text.secondary">{growingAgeLabel}</Typography>}</TableCell></TableRow><TableRow><TableCell>産次</TableCell><TableCell>{parityCount > 0 ? `${parityCount}産` : '未経産'}</TableCell></TableRow><TableRow><TableCell>父牛</TableCell><TableCell>{value(cattle.sire)}</TableCell></TableRow><TableRow><TableCell>母牛</TableCell><TableCell>{value(cattle.dam)}</TableCell></TableRow>{cattle.sourceCalfId && <TableRow><TableCell>移行元</TableCell><TableCell><Button component={RouterLink} to={`/calves/${cattle.sourceCalfId}`} size="small" variant="outlined" className="no-print">子牛の元記録を見る</Button></TableCell></TableRow>}<TableRow><TableCell>備考</TableCell><TableCell>{value(cattle.note)}</TableCell></TableRow></TableBody></Table>
        <Divider sx={{ my: 0.25 }} />
        <Typography variant="h6" fontWeight={800}>繁殖成績</Typography>
        <Stack direction="row" spacing={0.6} useFlexGap flexWrap="wrap">
          <Chip size="small" label={`産次：${parityCount > 0 ? `${parityCount}産` : '未経産'}`} />
          <Chip size="small" label={`累計種付回数：${serviceCount}回`} />
          <Chip size="small" label={`平均空胎日数：${breedingPerformance.averageOpenDays !== null ? `${breedingPerformance.averageOpenDays}日` : '算出不可'}`} />
          <Chip size="small" label={`平均妊娠期間：${breedingPerformance.averageGestationDays !== null ? `${breedingPerformance.averageGestationDays}日` : '算出不可'}`} />
          <Chip size="small" label={`平均分娩間隔：${breedingPerformance.averageCalvingInterval !== null ? `${breedingPerformance.averageCalvingInterval}日` : '算出不可'}`} />
        </Stack>
        {offspringHistory.length > 0 && <Fragment>
          <Divider />
          <Typography variant="h6" fontWeight={800}>産歴</Typography>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>産次</TableCell>
                <TableCell>生年月日</TableCell>
                <TableCell>性別</TableCell>
                <TableCell>父牛</TableCell>
                <TableCell>販売価格</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {offspringHistory.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>{row.parity ? `${row.parity}産` : '-'}</TableCell>
                  <TableCell>{value(row.birthday)}</TableCell>
                  <TableCell>{row.sex ? formatSex(row.sex) : '-'}</TableCell>
                  <TableCell>{value(row.sire)}</TableCell>
                  <TableCell>{formatYen(row.salePrice)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Fragment>}
        <Divider />
        <Typography variant="h6" fontWeight={800}>種付履歴</Typography>
        {serviceHistory.length === 0 ? <Typography color="text.secondary">種付・移植の記録はありません。</Typography> : <Stack spacing={0.6}>{serviceHistory.map((row) => {
          const inseminationDate = dateOnly(row.inseminationDate || row.serviceDate);
          const transferDate = dateOnly(row.transferDate || row.actualTransferDate);
          const mainDate = transferDate || inseminationDate;
          const method = transferDate || row.breedingMethod === '受精卵移植' ? '受精卵移植' : '人工授精・種付';
          const source = row.bullName || row.embryoSireName || row.embryoNumber;
          const technician = row.inseminatorName || row.transferTechnician;
          const pregnancyDate = dateOnly(row.pregnancyCheckDate || row.pregnancyDiagnosisDate);
          const pregnancyResult = row.pregnancyResult && row.pregnancyResult !== '未鑑定' ? row.pregnancyResult : '未鑑定';
          return <Card key={row.id} variant="outlined"><CardContent sx={{ py: 0.8, px: 1.25, '&:last-child': { pb: 0.8 } }}><Stack spacing={0.45}><Stack direction={{ xs: 'column', sm: 'row' }} spacing={0.75} alignItems={{ sm: 'center' }}><Typography fontWeight={900} sx={{ minWidth: 105 }}>{mainDate || '-'}</Typography><Chip size="small" label={method} /><Typography fontWeight={900} sx={{ flexGrow: 1 }}>{source || '-'}</Typography><Button component={RouterLink} to={`/breedings/${row.id}/edit`} size="small" variant="outlined" className="no-print">確認・編集</Button></Stack><Stack direction={{ xs: 'column', md: 'row' }} spacing={{ xs: 0.2, md: 2 }} flexWrap="wrap" useFlexGap>{technician && <Typography color="text.secondary">担当者：{technician}</Typography>}{pregnancyDate && <Typography color="text.secondary">妊娠鑑定：{pregnancyDate}　{pregnancyResult}</Typography>}{dateOnly(row.expectedCalvingDate) && <Typography color="text.secondary">分娩予定日：{dateOnly(row.expectedCalvingDate)}</Typography>}</Stack></Stack></CardContent></Card>;
        })}</Stack>}
        {calves.length > 0 && <Fragment><Divider /><Typography variant="h6" fontWeight={800}>子牛</Typography><Stack spacing={0.75}>{[...calves].sort((a, b) => dateOnly(b.birthDate || b.birthday).localeCompare(dateOnly(a.birthDate || a.birthday))).map((calf) => <Card key={calf.id} variant="outlined"><CardActionArea component={RouterLink} to={`/calves/${calf.id}`}><CardContent sx={{ py: 1, '&:last-child': { pb: 1 } }}><Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ sm: 'center' }}><Typography fontWeight={900}>{dateOnly(calf.birthDate || calf.birthday) || '-'}</Typography><Typography fontWeight={800}>{calfDisplayName(calf)}</Typography><Typography color="text.secondary">耳標 {calfEarTag(calf)}</Typography><Typography color="text.secondary">{formatSex(calf.sex)}</Typography><Typography color="primary" fontWeight={800} sx={{ ml: { sm: 'auto' } }}>子牛を見る →</Typography></Stack></CardContent></CardActionArea></Card>)}</Stack></Fragment>}
        {vaccines.length > 0 && <Fragment><Divider /><Typography variant="h6" fontWeight={800}>ワクチン記録</Typography><SmallTable rows={vaccines} columns={[{ key: 'vaccineName', label: 'ワクチン名' }, { key: 'vaccinationDate', label: '接種日' }, { key: 'nextDueDate', label: '次回予定日' }, { key: 'status', label: '状態' }]} /></Fragment>}
        {schedules.length > 0 && <Fragment><Divider /><Typography variant="h6" fontWeight={800}>予定</Typography><SmallTable rows={schedules} columns={[{ key: 'scheduleType', label: '区分' }, { key: 'title', label: 'タイトル' }, { key: 'dueDate', label: '予定日' }, { key: 'status', label: '状態' }]} /></Fragment>}
      </Stack></CardContent></Card>
      <AnimalActivityRecords kind="cattle" animal={{ ...cattle, id: cattle.id }} canAdd={canRegisterActivity} />
    </Stack>
  );
}
