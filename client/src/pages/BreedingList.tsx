import { useEffect, useMemo, useRef, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Divider,
  IconButton,
  MenuItem,
  Stack,
  Grid,
  TextField,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import AddIcon from '@mui/icons-material/Add';
import { Breeding } from '../types/breeding';
import { assertBreedingSyncContext, deleteBreeding, getBreedingList, getBreedingSyncContext,
  getBreedingSyncStatus, BREEDING_SYNC_STATUS_EVENT } from '../services/breedingApi';
import { daysUntil } from '../utils/breeding';
import { isConfirmedHeatOnlyRecord, projectBreedingPlans } from '../utils/breedingPlans';
import { localCattlePlanToday } from '../utils/cattleBreedingPlans';
import { getFarmSettingsForPageOpen } from '../services/settingsApi';
import { matchesAnyText, matchesSelect } from '../utils/search';
import { sortChronologically } from '../utils/search';

function resultColor(result: string) {
  if (result === '受胎') return 'success';
  if (result === '空胎' || result === '流産・胎子喪失') return 'error';
  if (result === '再鑑定予定') return 'info';
  return 'warning';
}

function displayDate(value: string) { return value || '未登録'; }
function performedDate(item: Breeding) { return item.breedingMethod === '受精卵移植' ? item.transferDate : item.inseminationDate; }
function parseDate(value: string) {
  if (!value) return null;
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  return date;
}
function dateDiffDays(from: Date, to: Date) {
  const dayMs = 24 * 60 * 60 * 1000;
  const fromDay = new Date(from.getFullYear(), from.getMonth(), from.getDate()).getTime();
  const toDay = new Date(to.getFullYear(), to.getMonth(), to.getDate()).getTime();
  return Math.floor((toDay - fromDay) / dayMs);
}
function breedingActor(item: Breeding) { return item.breedingMethod === '受精卵移植' ? (item.transferTechnician || '未登録') : (item.inseminatorName || '未登録'); }
function breedingSire(item: Breeding) { return item.breedingMethod === '受精卵移植' ? (item.embryoSireName || '未登録') : (item.bullName || '未登録'); }
function breedingPartner(item: Breeding) { if (item.breedingMethod !== '受精卵移植') return '-'; return item.supplierName || '未登録'; }

function currentStage(item: Breeding) {
  if (item.breedingStatus === '分娩済み') return '分娩済み';
  if (item.breedingStatus === '中止') return '経過観察';
  if (item.pregnancyResult === '再鑑定予定') return '経過観察';
  if (item.pregnancyResult === '空胎' || item.pregnancyResult === '流産・胎子喪失') return '経過観察';
  if (item.pregnancyResult === '受胎') return item.expectedCalvingDate ? '分娩待ち' : '受胎確認';
  if (item.breedingStatus === '種付実施' || item.breedingStatus === '移植実施') return '妊娠鑑定待ち';
  if (item.breedingStatus === '発情確認') return performedDate(item) ? '種付実施' : '発情確認';
  if (item.breedingStatus === '完了') return '完了';
  return item.breedingStatus || '発情予定';
}

function heatOnlyDisplay(item: Breeding, cycleDays: number | null) {
  const configuredCycle = cycleDays !== null && Number.isInteger(cycleDays) && cycleDays > 0 ? cycleDays : undefined;
  // A persisted date can be read without a cycle setting, but never invent
  // a date for unscheduled historical records when settings failed to load.
  if (configuredCycle === undefined && !item.nextHeatExpectedDate?.trim()) {
    return { date: '', dateSource: 'none', warning: '発情周期の設定を確認できないため、次回発情予定日を計算できません。' };
  }
  const projection = projectBreedingPlans(item, {
    today: localCattlePlanToday(), cycleDays: configuredCycle ?? 21,
  });
  const next = projection.plans.find(plan => plan.kind === 'next-heat');
  return {
    date: next?.date || '',
    dateSource: next?.dateSource || 'none',
    warning: projection.issues.length || !next?.date ? '発情日または次回発情予定日を確認してください。' : '',
  };
}

function nextAction(item: Breeding) {
  if (item.breedingStatus === '分娩済み') return { label: '完了', date: '' };
  if (item.pregnancyResult === '再鑑定予定') return { label: '再鑑定', date: item.recheckExpectedDate || '' };
  if (item.pregnancyResult === '受胎' && item.expectedCalvingDate) return { label: '分娩確認', date: item.expectedCalvingDate };
  if (!item.pregnancyCheckDate && item.pregnancyCheckExpectedDate) return { label: '妊娠鑑定', date: item.pregnancyCheckExpectedDate };
  if (item.nextHeatExpectedDate) return { label: '発情確認', date: item.nextHeatExpectedDate };
  return { label: '記録確認', date: '' };
}

function actionDateLabel(label: string) {
  return label === '分娩確認' ? '分娩予定日' : `${label}予定日`;
}

function calvingRegistrationUrl(item: Breeding) {
  const params = new URLSearchParams({ breedingId: String(item.id), targetNumber: item.cowEarTag || '', targetName: item.cowName || '', returnTo: '/breedings' });
  return `/calvings/new?${params.toString()}`;
}

function pregnancyCheckAction(item: Breeding) {
  if (item.pregnancyResult === '再鑑定予定') {
    return { label: '再鑑定', to: `/pregnancy-checks/${item.id}/edit?returnTo=${encodeURIComponent('/breedings')}&recheck=1` };
  }
  if (currentStage(item) === '妊娠鑑定待ち') {
    return { label: '妊娠鑑定', to: `/pregnancy-checks/${item.id}/edit?returnTo=${encodeURIComponent('/breedings')}` };
  }
  return null;
}

function cautionMessages(item: Breeding) {
  if (item.breedingStatus === '分娩済み') return [];
  const messages: string[] = [];
  const today = new Date();
  const performed = parseDate(performedDate(item));
  if (!performed) messages.push('実施日が未登録です');
  const checkDate = parseDate(item.pregnancyCheckExpectedDate);
  if (checkDate && !item.pregnancyCheckDate && dateDiffDays(today, checkDate) < 0) messages.push('妊娠鑑定予定日を過ぎています');
  const recheckDate = parseDate(item.recheckExpectedDate);
  if (item.pregnancyResult === '再鑑定予定' && recheckDate && dateDiffDays(today, recheckDate) < 0) messages.push('再鑑定予定日を過ぎています');
  const calvingDate = parseDate(item.expectedCalvingDate);
  if (calvingDate) {
    const diff = dateDiffDays(today, calvingDate);
    if (diff >= 0 && diff <= 7) messages.push('分娩予定日が近づいています');
    if (diff < 0) messages.push('分娩予定日を過ぎています');
  }
  if (!item.nextHeatExpectedDate && !item.pregnancyCheckExpectedDate && !item.expectedCalvingDate) messages.push('次回予定日が不足しています');
  return messages;
}

function stageColor(stage: string) {
  if (stage === '妊娠鑑定待ち' || stage === '分娩待ち') return 'warning';
  if (stage === '受胎確認' || stage === '完了' || stage === '分娩済み') return 'success';
  if (stage === '経過観察') return 'info';
  return 'default';
}

function BreedingMobileCard({ item, onDelete, deleting, cycleDays }: { item: Breeding; onDelete: (item: Breeding) => void; deleting: boolean; cycleDays: number | null }) {
  const stage = currentStage(item);
  const heatOnly = isConfirmedHeatOnlyRecord(item);
  const heatPlan = heatOnly ? heatOnlyDisplay(item, cycleDays) : null;
  const action = heatPlan ? { label: '次回発情', date: heatPlan.date } : nextAction(item);
  const pregnancyAction = pregnancyCheckAction(item);
  const cautions = heatPlan ? (heatPlan.warning ? [heatPlan.warning] : []) : cautionMessages(item);
  const syncState = getBreedingSyncStatus(item);
  return (
    <Card variant="outlined"><CardContent><Stack spacing={1.5}>
      <Stack direction="row" justifyContent="space-between" alignItems="flex-start" spacing={1}>
        <Box><Typography variant="h6" fontWeight={800}>耳標：{item.cowEarTag || '未登録'}</Typography><Typography color="text.secondary">牛名：{item.cowName || '未登録'}</Typography></Box>
        <Stack spacing={0.5} alignItems="flex-end">
          <Chip size="small" label={stage} color={stageColor(stage) as any} />
          {(syncState.pending || syncState.warning) && <Chip size="small" variant="outlined" color="warning" label={syncState.warning ? '同期の確認が必要' : '未送信'} />}
        </Stack>
      </Stack>
      <Divider />
      <Stack spacing={0.75}>
        {heatOnly ? <Typography><strong>登録内容：</strong>発情のみ</Typography>
          : <Typography><strong>繁殖方法：</strong>{item.breedingMethod || '未選択'}</Typography>}
        <Typography><strong>実際の発情日：</strong>{displayDate(item.heatDate)}</Typography>
        {item.breedingStatus === '中止' && item.transferCancelReason && <Typography color="error"><strong>中止理由：</strong>{item.transferCancelReason}</Typography>}
        {!heatOnly && <>
          <Typography><strong>種付・授精・移植日：</strong>{displayDate(performedDate(item))}</Typography>
          <Typography><strong>父牛：</strong>{breedingSire(item)}</Typography><Typography><strong>担当者：</strong>{breedingActor(item)}</Typography>
          {item.breedingMethod === '受精卵移植' && <Typography><strong>購入先・所有者：</strong>{breedingPartner(item)}</Typography>}
        </>}
        <Typography><strong>{actionDateLabel(action.label)}：</strong>{displayDate(action.date)}
          {heatPlan?.dateSource === 'calculated' && '（計算予定日）'}
          {heatPlan?.dateSource === 'stored' && '（保存済み）'}</Typography>
        {!heatOnly && <>
          {action.label !== '分娩確認' && <Typography><strong>分娩予定：</strong>{displayDate(item.expectedCalvingDate)}{item.expectedCalvingDate ? `（あと${daysUntil(item.expectedCalvingDate)}日）` : ''}</Typography>}
          <Typography><strong>受胎確認：</strong>{item.pregnancyResult || '未鑑定'}</Typography>
        </>}
      </Stack>
      {item.note && <Alert severity="info" sx={{ py: 0.5 }}><strong>メモ：</strong>{item.note}</Alert>}
      {cautions.length > 0 && <Alert severity="warning" sx={{ py: 0.5 }}>{cautions[0]}</Alert>}
      {pregnancyAction && <Button component={RouterLink} to={pregnancyAction.to} variant="contained" fullWidth>{pregnancyAction.label}</Button>}
      {stage === '分娩待ち' && <Button component={RouterLink} to={calvingRegistrationUrl(item)} variant="contained" fullWidth>分娩登録</Button>}
      <Stack direction="row" spacing={1}>
        <Button component={RouterLink} to={`/breedings/${item.id}/edit`} variant="outlined" startIcon={<EditIcon />} disabled={deleting} fullWidth>編集</Button>
        <Button color="error" variant="outlined" startIcon={<DeleteIcon />} onClick={() => onDelete(item)} disabled={deleting} fullWidth>削除</Button>
      </Stack>
    </Stack></CardContent></Card>
  );
}

export function BreedingList() {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('md'));
  const [items, setItems] = useState<Breeding[]>([]);
  const [cycleDays, setCycleDays] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [keyword, setKeyword] = useState('');
  const [method, setMethod] = useState('すべて');
  const [stage, setStage] = useState('すべて');
  const [result, setResult] = useState('すべて');
  const [searchOpen, setSearchOpen] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);
  const viewGeneration = useRef(0);
  const mutationVersion = useRef(0);
  const loadRef = useRef<() => Promise<void>>(async () => undefined);
  const [, refreshContext] = useState(0);
  const syncContext = getBreedingSyncContext();

  useEffect(() => {
    let active = true;
    let running: Promise<void> | undefined;
    let requestedAgain = false;
    viewGeneration.current += 1;
    mutationVersion.current += 1;
    deletingRef.current = false;
    setDeleting(false);
    setItems([]);
    setCycleDays(null);
    setLoading(true);
    setDeleteError('');
    setLoadError('');
    const currentContext = () => {
      try { assertBreedingSyncContext(syncContext); return true; }
      catch { if (active) refreshContext(value => value + 1); return false; }
    };
    const load = (): Promise<void> => {
      if (!active || deletingRef.current) return Promise.resolve();
      if (running) { requestedAgain = true; return running; }
      const read = async () => {
        do {
          requestedAgain = false;
          const version = mutationVersion.current;
          if (!currentContext()) return;
          try {
            const records = await getBreedingList();
            if (!active || !currentContext()) return;
            let nextCycleDays: number | null = null;
            if (records.some(isConfirmedHeatOnlyRecord)) {
              try {
                const settings = await getFarmSettingsForPageOpen();
                nextCycleDays = settings?.estrousCycleDays ?? 21;
              } catch {
                // Retain the records. A missing setting is not a known cycle.
              }
            }
            if (!active || !currentContext()) return;
            if (!deletingRef.current && mutationVersion.current === version) {
              setItems(records);
              setCycleDays(nextCycleDays);
              setLoadError('');
            }
          } catch {
            if (active && currentContext() && !deletingRef.current && mutationVersion.current === version) {
              setLoadError('繁殖記録の一覧を確認できませんでした。画面を再読み込みしてください。');
            }
          }
        } while (active && requestedAgain && !deletingRef.current);
      };
      running = read().finally(() => {
        running = undefined;
        if (active && currentContext() && !deletingRef.current) setLoading(false);
      });
      return running;
    };
    loadRef.current = load;
    const onResume = () => {
      if (!deletingRef.current && document.visibilityState !== 'hidden' && navigator.onLine !== false) void load();
    };
    const onVisible = () => { if (document.visibilityState === 'visible') onResume(); };
    window.addEventListener(BREEDING_SYNC_STATUS_EVENT, onResume);
    window.addEventListener('focus', onResume);
    window.addEventListener('online', onResume);
    document.addEventListener('visibilitychange', onVisible);
    void load();
    return () => {
      active = false;
      viewGeneration.current += 1;
      if (loadRef.current === load) loadRef.current = async () => undefined;
      window.removeEventListener(BREEDING_SYNC_STATUS_EVENT, onResume);
      window.removeEventListener('focus', onResume);
      window.removeEventListener('online', onResume);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [syncContext.farmId, syncContext.userId, syncContext.planId, syncContext.token, syncContext.cloudEnabled]);

  const currentView = (generation: number) => {
    if (viewGeneration.current !== generation) return false;
    try { assertBreedingSyncContext(syncContext); return true; }
    catch { refreshContext(value => value + 1); return false; }
  };
  const syncStates = items.map(getBreedingSyncStatus);
  const pendingCount = syncStates.filter(state => state.pending).length;
  const syncWarnings = [...new Set(syncStates.map(state => state.warning).filter((warning): warning is string => Boolean(warning)))];

  const filteredItems = useMemo(() => {
    const filtered = items.filter((item) => matchesAnyText([item.cowEarTag, item.cowName, item.breedingMethod, item.breedingStatus, item.pregnancyResult, breedingSire(item), breedingActor(item), breedingPartner(item), item.note], keyword) && matchesSelect(item.pregnancyResult, result) && matchesSelect(item.breedingMethod, method) && matchesSelect(currentStage(item), stage));
    return sortChronologically(filtered, item => performedDate(item) || item.heatDate || item.createdAt);
  }, [items, keyword, result, method, stage]);

  const handleDelete = async (item: Breeding) => {
    if (deletingRef.current) return;
    const generation = viewGeneration.current;
    if (!currentView(generation) || !window.confirm(`${item.cowName}の繁殖記録を削除しますか？`)) return;
    if (!currentView(generation)) return;
    deletingRef.current = true;
    mutationVersion.current += 1;
    setDeleting(true);
    setDeleteError('');
    try {
      await deleteBreeding(item.id);
      if (currentView(generation)) setItems(current => current.filter(record => record.id !== item.id));
    } catch (cause) {
      if (currentView(generation)) setDeleteError(cause instanceof Error && !(cause instanceof TypeError)
        ? cause.message : '繁殖記録の削除を確認できませんでした。通信状態を確認して、もう一度お試しください。');
    } finally {
      if (currentView(generation)) {
        deletingRef.current = false;
        setDeleting(false);
        // Read only after the deletion flow ends, including retained conflicts.
        await loadRef.current();
      }
    }
  };
  const clearSearch = () => { setKeyword(''); setMethod('すべて'); setStage('すべて'); setResult('すべて'); };
  const hasFilters = Boolean(keyword || method !== 'すべて' || stage !== 'すべて' || result !== 'すべて');

  return (
    <Stack spacing={1.5}>
      <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ xs: 'stretch', sm: 'center' }} spacing={1}>
        <Stack spacing={0.25}><Typography variant="h5" fontWeight={800}>繁殖管理</Typography><Typography color="text.secondary">表示：{filteredItems.length}件 / 全{items.length}件</Typography></Stack>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          <Button component={RouterLink} to="/breedings/new" variant="contained" startIcon={<AddIcon />}>新規登録</Button>
          <Button variant="outlined" onClick={() => setSearchOpen((value) => !value)}>{searchOpen ? '検索を閉じる' : hasFilters ? '検索・絞り込み中' : '検索・絞り込み'}</Button>
        </Stack>
      </Stack>

      {(deleteError || loadError) && <Alert severity="error">{deleteError || loadError}</Alert>}
      {(pendingCount > 0 || syncWarnings.length > 0) && <Alert severity={syncWarnings.length > 0 ? 'warning' : 'info'}>
        <Stack spacing={0.5}>
          {pendingCount > 0 && <Typography variant="body2">未送信の繁殖記録が{pendingCount}件あります。この端末に保存されています。</Typography>}
          {syncWarnings.map(warning => <Typography key={warning} variant="body2">{warning}</Typography>)}
        </Stack>
      </Alert>}

      {searchOpen && (
        <Card><CardContent sx={{ py: 1.5 }}><Stack spacing={1}>
          <Typography fontWeight={700} color="text.secondary">検索・絞り込み</Typography>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
            <TextField label="検索" placeholder="耳標・牛名・方法・段階・父牛・担当者" value={keyword} onChange={(e) => setKeyword(e.target.value)} fullWidth size="small" />
            <TextField label="繁殖方法" select value={method} onChange={(e) => setMethod(e.target.value)} size="small" sx={{ minWidth: 150 }}>
              <MenuItem value="すべて">すべて</MenuItem><MenuItem value="未選択">未選択</MenuItem><MenuItem value="種付">種付</MenuItem><MenuItem value="受精卵移植">受精卵移植</MenuItem>
            </TextField>
            <TextField label="現在の段階" select value={stage} onChange={(e) => setStage(e.target.value)} size="small" sx={{ minWidth: 170 }}>
              {['すべて','発情予定','発情確認','種付実施','妊娠鑑定待ち','受胎確認','分娩待ち','分娩済み','経過観察','完了'].map((value) => <MenuItem key={value} value={value}>{value}</MenuItem>)}
            </TextField>
            <TextField label="受胎確認" select value={result} onChange={(e) => setResult(e.target.value)} size="small" sx={{ minWidth: 170 }}>
              {['すべて','未鑑定','再鑑定予定','受胎','空胎','流産・胎子喪失'].map((value) => <MenuItem key={value} value={value}>{value}</MenuItem>)}
            </TextField>
            <Button variant="outlined" onClick={clearSearch} size="small">クリア</Button>
          </Stack>
        </Stack></CardContent></Card>
      )}

      <Card><CardContent>
        {loading ? <Typography>読み込み中...</Typography> : filteredItems.length === 0 ? <Typography color="text.secondary">条件に合う繁殖記録はありません。</Typography> : isMobile ? (
          <Stack spacing={1.5}>{filteredItems.map((item) => <BreedingMobileCard key={item.id} item={item} onDelete={handleDelete} deleting={deleting} cycleDays={cycleDays} />)}</Stack>
        ) : (
          <Grid container spacing={1.5}>
            {filteredItems.map((item) => (
              <Grid item xs={12} lg={6} key={item.id}>
                <BreedingMobileCard item={item} onDelete={handleDelete} deleting={deleting} cycleDays={cycleDays} />
              </Grid>
            ))}
          </Grid>
        )}
      </CardContent></Card>
    </Stack>
  );
}
