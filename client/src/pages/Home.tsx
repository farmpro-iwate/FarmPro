import { hasBreedingAnimalLink,resolveBoundBreedingCow } from '../services/breedingAnimalLink';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardActionArea,
  CardContent,
  Chip,
  Divider,
  Drawer,
  Grid,
  Stack,
  Typography
} from '@mui/material';
import { TodayTasks } from '../components/TodayTasks';
import { HomeTaskSections, type HomeTaskItem } from '../components/HomeTaskSections';
import { HomeTaskCard } from '../components/HomeTaskCard';
import { FarmStoryDisplaySettings } from '../components/FarmStoryDisplaySettings';
import { medicationFarmStoryDetail, resolveTreatmentAnimal, treatmentHistoryEditPath } from '../components/TreatmentHistory';
import { getCattleList, pullNewerCattleRecordsFromCloud } from '../services/api';
import { getCalfList, getCalfListForHomeSummary } from '../services/calfApi';
import { displayedCalfStatus } from '../services/calfPromotionView';
import { getBreedingList, getBreedingListForHomeSummary } from '../services/breedingApi';
import { fetchCalvings } from '../services/calvingsApi';
import { getTreatmentList } from '../services/treatmentApi';
import { getVaccineList } from '../services/vaccineApi';
import { getSalesList } from '../services/salesApi';
import { pullNewerCalvingRecordsFromCloud } from '../services/calvingRecordSync';
import { getMonthlyBalance } from '../services/monthlyBalanceApi';
import { formatTemporaryCalfNumber, isTemporaryCalfNumber } from '../utils/temporaryCalfNumber';
import { getStoredAuthUser } from '../services/authClient';
import { getFarmSettings } from '../services/settingsApi';
import { withEtHeatBasedSchedule } from '../utils/breeding';
import { getCattlePlanSnapshot } from '../services/cattlePlanSnapshot';
import { cattlePlanDestination, localCattlePlanToday, planAnimalMatch, type CattlePlanSnapshot } from '../utils/cattleBreedingPlans';
import { isAnimalBreedingInactive, isAnimalDeceased } from '../utils/animalLifecycle';
import { homeTaskStatus, type HomeTaskStatus } from '../utils/homeTaskWindow';
import { treatmentRecoveryReviews } from '../utils/treatmentRecoveryReview';
import {
  FARM_STORY_CATEGORIES,
  farmStoryPreferenceKey,
  readFarmStoryCategories,
  saveFarmStoryCategories,
  type FarmStoryCategoryId,
  type FarmStoryPreferenceScope,
} from '../services/farmStoryDisplaySettings';
import { loadFarmStoryAdditionalRecords } from '../services/farmStoryAdditionalRecords';
import type { FarmStoryItem } from '../utils/farmStoryTypes';
import { findActivityAnimal } from '../utils/activityRecordAnimal';
import { ACTIVITY_RECORD_SYNC_STATUS_EVENT, getActivityRecords } from '../services/activityRecordsApi';

import { homeCattleBreedingPlans, homeBreedingAttentionCount } from '../utils/homeBreedingAttention';

type AnyRow = Record<string, any> & { id: string | number };

type StoryItem = FarmStoryItem;

function currentStoryPreferenceScope(): FarmStoryPreferenceScope {
  const user = getStoredAuthUser();
  return { farmId: String(user?.farmId || ''), userId: String(user?.id || '') };
}

function sameStoryPreferenceScope(a: FarmStoryPreferenceScope, b: FarmStoryPreferenceScope) {
  return a.farmId === b.farmId && a.userId === b.userId;
}

type TodayItem = {
  id: string;
  date: string;
  label: string;
  animalName: string;
  earTag: string;
  status: HomeTaskStatus;
  to: string;
  note?: string;
};

type CurrentMonthBalance = {
  sales: number;
  expenses: number;
  balance: number;
};

function value(v: unknown) {
  if (v === null || v === undefined || v === '') return '-';
  return String(v);
}

function yen(amount: number) {
  return `${Number(amount || 0).toLocaleString('ja-JP')}円`;
}

function formatToday() {
  return new Intl.DateTimeFormat('ja-JP', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'short'
  }).format(new Date());
}

function dateOnly(valueText?: string) {
  return valueText ? String(valueText).slice(0, 10) : '';
}

function todayText() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function resultColor(result?: string) {
  if (result === '自然分娩' || result === '受胎') return 'success';
  if (result === '難産' || result === '再鑑定予定') return 'warning';
  if (result === '死産' || result === '空胎' || result === '流産・胎子喪失') return 'error';
  return 'default';
}

function statusColor(status: TodayItem['status']) {
  if (status === '期限超過') return 'error';
  if (['今日', '継続中', '発情未確認', '確認待ち'].includes(status)) return 'warning';
  return 'info';
}

type FunctionTileProps = {
  label: string;
  icon: React.ReactNode;
  to: string;
  compact?: boolean;
};

const WAGYU_ADULT_ICON = 'data:image/webp;base64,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';
const WAGYU_CALF_ICON = 'data:image/webp;base64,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';

function WagyuIcon({ calf = false }: { calf?: boolean }) {
  return (
    <Box
      component="img"
      src={calf ? WAGYU_CALF_ICON : WAGYU_ADULT_ICON}
      alt=""
      aria-hidden="true"
      sx={{
        width: calf ? 72 : 96,
        height: calf ? 56 : 62,
        objectFit: 'contain',
        display: 'block',
      }}
    />
  );
}

function FunctionTile({ label, icon, to, compact = false }: FunctionTileProps) {
  return (
    <Card variant="outlined" sx={{ height: '100%', borderRadius: 3, borderWidth: 2, boxShadow: '0 2px 8px rgba(0,0,0,0.08)' }}>
      <CardActionArea component={RouterLink} to={to}
        sx={{ height: '100%', minHeight: compact ? 88 : 104, px: compact ? 1 : 1.5, py: 1.25,
          display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <Stack spacing={0.5} alignItems="center" textAlign="center">
          <Box component="span" aria-hidden="true" sx={{ fontSize: compact ? 30 : 36, lineHeight: 1, color: 'grey.900', display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: compact ? 32 : 40 }}>{icon}</Box>
          <Typography fontWeight={900}
            sx={{ fontSize: compact ? { xs: '0.9rem', sm: '1rem' } : { xs: '1rem', sm: '1.08rem' }, lineHeight: 1.2 }}>
            {label}
          </Typography>
        </Stack>
      </CardActionArea>
    </Card>
  );
}

function SummaryCard({ label, valueText, to, ariaLabel }: { label: string; valueText: React.ReactNode; to: string; ariaLabel: string }) {
  return (
    <Card variant="outlined" sx={{ height: '100%' }}>
      <CardActionArea component={RouterLink} to={to} aria-label={ariaLabel} sx={{ height: '100%' }}>
        <CardContent>
          <Typography color="text.secondary">{label}</Typography>
          {valueText}
        </CardContent>
      </CardActionArea>
    </Card>
  );
}

async function loadCattleForHome() {
  try {
    await pullNewerCattleRecordsFromCloud();
  } catch (error) {
    console.warn('ホームの繁殖牛台帳クラウド取得をスキップしました。', error);
  }
  return getCattleList();
}

async function loadCalvingsForHome() {
  try {
    await pullNewerCalvingRecordsFromCloud();
  } catch (error) {
    console.warn('ホームの分娩記録クラウド取得をスキップしました。', error);
  }
  return fetchCalvings();
}

export function Home() {
  const [preferenceScope, setPreferenceScope] = useState(currentStoryPreferenceScope);
  const recheckPreferenceScope = useCallback(() => {
    const next = currentStoryPreferenceScope();
    setPreferenceScope((previous) => sameStoryPreferenceScope(previous, next) ? previous : next);
  }, []);

  useEffect(() => {
    const visible = () => { if (document.visibilityState === 'visible') recheckPreferenceScope(); };
    window.addEventListener('storage', recheckPreferenceScope);
    window.addEventListener('focus', recheckPreferenceScope);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.removeEventListener('storage', recheckPreferenceScope);
      window.removeEventListener('focus', recheckPreferenceScope);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [recheckPreferenceScope]);

  return <HomeContent key={JSON.stringify(preferenceScope)} preferenceScope={preferenceScope} onContextChanged={recheckPreferenceScope} />;
}

function HomeContent({ preferenceScope, onContextChanged }: {
  preferenceScope: FarmStoryPreferenceScope;
  onContextChanged: () => void;
}) {
  const navigate = useNavigate();
  const authUser = getStoredAuthUser();
  const isFreePlan = authUser?.plan !== 'standard' && authUser?.plan !== 'pro';
  const [cattle, setCattle] = useState<AnyRow[]>([]);
  const [calves, setCalves] = useState<AnyRow[]>([]);
  const [breedings, setBreedings] = useState<AnyRow[]>([]);
  const [summaryCalves, setSummaryCalves] = useState<AnyRow[]>([]);
  const [summaryBreedings, setSummaryBreedings] = useState<AnyRow[]>([]);
  const [calvings, setCalvings] = useState<AnyRow[]>([]);
  const [treatments, setTreatments] = useState<AnyRow[]>([]);
  const [vaccines, setVaccines] = useState<AnyRow[]>([]);
  const [sales, setSales] = useState<AnyRow[]>([]);
  const [cattlePlanSnapshot, setCattlePlanSnapshot] = useState<CattlePlanSnapshot | null>(null);
  const [currentMonthBalance, setCurrentMonthBalance] = useState<CurrentMonthBalance>({ sales: 0, expenses: 0, balance: 0 });
  const [loading, setLoading] = useState(true);
  const [selectedStory, setSelectedStory] = useState<StoryItem | null>(null);
  const [visibleStoryCount, setVisibleStoryCount] = useState(40);
  const [storyCategories, setStoryCategories] = useState(() => readFarmStoryCategories(preferenceScope));
  const [storySettingsOpen, setStorySettingsOpen] = useState(false);
  const [additionalStoryItems, setAdditionalStoryItems] = useState<StoryItem[]>([]);
  const [failedStoryCategories, setFailedStoryCategories] = useState<FarmStoryCategoryId[]>([]);
  const [additionalStoryLoading, setAdditionalStoryLoading] = useState(false);
  const [additionalStoryError, setAdditionalStoryError] = useState('');
  const [storyRefresh, setStoryRefresh] = useState(0);

  const saveStoryCategories = (categories: FarmStoryCategoryId[]) => {
    if (!sameStoryPreferenceScope(preferenceScope, currentStoryPreferenceScope())) {
      onContextChanged();
      throw new Error('ログイン情報が変わりました。ホームを開き直して表示項目を選んでください。');
    }
    saveFarmStoryCategories(preferenceScope, categories);
    setStoryCategories(categories);
    setVisibleStoryCount(40);
    setSelectedStory(null);
    setStorySettingsOpen(false);
  };

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'hidden') return;
      if (!sameStoryPreferenceScope(preferenceScope, currentStoryPreferenceScope())) {
        onContextChanged();
        return;
      }
      setStoryRefresh((count) => count + 1);
    };
    const storage = (event: StorageEvent) => {
      if (!sameStoryPreferenceScope(preferenceScope, currentStoryPreferenceScope())) {
        onContextChanged();
        return;
      }
      if (event.key === null || event.key === farmStoryPreferenceKey(preferenceScope)) {
        setStoryCategories(readFarmStoryCategories(preferenceScope));
        setVisibleStoryCount(40);
        setSelectedStory(null);
        setStorySettingsOpen(false);
      }
    };
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    window.addEventListener('storage', storage);
    window.addEventListener(ACTIVITY_RECORD_SYNC_STATUS_EVENT, refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      window.removeEventListener('storage', storage);
      window.removeEventListener(ACTIVITY_RECORD_SYNC_STATUS_EVENT, refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [preferenceScope, onContextChanged]);

  useEffect(() => {
    let active = true;
    setAdditionalStoryLoading(true);
    setAdditionalStoryError('');
    setFailedStoryCategories([]);
    setAdditionalStoryItems([]);
    const load = async () => {
      if (storyCategories.includes('farmWork') || storyCategories.includes('animalRecord')) {
        await getActivityRecords();
        if (!active) return null;
        if (!sameStoryPreferenceScope(preferenceScope, currentStoryPreferenceScope())) {
          onContextChanged();
          return null;
        }
      }
      return loadFarmStoryAdditionalRecords(storyCategories);
    };
    void load().then((result) => {
      if (!active) return;
      if (!result) return;
      if (!sameStoryPreferenceScope(preferenceScope, currentStoryPreferenceScope())) {
        onContextChanged();
        return;
      }
      setAdditionalStoryItems(result.items);
      setFailedStoryCategories(result.failedCategories);
    }).catch(() => {
      if (!active) return;
      if (!sameStoryPreferenceScope(preferenceScope, currentStoryPreferenceScope())) {
        onContextChanged();
        return;
      }
      setAdditionalStoryError('追加項目の記録を読み込めませんでした。');
    }).finally(() => {
      if (active) setAdditionalStoryLoading(false);
    });
    return () => { active = false; };
  }, [storyCategories, storyRefresh, preferenceScope, onContextChanged]);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      const calvingDataPromise = loadCalvingsForHome();
      const cattlePlanDataPromise = calvingDataPromise.then(() => getCattlePlanSnapshot());
      const [
        cattleData,
        calfData,
        breedingData,
        summaryCalfData,
        summaryBreedingData,
        calvingData,
        balanceData,
        settingsData,
        cattlePlanData,
        treatmentData,
        vaccineData,
        salesData
      ] = await Promise.all([
        loadCattleForHome(),
        getCalfList(),
        getBreedingList(),
        getCalfListForHomeSummary(),
        getBreedingListForHomeSummary(),
        calvingDataPromise,
        getMonthlyBalance().catch(() => ({ rows: [], totals: null })),
        getFarmSettings().catch(() => null),
        cattlePlanDataPromise,
        getTreatmentList().catch(() => []),
        getVaccineList().catch(() => []),
        getSalesList().catch(() => [])
      ]);
      if (!active) return;
      if (!sameStoryPreferenceScope(preferenceScope, currentStoryPreferenceScope())) {
        onContextChanged();
        return;
      }
      setCattle(Array.isArray(cattleData) ? cattleData as AnyRow[] : []);
      setCalves(Array.isArray(calfData) ? calfData as AnyRow[] : []);
      const cycleDays = settingsData?.estrousCycleDays || 21;
      setBreedings(Array.isArray(breedingData) ? (breedingData as AnyRow[]).map((row) => withEtHeatBasedSchedule(row, cycleDays)) : []);
      setSummaryCalves(Array.isArray(summaryCalfData) ? summaryCalfData as AnyRow[] : []);
      setSummaryBreedings(Array.isArray(summaryBreedingData) ? (summaryBreedingData as AnyRow[]).map((row) => withEtHeatBasedSchedule(row, cycleDays)) : []);
      setCalvings(Array.isArray(calvingData) ? calvingData as AnyRow[] : []);
      setTreatments(Array.isArray(treatmentData) ? treatmentData as AnyRow[] : []);
      setVaccines(Array.isArray(vaccineData) ? vaccineData as AnyRow[] : []);
      setSales(Array.isArray(salesData) ? salesData as AnyRow[] : []);
      setCattlePlanSnapshot(cattlePlanData);
      const currentYearMonth = todayText().slice(0, 7);
      const currentRow = balanceData.rows.find((row) => row.yearMonth === currentYearMonth);
      setCurrentMonthBalance({
        sales: currentRow?.salesTotalAmount || 0,
        expenses: currentRow?.expenseTotalAmount || 0,
        balance: currentRow?.balanceAmount || 0,
      });
      setLoading(false);
    }
    load();
    return () => { active = false; };
  }, [preferenceScope, onContextChanged]);

  const story = useMemo(() => {
    const items: StoryItem[] = [];

    cattle.forEach((row) => {
      items.push({
        id: `cattle-${row.id}`,
        date: dateOnly(row.createdAt || row.updatedAt || row.birthday),
        categoryId: 'cattle',
        category: '繁殖牛台帳',
        title: `${value(row.earTag)} ${value(row.name)}を登録`,
        detail: row.note ? `メモ：${row.note}` : '母牛・育成牛の個体情報',
        animalKind: 'cattle',
        animalId: row.id,
        animalName: row.name,
        earTag: row.earTag
      });
    });

    const localCalfForSummary = (row: AnyRow) => {
      const unique = (matches: AnyRow[]) => matches.length === 1 ? matches[0] : undefined;
      const syncRecordId = String(row.syncRecordId || '').trim();
      if (syncRecordId) {
        const matched = unique(calves.filter((calf) => String(calf.syncRecordId || '').trim() === syncRecordId));
        if (matched) return matched;
      }

      const identificationNumber = String(row.identificationNumber || '').trim();
      if (identificationNumber) {
        const matched = unique(calves.filter((calf) =>
          String(calf.identificationNumber || '').trim() === identificationNumber
        ));
        if (matched) return matched;
      }

      const calvingId = String(row.calvingId || '').trim();
      if (calvingId) {
        const matched = unique(calves.filter((calf) => String(calf.calvingId || '').trim() === calvingId));
        if (matched) return matched;
      }

      const number = String(row.calfNumber || row.earTag || '').trim();
      if (number) {
        const birthday = dateOnly(row.birthday || row.birthDate);
        const matched = unique(calves.filter((calf) => {
          const sameNumber = String(calf.calfNumber || calf.earTag || '').trim() === number;
          if (!sameNumber) return false;
          if (!number.startsWith('TEMP-')) return true;
          return !birthday || dateOnly(calf.birthday || calf.birthDate) === birthday;
        }));
        if (matched) return matched;
      }

      return undefined;
    };

    summaryCalves.forEach((row) => {
      const localCalf = localCalfForSummary(row);
      const birthday = dateOnly(row.birthday || row.birthDate);
      const calfLabel = `${formatTemporaryCalfNumber(row.calfNumber, row.birthday)} ${value(row.name)}`;
      const animal = {
        categoryId: 'calf' as const,
        category: '子牛',
        animalKind: 'calf' as const,
        animalId: localCalf?.id,
        animalName: row.name,
        earTag: row.calfNumber,
        birthday: row.birthday,
      };
      // Story entries represent the day of an animal event, not an import/sync
      // timestamp. In particular updatedAt must not masquerade as registration.
      if (birthday && birthday <= todayText()) {
        items.push({
          ...animal,
          id: `calf-birth-${row.id}`,
          date: birthday,
          title: `${calfLabel}：誕生`,
          detail: `母牛：${value(row.motherName)}　生年月日：${birthday}`,
        });
      }
      const separationDate = dateOnly(row.motherSeparationDate);
      if (separationDate && separationDate <= todayText() && (!birthday || separationDate >= birthday)) {
        items.push({
          ...animal,
          id: `calf-mother-separation-${row.id}`,
          date: separationDate,
          title: `${calfLabel}：母牛から分離`,
          detail: '母牛から離した日',
        });
      }
      const milkEndDate = dateOnly(row.milkEndDate);
      const weaningDate = dateOnly(row.weaningDate);
      const storyDate = weaningDate || milkEndDate;
      if (storyDate && storyDate <= todayText() && (!birthday || storyDate >= birthday)) {
        items.push({
          ...animal,
          id: `calf-weaning-${row.id}`,
          date: storyDate,
          title: `${calfLabel}：${weaningDate ? '離乳' : 'ミルク終了'}`,
          detail: weaningDate
            ? (milkEndDate && milkEndDate !== weaningDate ? `ミルク終了日：${milkEndDate}` : '離乳日')
            : '離乳日は未登録',
        });
      }
    });

    summaryBreedings.forEach((row) => {
      const method = row.breedingMethod && row.breedingMethod !== '未選択' ? row.breedingMethod : '繁殖管理';
      // 農場ストーリーは予定・更新日時ではなく、実際に行った作業の日付で並べる。
      const performedDate = method === '受精卵移植'
        ? dateOnly(row.transferDate || row.actualTransferDate)
        : dateOnly(row.inseminationDate);
      const confirmedHeatDate = row.breedingStatus === '発情確認' ? dateOnly(row.heatDate) : '';
      const eventDate = performedDate || confirmedHeatDate;
      if (!eventDate || eventDate > todayText()) return;
      const detailParts = [row.breedingStatus, row.pregnancyResult !== '未鑑定' ? row.pregnancyResult : '', row.transferCancelReason].filter(Boolean);
      const cattleMatch = hasBreedingAnimalLink(row) ? resolveBoundBreedingCow(row,cattle) : cattle.find((animal) => String(animal.earTag) === String(row.cowEarTag));
      items.push({
        id: `breeding-${row.id}`,
        date: eventDate,
        categoryId: 'breeding',
        category: '繁殖',
        title: `${value(row.cowEarTag)} ${value(row.cowName)}：${method}`,
        detail: detailParts.join('・') || '繁殖記録を更新',
        animalKind: 'cattle',
        animalId: cattleMatch?.id,
        animalName: row.cowName,
        earTag: row.cowEarTag,
        sourcePath: `/breedings/${row.id}/edit`
      });
    });

    calvings.forEach((row) => {
      const cattleMatch = hasBreedingAnimalLink(row)?resolveBoundBreedingCow(row,cattle):cattle.find((animal) =>
        (row.cowId || row.cattleId) && String(animal.id) === String(row.cowId || row.cattleId)
      ) || cattle.find((animal) => row.cowEarTag && String(animal.earTag) === String(row.cowEarTag));
      const motherLabel = row.cowEarTag || cattleMatch?.earTag || row.cowName || cattleMatch?.name || '母牛未登録';
      items.push({
        id: `calving-${row.id}`,
        date: dateOnly(row.actualCalvingDate || row.updatedAt || row.createdAt),
        categoryId: 'calving',
        category: '分娩',
        title: `${motherLabel}：分娩記録`,
        detail: `子牛：${value(row.calfName)}　結果：${value(row.calvingResult)}`,
        animalKind: 'cattle',
        animalId: cattleMatch?.id,
        animalName: row.cowName || cattleMatch?.name,
        earTag: row.cowEarTag || cattleMatch?.earTag,
        sourcePath: `/calvings/${row.id}/edit`
      });
    });

    // 農場全体の作業履歴は、実施済みかつ実施日がある記録のみ追加する。
    const animalLink = (number: unknown) => {
      const tag = String(number || '');
      const cow = cattle.find((animal) => tag && String(animal.earTag) === tag);
      if (cow) return { animalKind: 'cattle' as const, animalId: cow.id };
      const calf = calves.find((animal) => tag && String(animal.calfNumber || animal.earTag) === tag);
      if (calf) return { animalKind: 'calf' as const, animalId: calf.id, birthday: calf.birthday };
      return {};
    };

    treatments.forEach((row) => {
      const date = dateOnly(row.treatmentDate);
      if (!date || date > todayText()) return;
      const medication = row.recordType === '投薬';
      const observation = row.recordType === '経過観察';
      if (medication && (row.deletedAt || row.treatmentSyncDeletePending)) return;
      const matched = medication || observation ? resolveTreatmentAnimal(row, { cattle, calves }) : null;
      items.push({
        id: `treatment-${row.id}`,
        date,
        categoryId: 'treatment',
        category: medication ? '投薬' : observation ? '経過観察' : '治療',
        title: `${value(row.targetNumber)} ${value(row.targetName)}：${medication ? '投薬' : observation ? '経過・様子見' : '治療'}`,
        detail: medication ? medicationFarmStoryDetail(row, Boolean(matched)) : observation ? [row.symptom, row.progress, row.note].filter(Boolean).join('・') || '経過を確認' : [row.diagnosis || row.symptom, row.progress].filter(Boolean).join('・') || '治療実施',
        ...(medication || observation
          ? matched ? { animalKind: matched.kind, animalId: matched.animal.id, birthday: matched.animal.birthday } : {}
          : animalLink(row.targetNumber)),
        animalName: row.targetName,
        earTag: matched ? (matched.kind === 'calf' ? matched.animal.calfNumber : matched.animal.earTag) || row.targetNumber : row.targetNumber,
        sourcePath: medication ? treatmentHistoryEditPath(row, '/') : `/treatments/${row.id}/edit`,
      });
    });

    vaccines.forEach((row) => {
      const date = dateOnly(row.vaccinationDate);
      if (row.status !== '接種済み' || !date || date > todayText()) return;
      items.push({
        id: `vaccine-${row.id}`,
        date,
        categoryId: 'vaccine',
        category: '健康',
        title: `${value(row.targetNumber)} ${value(row.targetName)}：ワクチン`,
        detail: `${value(row.vaccineName)} 接種済み`,
        ...animalLink(row.targetNumber),
        animalName: row.targetName,
        earTag: row.targetNumber,
        sourcePath: `/vaccines/${row.id}/edit`
      });
    });

    sales.forEach((row) => {
      if (!['出荷済み', '販売済み'].includes(row.status)) return;
      const date = dateOnly(row.status === '販売済み' ? (row.saleDate || row.shippingDate) : row.shippingDate);
      if (!date || date > todayText()) return;
      items.push({
        id: `sale-${row.id}`,
        date,
        categoryId: 'sale',
        category: '販売',
        title: `${value(row.targetNumber)} ${value(row.targetName)}：${row.status}`,
        detail: row.marketName || row.buyer || '出荷・販売',
        ...animalLink(row.targetNumber),
        animalName: row.targetName,
        earTag: row.targetNumber,
        sourcePath: `/sales/${row.id}/edit`
      });
    });

    // Home summaries may use presentation-only IDs; animal routes require the local ledger IDs.
    const knownCalves = calves;
    const linkedAdditionalItems = additionalStoryItems.map<StoryItem>((item) => {
      if (item.categoryId === 'animalRecord') {
        const matched = findActivityAnimal(item.activityAnimal || {}, cattle, knownCalves);
        if (matched) return { ...item, animalKind: matched.kind, animalId: matched.animal.id };
        // A remote numeric ID or reused ear tag is never enough for a chart link.
        const { animalId: _id, ...unresolved } = item;
        return unresolved;
      }
      const tag = String(item.earTag || '').trim();
      const id = item.animalId === undefined ? '' : String(item.animalId);
      // A number identifies the animal across ledgers; never turn a calf's name into a number.
      const cow = item.animalKind !== 'calf' ? cattle.find((row) => tag
        ? String(row.earTag || '').trim() === tag : item.animalKind === 'cattle' && id && String(row.id) === id) : undefined;
      const calf = item.animalKind !== 'cattle' ? knownCalves.find((row) => tag
        ? String(row.calfNumber || row.earTag || '').trim() === tag : item.animalKind === 'calf' && id && String(row.id) === id) : undefined;
      if (cow) return { ...item, animalKind: 'cattle' as const, animalId: cow.id,
        animalName: item.animalName || cow.name, earTag: tag || cow.earTag };
      if (calf) return { ...item, animalKind: 'calf' as const, animalId: calf.id,
        animalName: item.animalName || calf.name, earTag: tag || calf.calfNumber || calf.earTag,
        birthday: item.birthday || calf.birthday };
      // Unresolved business references still open their source record, never a guessed animal.
      const { animalId: _animalId, animalKind: _animalKind, ...unresolved } = item;
      return unresolved;
    });
    const selected = new Set(storyCategories);
    return [...items, ...linkedAdditionalItems]
      .filter((item) => item.date && selected.has(item.categoryId))
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [cattle, calves, summaryCalves, summaryBreedings, calvings, treatments, vaccines, sales, additionalStoryItems, storyCategories]);

  const homeBreedingPlans = useMemo(() => {
    const plans: TodayItem[] = [];
    const issues: string[] = [];
    if (!cattlePlanSnapshot) return { plans, issues, attention: 0 };

    const today = localCattlePlanToday();
    const groups = homeCattleBreedingPlans(cattle, cattlePlanSnapshot, today);
    groups.forEach(({ animal, plans: animalPlans, issues: animalIssues }) => {
      animalIssues.forEach((message) => {
        const prefix = `耳標 ${value(animal.earTag)}　${value(animal.name)}：`;
        const text = `${prefix}${message}`;
        if (!issues.includes(text)) issues.push(text);
      });

      animalPlans.forEach((item) => {
        const status: TodayItem['status'] = item.date === null
          ? '継続中' : homeTaskStatus(item.date, today, item.title)!;
        const destination = cattlePlanDestination(item, animal, '/');
        plans.push({
          id: `${animal.id}-${item.sourceRecordId || 'post-calving'}-${item.kind}-${item.date || item.relatedDate || ''}`,
          date: item.date || '',
          label: item.title,
          animalName: value(animal.name),
          earTag: value(animal.earTag),
          status,
          to: destination.to,
          note: [item.note, item.date && item.dateSource === 'calculated' ? '計算予定日（保存値は変更しません）' : item.date && item.dateSource === 'stored' ? '保存済み予定日' : '', item.kind === 'feed-review' && item.relatedDate ? `分娩予定日：${item.relatedDate}` : ''].filter(Boolean).join(' ')
        });
      });
    });

    plans.sort((a, b) => {
      if (!a.date && b.date) return 1;
      if (a.date && !b.date) return -1;
      return a.date.localeCompare(b.date);
    });
    return { plans, issues, attention: homeBreedingAttentionCount(groups) };
  }, [cattle, cattlePlanSnapshot]);

  const todayPlans = homeBreedingPlans.plans;
  // A contradictory pregnancy/calving history is reviewable in the breeding
  // alerts; keep it off the everyday home task dashboard. Do not suppress
  // failed reads or other safety-critical issues here.
  const todayPlanIssues = homeBreedingPlans.issues.filter(issue =>
    !issue.includes('受胎中の分娩予定日より前に実分娩記録があります。')
  );

  const suppressedTodayScheduleKeys = useMemo(() => {
    const keys = new Set<string>();
    const aliasesByLabel: Record<string, string[]> = {
      '発情予定日': ['発情確認', '次回発情確認', '分娩後の発情確認', '発情予定日'],
      '分娩後の発情確認': ['発情確認', '次回発情確認', '分娩後の発情確認'],
      '次回発情確認': ['発情確認', '次回発情確認'],
      '受精卵移植（ET）': ['受精卵移植（ET）', '受精卵移植', 'ET予定'],
      '妊娠鑑定': ['妊娠鑑定'],
      '再鑑定': ['再鑑定', '妊娠再鑑定'],
      '分娩予定': ['分娩予定'],
    };

    todayPlans.forEach((item) => {
      if (!item.earTag || item.earTag === '-') return;
      const aliases = aliasesByLabel[item.label] || [];
      aliases.forEach((title) => keys.add(`${item.earTag}::${title}`));
    });
    return Array.from(keys);
  }, [todayPlans]);

  const farmSummary = useMemo(() => {
    const pregnantCows = new Set<string>();
    const sold = (animal: AnyRow) => sales.some(sale => sale.status === '販売済み' && sale.targetType === '成牛' &&
      !sale.deletedAt && planAnimalMatch(sale, animal) === 'match');
    const residentCattle = cattle.filter(animal => !isAnimalDeceased(animal) && !sold(animal));
    const breedingEligible = residentCattle.filter(animal => !isAnimalBreedingInactive(animal));
    const breedingInactive = cattle.filter(animal => isAnimalBreedingInactive(animal) || sold(animal));

    summaryBreedings.forEach((row) => {
      if (breedingInactive.some(animal => planAnimalMatch(row, animal) === 'match')) return;
      const pregnancyResult = String(row.pregnancyResult || '未鑑定');
      const breedingStatus = String(row.breedingStatus || '');
      const isCalved = breedingStatus === '分娩済み';
      const isPregnant = ['受胎', '妊娠'].includes(pregnancyResult);
      if (hasBreedingAnimalLink(row) && !resolveBoundBreedingCow(row,cattle)) return;
      const cowKey = String(row.targetAnimalUid || row.cowEarTag || row.cowName || row.id);

      if (!isCalved && isPregnant) pregnantCows.add(cowKey);
      if (isCalved) return;

    });

    return {
      breedingCattle: breedingEligible.filter((row) => row.stage !== '育成牛').length,
      growingCattle: breedingEligible.filter((row) => row.stage === '育成牛').length,
      culledCattle: residentCattle.filter(animal => isAnimalBreedingInactive(animal)).length,
      calves: summaryCalves.filter((row) =>
        !isAnimalDeceased(row) && !['牛台帳へ移行済み', '販売済み'].includes(displayedCalfStatus(row as Parameters<typeof displayedCalfStatus>[0], cattle as Parameters<typeof displayedCalfStatus>[1]))
      ).length,
      pregnant: pregnantCows.size,
      attention: homeBreedingPlans.attention,
    };
  }, [cattle, summaryCalves, summaryBreedings, homeBreedingPlans.attention, sales]);

  const openStoryItem = useCallback((item: StoryItem) => {
    const hasAnimalId = item.animalId !== undefined && item.animalId !== null && String(item.animalId) !== '';
    if (item.animalKind && hasAnimalId) {
      navigate(item.animalKind === 'calf' ? `/calves/${item.animalId}` : `/cattle/${item.animalId}`);
      return;
    }
    setSelectedStory(item);
  }, [navigate]);

  const selectedAnimalStory = useMemo(() => {
    if (!selectedStory?.earTag) return [];
    return story.filter((item) => {
      if (item.id === selectedStory.id) return true;
      if (item.categoryId === 'animalRecord' || selectedStory.categoryId === 'animalRecord' ||
          item.category === '投薬' || selectedStory.category === '投薬') {
        return item.animalId !== undefined && selectedStory.animalId !== undefined &&
          item.animalKind === selectedStory.animalKind && String(item.animalId) === String(selectedStory.animalId);
      }
      return item.earTag === selectedStory.earTag;
    });
  }, [selectedStory, story]);
  const selectedStoryItems = selectedStory?.earTag
    ? selectedAnimalStory : selectedStory ? [selectedStory] : [];

  const hasSelectedAnimalId = selectedStory?.animalId !== undefined && selectedStory?.animalId !== null && String(selectedStory.animalId) !== '';
  const canOpenAnimal = selectedStory?.sourcePath ? Boolean(selectedStory.animalKind && hasSelectedAnimalId) : Boolean(selectedStory?.earTag);
  const detailLink = hasSelectedAnimalId
    ? selectedStory.animalKind === 'calf'
      ? `/calves/${selectedStory.animalId}`
      : `/cattle/${selectedStory.animalId}`
    : selectedStory?.animalKind === 'calf' ? '/calves' : '/cattle';

  const selectedStoryNumberLabel =
    selectedStory?.animalKind === 'calf' && isTemporaryCalfNumber(selectedStory.earTag)
      ? '仮管理番号'
      : '耳標';
  const selectedStoryNumber =
    selectedStory?.animalKind === 'calf'
      ? formatTemporaryCalfNumber(selectedStory.earTag, selectedStory.birthday)
      : value(selectedStory?.earTag);

  const recoveryTaskItems: HomeTaskItem[] = treatmentRecoveryReviews(treatments, todayText()).map(item => ({
    id: `recovery-review-${item.source.id}`,
    status: item.state === '確認待ち' ? '要対応' : '継続中',
    plannedDate: item.state === '確認待ち' ? item.reviewDate : undefined,
    content: (
      <HomeTaskCard
        to={`/treatments/${encodeURIComponent(String(item.source.id))}/edit`}
        status={item.state}
        statusColor={item.state === '確認待ち' ? 'warning' : 'default'}
        category="治療の回復確認"
        date={item.latestDate}
        dateLabel="最終記録"
        title={`耳標 ${item.source.targetNumber}　${item.source.targetName}`}
        detail={item.state === '確認待ち'
          ? '治療・投薬の追加記録がありません。回復したか確認してください。'
          : '一定期間記録がないため自動回復扱い（未確認）です。実際の状態を確認してください。'}
        note="確認すると治療記録を開きます。過去の投薬・休薬情報は変更されません。"
      />
    ),
  }));

  const breedingTaskItems: HomeTaskItem[] = todayPlans.map((item) => ({
    id: `breeding-${item.id}`,
    status: item.status,
    plannedDate: item.date,
    content: (
      <HomeTaskCard
        key={item.id}
        to={item.to}
        status={item.status}
        statusColor={statusColor(item.status)}
        category="繁殖"
        date={item.date}
        title={item.label}
        detail={`耳標 ${item.earTag}　${item.animalName}`}
        note={item.note}
      />
    ),
  }));

  return (
    <Stack spacing={2}>
      <Card sx={{ overflow: 'hidden' }}>
        <CardContent sx={{ p: { xs: 2, md: 2 }, '&:last-child': { pb: { xs: 2, md: 2 } } }}>
          <Stack direction={{ xs: 'column', md: 'row' }} spacing={{ xs: 0.25, md: 2 }} alignItems={{ md: 'center' }}>
            <Typography component="h1" variant="h5" fontWeight={900}>ホーム</Typography>
            <Typography color="text.secondary" fontWeight={700}>{formatToday()}</Typography>
            <Typography color="text.secondary" sx={{ ml: { md: 'auto !important' } }}>予定と農場の状況を確認できます。</Typography>
          </Stack>
        </CardContent>
      </Card>

      <Card component="section" aria-label="利用者サポート" variant="outlined" sx={{ borderRadius: 3 }}>
        <CardContent sx={{ p: { xs: 2, sm: 2.5 }, '&:last-child': { pb: { xs: 2, sm: 2.5 } } }}>
          <Stack spacing={1.25}>
            <Typography variant="h6" fontWeight={900}>お困りのことはありませんか？</Typography>
            <Typography color="text.secondary">
              使い方の質問、不具合の報告、ご意見・ご要望をお聞かせください。
            </Typography>
            <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5} alignItems={{ xs: 'stretch', md: 'center' }}>
              <Button
                component="a"
                href="https://docs.google.com/forms/d/e/1FAIpQLSfnVbG6EPMSQDvdKe7K1wac4K_58nOxm9KlvoAIsaj_jm-HEA/viewform?usp=header"
                target="_blank"
                rel="noopener noreferrer"
                variant="contained"
                size="large"
                sx={{ minHeight: 52, fontWeight: 800 }}
              >
                お問い合わせ・不具合を報告
              </Button>
              <Button
                component="a"
                href="https://farmpro-app.jp/updates.html"
                target="_blank"
                rel="noopener noreferrer"
                variant="outlined"
                size="large"
                sx={{ minHeight: 52, fontWeight: 800, display: { xs: 'none', md: 'inline-flex' } }}
              >
                新機能・改善のお知らせ
              </Button>
            </Stack>
            <Typography variant="caption" color="text.secondary">
              Googleフォームが開きます。FarmProの農場データが自動送信されることはありません。
              個人情報やパスワードは送らないでください。
            </Typography>
            <Button
              component="a"
              href="https://farmpro-app.jp/updates.html"
              target="_blank"
              rel="noopener noreferrer"
              variant="outlined"
              size="large"
              sx={{ minHeight: 52, fontWeight: 800, display: { xs: 'inline-flex', md: 'none' } }}
            >
              新機能・改善のお知らせ
            </Button>
          </Stack>
        </CardContent>
      </Card>

      <Card component="section" aria-label="機能メニュー" sx={{ borderRadius: 3 }}>
        <CardContent sx={{ p: { xs: 1.5, sm: 2 }, '&:last-child': { pb: { xs: 1.5, sm: 2 } } }}>
          <Stack spacing={1.5}>
            <Typography variant="h5" fontWeight={900}>メニュー</Typography>

            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1.25, width: '100%', mx: 'auto' }}>
              <FunctionTile label="牛台帳" icon={<WagyuIcon />} to="/cattle" />
              <FunctionTile label="子牛台帳" icon={<WagyuIcon calf />} to="/calves" />
              <FunctionTile label="繁殖管理" icon="♻️" to="/breedings" />
              <FunctionTile label="アラート" icon="🔔" to="/alerts" />
              <FunctionTile label="出荷・販売" icon="🚚" to="/sales" />
              <FunctionTile label="経費" icon="💰" to="/expenses" />
            </Box>

            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 1.25, width: '100%', mx: 'auto' }}>
              <FunctionTile label="飼料在庫" icon="🌾" to="/feed-inventory" compact />
              <FunctionTile label="医薬品在庫" icon="💊" to="/supply-inventory?kind=%E5%8C%BB%E8%96%AC%E5%93%81" compact />
              <FunctionTile label="受精卵在庫" icon="🧪" to="/supply-inventory?kind=%E5%8F%97%E7%B2%BE%E5%8D%B5" compact />
            </Box>

            <Card variant="outlined" sx={{ borderRadius: 3, borderWidth: 2, borderColor: 'primary.main', bgcolor: 'primary.50' }}>
              <CardActionArea component={RouterLink} to="/monthly-balance" sx={{ minHeight: 86, px: 2, py: 1.5 }}>
                <Stack direction="row" spacing={1.5} alignItems="center" justifyContent="center">
                  <Typography component="span" aria-hidden="true" sx={{ fontSize: 38, lineHeight: 1 }}>📊</Typography>
                  <Box>
                    <Typography variant="h5" fontWeight={900}>経営管理</Typography>
                    <Typography variant="body2" color="text.secondary">売上・経費・収支を確認</Typography>
                  </Box>
                </Stack>
              </CardActionArea>
            </Card>
          </Stack>
        </CardContent>
      </Card>

      {loading && <Alert severity="info">ホームを読み込み中です...</Alert>}

      {!loading && cattle.length === 0 && summaryCalves.length === 0 && (
        <Card component="section" aria-label="牛の登録" variant="outlined">
          <CardContent sx={{ p: { xs: 1.5, sm: 2 }, '&:last-child': { pb: { xs: 1.5, sm: 2 } } }}>
            <Stack spacing={1}>
              <Typography variant="h6" fontWeight={800}>牛を登録する</Typography>
              <Typography color="text.secondary">初めて使う方は、牛1頭の登録から始められます。</Typography>
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                <Button component={RouterLink} to="/cattle/new" variant="contained" size="large" sx={{ minHeight: 48, fontWeight: 800 }}>
                  繁殖牛・育成牛を登録
                </Button>
                <Button component={RouterLink} to="/calves/new" variant="outlined" size="large" sx={{ minHeight: 48, fontWeight: 800 }}>
                  子牛を登録
                </Button>
              </Stack>
              <Button component={RouterLink} to="/help" sx={{ alignSelf: 'flex-start', minHeight: 44 }}>
                使い方を見る
              </Button>
            </Stack>
          </CardContent>
        </Card>
      )}

      <Grid container columnSpacing={{ xs: 0, lg: 2 }} rowSpacing={2} alignItems="flex-start">
        <Grid item xs={12} lg={7}>
          <Card sx={{ border: 2, borderColor: 'primary.main', height: '100%' }}>
            <CardContent>
              <Stack spacing={2}>
                <Box>
                  <Typography variant="h5" fontWeight={900}>今日と近日の対応</Typography>
                  <Typography color="text.secondary">時期ごとに表示します。ETの予定は発情日が基準です。</Typography>
                </Box>
                <Divider />
                <TodayTasks
                  suppressedScheduleKeys={suppressedTodayScheduleKeys}
                  renderItems={(items, taskLoading, taskIssues) => (
                    <HomeTaskSections
                      items={[...recoveryTaskItems, ...breedingTaskItems, ...items]}
                      today={todayText()}
                      loading={loading || taskLoading}
                      issues={[...todayPlanIssues, ...taskIssues]}
                    />
                  )}
                />
              </Stack>
            </CardContent>
          </Card>
        </Grid>

        <Grid item xs={12} lg={5}>
          <Card>
            <CardContent>
              <Stack spacing={1.5}>
                <Box>
                  <Typography variant="h5" fontWeight={900}>農場の現在状況</Typography>
                  <Typography color="text.secondary">頭数・繁殖状況・今月の収支を確認できます。</Typography>
                </Box>
                <Grid container spacing={1.5}>
                  <Grid item xs={6}>
                    <SummaryCard
                      label="繁殖牛"
                      to="/cattle"
                      ariaLabel="繁殖牛一覧を開く"
                      valueText={<Typography variant="h4" fontWeight={900}>{farmSummary.breedingCattle}<Typography component="span" variant="body1"> 頭</Typography></Typography>}
                    />
                  </Grid>
                  <Grid item xs={6}>
                    <SummaryCard
                      label="育成牛"
                      to="/cattle/growing"
                      ariaLabel="育成牛一覧を開く"
                      valueText={<Typography variant="h4" fontWeight={900}>{farmSummary.growingCattle}<Typography component="span" variant="body1"> 頭</Typography></Typography>}
                    />
                  </Grid>
                  <Grid item xs={6}>
                    <SummaryCard
                      label="子牛"
                      to="/calves"
                      ariaLabel="子牛台帳を開く"
                      valueText={<Typography variant="h4" fontWeight={900}>{farmSummary.calves}<Typography component="span" variant="body1"> 頭</Typography></Typography>}
                    />
                  </Grid>
                  {farmSummary.culledCattle > 0 && <Grid item xs={6}>
                    <SummaryCard label="廃用・在籍" to="/cattle?state=culled" ariaLabel="廃用の在籍牛を開く"
                      valueText={<Typography variant="h4" fontWeight={900}>{farmSummary.culledCattle}<Typography component="span" variant="body1"> 頭</Typography></Typography>} />
                  </Grid>}
                  <Grid item xs={6}>
                    <SummaryCard
                      label="受胎中"
                      to="/breedings"
                      ariaLabel="繁殖管理を開く"
                      valueText={<Typography variant="h4" fontWeight={900}>{farmSummary.pregnant}<Typography component="span" variant="body1"> 頭</Typography></Typography>}
                    />
                  </Grid>
                  <Grid item xs={6}>
                    <SummaryCard
                      label="繁殖要対応牛"
                      to="/alerts?scope=breeding"
                      ariaLabel="繁殖要対応牛を確認する"
                      valueText={<Typography variant="h4" fontWeight={900}>{farmSummary.attention}<Typography component="span" variant="body1"> 頭</Typography></Typography>}
                    />
                  </Grid>
                  <Grid item xs={12} sm={4}>
                    <SummaryCard
                      label="今月の売上"
                      to="/sales"
                      ariaLabel="売上一覧を開く"
                      valueText={<Typography variant="h5" fontWeight={900}>{yen(currentMonthBalance.sales)}</Typography>}
                    />
                  </Grid>
                  <Grid item xs={12} sm={4}>
                    <SummaryCard
                      label="今月の経費"
                      to="/expenses"
                      ariaLabel="経費一覧を開く"
                      valueText={<Typography variant="h5" fontWeight={900}>{yen(currentMonthBalance.expenses)}</Typography>}
                    />
                  </Grid>
                  <Grid item xs={12} sm={4}>
                    <SummaryCard
                      label="今月の差引収支"
                      to="/monthly-balance"
                      ariaLabel="月別収支を開く"
                      valueText={<Typography variant="h5" fontWeight={900}>{yen(currentMonthBalance.balance)}</Typography>}
                    />
                  </Grid>
                </Grid>
                <Button component={RouterLink} to="/monthly-balance" variant="outlined">月別収支を確認</Button>
              </Stack>
            </CardContent>
          </Card>
        </Grid>

        <Grid item xs={12} lg={7}>
          <Card component="section" aria-label="農場ストーリー">
            <CardContent sx={{ p: { xs: 1.5, sm: 2 }, '&:last-child': { pb: { xs: 1.5, sm: 2 } } }}>
              <Stack spacing={1}>
                <Stack direction="row" spacing={1} alignItems="center" justifyContent="space-between">
                  <Typography variant="h6" fontWeight={900}>農場ストーリー</Typography>
                  <Button size="small" variant="outlined" sx={{ minHeight: 44, flexShrink: 0 }} onClick={() => setStorySettingsOpen(true)}>
                    表示設定
                  </Button>
                </Stack>
                {(failedStoryCategories.length > 0 || additionalStoryError) && (
                  <Alert severity="warning">
                    <Stack spacing={1} alignItems="flex-start">
                      <Typography variant="body2">
                        {additionalStoryError || `${failedStoryCategories.map((id) => FARM_STORY_CATEGORIES.find((item) => item.id === id)?.label || id).join('・')}の記録を読み込めませんでした。`}
                      </Typography>
                      <Button size="small" disabled={additionalStoryLoading} onClick={() => setStoryRefresh((count) => count + 1)}>再読み込み</Button>
                    </Stack>
                  </Alert>
                )}
                {additionalStoryLoading && storyCategories.some((id) => !FARM_STORY_CATEGORIES.find((item) => item.id === id)?.defaultEnabled) && (
                  <Typography variant="body2" color="text.secondary">選択した項目を読み込み中です...</Typography>
                )}
                {storyCategories.length === 0 ? (
                  <Typography variant="body2" color="text.secondary">表示する項目を選んでください。</Typography>
                ) : story.length === 0 ? (
                  loading || additionalStoryLoading
                    ? <Typography variant="body2" color="text.secondary">記録を読み込み中です...</Typography>
                    : failedStoryCategories.length > 0 || additionalStoryError ? null
                      : <Typography variant="body2" color="text.secondary">選択した項目に表示できる記録はまだありません。</Typography>
                ) : (
                  <Stack divider={<Divider flexItem />}>
                    {story.slice(0, visibleStoryCount).map((item) => (
                      <CardActionArea key={item.id} onClick={() => openStoryItem(item)} sx={{ borderRadius: 1 }}>
                        <Stack
                          direction={{ xs: 'column', sm: 'row' }}
                          spacing={{ xs: 0.25, sm: 1 }}
                          alignItems={{ sm: 'center' }}
                          sx={{ px: 1, py: 1 }}
                        >
                          <Typography variant="body2" fontWeight={800} color="text.secondary" sx={{ minWidth: 88 }}>
                            {item.date}
                          </Typography>
                          <Chip size="small" label={item.category} />
                          <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                            <Typography fontWeight={800} noWrap>{item.title}</Typography>
                            <Typography variant="body2" color="text.secondary" noWrap>{item.detail}</Typography>
                          </Box>
                          <Typography variant="body2" color="primary" fontWeight={800}>
                            {item.animalKind && item.animalId !== undefined && item.animalId !== null && String(item.animalId) !== ''
                              ? '個体カルテを開く →'
                              : '開く →'}
                          </Typography>
                        </Stack>
                      </CardActionArea>
                    ))}
                    {visibleStoryCount < story.length && (
                      <Button size="small" onClick={() => setVisibleStoryCount((count) => Math.min(count + 40, story.length))}>
                        続きを表示（{Math.min(visibleStoryCount, story.length)} / {story.length}件）
                      </Button>
                    )}
                  </Stack>
                )}
              </Stack>
            </CardContent>
          </Card>
        </Grid>
      </Grid>

      <FarmStoryDisplaySettings
        open={storySettingsOpen}
        selected={storyCategories}
        onClose={() => setStorySettingsOpen(false)}
        onSave={saveStoryCategories}
      />

      {isFreePlan && (
        <Box component="section" aria-label="無料プランの保存について" sx={{ px: 1.5, py: 1, bgcolor: 'action.hover', borderRadius: 1 }}>
          <Typography variant="body2" color="text.secondary">
            無料プランの記録は、この端末・ブラウザーに保存されます。定期的にバックアップを保存してください。
          </Typography>
          <Stack direction="row" spacing={1}>
            <Button component={RouterLink} to="/backups" sx={{ minHeight: 44 }}>バックアップ</Button>
            <Button component={RouterLink} to="/help" sx={{ minHeight: 44 }}>使い方</Button>
          </Stack>
        </Box>
      )}

      <Drawer anchor="right" open={Boolean(selectedStory)} onClose={() => setSelectedStory(null)}>
        <Box sx={{ width: { xs: 320, sm: 460 }, p: 2.5 }}>
          <Stack spacing={2}>
            <Box>
              <Typography variant="h5" fontWeight={900}>{selectedStory?.earTag && !(selectedStory.category === '投薬' && selectedStory.animalId === undefined) ? '個体ストーリー' : '記録の詳細'}</Typography>
              {selectedStory?.earTag && <Typography color="text.secondary">{selectedStoryNumberLabel} {selectedStoryNumber}　{value(selectedStory?.animalName)}</Typography>}
            </Box>
            <Divider />
            {selectedStoryItems.map((item) => (
              <Card key={item.id} variant="outlined">
                <CardContent sx={{ py: 1.25, '&:last-child': { pb: 1.25 } }}>
                  <Typography fontWeight={900}>{item.date}　{item.category}</Typography>
                  <Typography>{item.title}</Typography>
                  <Typography color="text.secondary">{item.detail}</Typography>
                  {item.category === '分娩' && <Chip sx={{ mt: 1 }} size="small" color={resultColor(item.detail.split('結果：')[1]) as any} label="分娩記録" />}
                  {item.sourcePath && <Button component={RouterLink} to={item.sourcePath} variant="outlined" size="small" sx={{ mt: 1 }}>
                    この記録を変更・修正
                  </Button>}
                </CardContent>
              </Card>
            ))}
            {selectedStory?.sourcePath && <Button component={RouterLink} to={selectedStory.sourcePath} variant="contained" size="large">
              元の記録を開く
            </Button>}
            {selectedStory?.category === '投薬' && /^treatment-\d+$/.test(selectedStory.id) && (
              <Button component={RouterLink}
                to={`/treatments?recordId=${encodeURIComponent(selectedStory.id.slice('treatment-'.length))}`}
                color="error" variant="outlined" size="large">
                この投薬記録を削除する（内容を確認）
              </Button>
            )}
            {canOpenAnimal && <Button component={RouterLink} to={detailLink} variant={selectedStory?.sourcePath ? 'outlined' : 'contained'} size="large">
              個体カルテを開く
            </Button>}
            <Button variant="outlined" onClick={() => setSelectedStory(null)}>閉じる</Button>
          </Stack>
        </Box>
      </Drawer>
    </Stack>
  );
}

export default Home;
