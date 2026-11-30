import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link as RouterLink, useSearchParams } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Divider,
  IconButton,
  Menu,
  MenuItem,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography
} from '@mui/material';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import { CalfCertificateEntry } from '../components/CalfCertificateEntry';
import { deleteCalf, getCalfList, getCalfListForHomeSummary, promoteCalf, type StoredCalf } from '../services/calfApi';
import { ANIMAL_SYNC_STATUS_EVENT, assertAnimalSyncContext, getAnimalSyncContext } from '../services/animalRecordSyncSafety';
import { dismissCalfRecoveryCandidate, getCalfRecoveryCandidates, registerCalvingToCalfLedger, type CalfRecoveryCandidate } from '../services/calvingsApi';
import { getCattleList } from '../services/api';
import { displayedCalfStatus, resolvePromotedCattle } from '../services/calfPromotionView';
import type { SaleRecord } from '../services/salesApi';
import { getAllRecords } from '../storage/repository';
import type { Calf, CalfStatus } from '../types/calf';
import { planAnimalMatch } from '../utils/cattleBreedingPlans';
import { formatSex } from '../utils/sex';
import { formatTemporaryCalfNumber } from '../utils/temporaryCalfNumber';
import type { AnimalLifecycle } from '../types/animalLifecycle';
import { isAnimalBreedingInactive, isAnimalDeceased } from '../utils/animalLifecycle';
import { animalLifecycleLabel } from '../utils/animalLifecycleDisplay';

type CattleLinkRow = {
  id: number;
  earTag?: string;
  identificationNumber?: string;
  name?: string;
  birthday?: string;
  stage?: '育成牛' | '繁殖牛';
  lifecycle?: AnimalLifecycle;
};

type ParentSaleRow = SaleRecord & { deletedAt?: string };

function calcAgeDays(birthday?: string, at?: string) {
  if (!birthday) return null;
  const birth = new Date(birthday);
  if (Number.isNaN(birth.getTime())) return null;
  return Math.floor(((at ? new Date(at).getTime() : Date.now()) - birth.getTime()) / (1000 * 60 * 60 * 24));
}

function displayedAgeDays(row: Calf) {
  if (isAnimalDeceased(row)) return row.lifecycle?.death?.date ? calcAgeDays(row.birthday, row.lifecycle.death.date) : null;
  return calcAgeDays(row.birthday);
}

function statusColor(status: CalfStatus): 'warning' | 'success' | 'info' | 'default' | 'primary' {
  if (status === '繁殖候補として留保') return 'warning';
  if (status === '牛台帳へ移行済み' || status === '販売済み') return 'success';
  if (status === '販売予定') return 'info';
  if (status === '死亡・その他') return 'default';
  return 'primary';
}

function calfDisplayName(row: Calf) {
  const calfNumber = String(row.calfNumber || '').trim();
  const name = String(row.name || '').trim();
  const isTemporaryEarTag = !calfNumber || calfNumber.startsWith('TEMP-');

  if (isTemporaryEarTag) return '子牛（耳標未装着）';
  if (!name || name === '耳標未装着' || name.startsWith('TEMP-')) {
    return '子牛（名号未登録）';
  }
  return name;
}

function isFemaleSex(sex?: string) {
  return sex === '雌' || sex === 'メス';
}

function matchesSexFilter(sex: string, filter: string) {
  if (filter === 'すべて') return true;
  if (filter === '雌') return isFemaleSex(sex);
  if (filter === '雄') return sex === '雄' || sex === 'オス';
  return sex === filter;
}

function isEtCalf(row: Calf) {
  return row.breedingMethod === '受精卵移植' || Boolean(row.recipientCowId || row.recipientCowName);
}

function breedingMethodLabel(row: Calf) {
  return isEtCalf(row) ? 'ET' : 'AI';
}

function geneticMotherName(row: Calf) {
  return row.geneticMotherCowName || row.motherName || row.motherCowName || '';
}

function recipientMotherName(row: Calf) {
  return isEtCalf(row) ? (row.recipientCowName || '') : '';
}

function resolveLinkedCattleId(ids: unknown[], names: unknown[], cattleRows: CattleLinkRow[]) {
  const normalizedIds = ids
    .map((value) => String(value || '').trim())
    .filter(Boolean);

  const idMatches = cattleRows.filter((cattle) => {
    const keys = [cattle.id, cattle.earTag, cattle.identificationNumber]
      .map((value) => String(value || '').trim())
      .filter(Boolean);
    return normalizedIds.some((id) => keys.includes(id));
  });
  const normalizedNames = names
    .map((value) => String(value || '').trim())
    .filter(Boolean);
  if (idMatches.length > 1) return null;
  if (idMatches.length === 1) {
    const matched = idMatches[0];
    const matchedName = String(matched.name || '').trim();
    if (matchedName && normalizedNames.length && !normalizedNames.includes(matchedName)) return null;
    return matched.id;
  }

  const nameMatches = cattleRows.filter((cattle) =>
    normalizedNames.includes(String(cattle.name || '').trim()),
  );
  return nameMatches.length === 1 ? nameMatches[0].id : null;
}

function resolveGeneticMotherCattleId(row: Calf, cattleRows: CattleLinkRow[]) {
  return resolveLinkedCattleId(
    [row.geneticMotherCowId, row.motherCowId],
    [row.geneticMotherCowName, row.motherName, row.motherCowName],
    cattleRows,
  );
}

function resolveRecipientCattleId(row: Calf, cattleRows: CattleLinkRow[]) {
  if (!isEtCalf(row)) return null;
  return resolveLinkedCattleId(
    [row.recipientCowId],
    [row.recipientCowName],
    cattleRows,
  );
}

function parentDisplayName(name: string, cattleId: number | null, cattleRows: CattleLinkRow[], residentBreedingIds: ReadonlySet<number>) {
  const cattle = cattleRows.find((row) => row.id === cattleId);
  const earTag = cattle && residentBreedingIds.has(cattle.id) ? String(cattle.earTag || '').trim() : '';
  if (!earTag) return name;
  return (
    <Box component="span" sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', textAlign: 'left' }}>
      <Box component="span">{name || cattle?.name || '名号未登録'}</Box>
      <Typography component="span" variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
        （耳標 {earTag}）
      </Typography>
    </Box>
  );
}

function isSoldCalfRow(row: Calf, sales: ParentSaleRow[] | null): boolean {
  if (isAnimalDeceased(row)) return false;
  if (row.managementStatus === '販売済み') return true;
  if (!sales) return false;
  const earTag = String(row.calfNumber || '').trim();
  const calvingId = String(row.calvingId || '').trim();
  return sales.some(sale => {
    if (sale.deletedAt || sale.targetType !== '子牛' || sale.status !== '販売済み') return false;
    if (calvingId && sale.calvingId && String(sale.calvingId).trim() === calvingId) return true;
    if (sale.calfId && String(sale.calfId) === String(row.id)) {
      const saleNumber = String(sale.targetNumber || '').trim();
      return !saleNumber || !earTag || earTag.startsWith('TEMP-') || saleNumber === earTag;
    }
    return Boolean(earTag && !earTag.startsWith('TEMP-') && String(sale.targetNumber || '').trim() === earTag);
  });
}

function salesNavigationLink(row: Calf) {
  const params = new URLSearchParams();
  const calfNumber = String(row.calfNumber || '');
  params.set('source', 'calf');
  params.set('targetType', '子牛');
  params.set('targetNumber', calfNumber.startsWith('TEMP-') ? '' : calfNumber);
  params.set('targetName', String(row.name || ''));
  params.set('sex', String(row.sex || ''));
  params.set('birthday', String(row.birthday || ''));
  params.set('motherName', String(row.motherName || ''));
  params.set('calfId', String(row.id || ''));
  params.set('calvingId', String(row.calvingId || ''));
  params.set('motherCowId', String(row.recipientCowId || row.motherCowId || ''));
  params.set('returnTo', '/calves');
  return `/sales/new?${params.toString()}`;
}

export function CalfList() {
  const [searchParams, setSearchParams] = useSearchParams();
  const viewState = searchParams.get('state');
  const showDeceasedHistory = viewState === 'deceased';
  const showSoldHistory = viewState === 'sold';
  const [rows, setRows] = useState<StoredCalf[]>([]);
  const [cattleRows, setCattleRows] = useState<CattleLinkRow[]>([]);
  const [parentSales, setParentSales] = useState<ParentSaleRow[] | null>(null);
  const [search, setSearch] = useState('');
  const [sexFilter, setSexFilter] = useState('すべて');
  const [statusFilter, setStatusFilter] = useState('すべて');
  const [showPromotedHistory, setShowPromotedHistory] = useState(false);
  const [feedingFilter, setFeedingFilter] = useState('すべて');
  const [weaningFilter, setWeaningFilter] = useState('すべて');
  const [message, setMessage] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<null | HTMLElement>(null);
  const [menuRow, setMenuRow] = useState<Calf | null>(null);
  const [recoveryCandidates, setRecoveryCandidates] = useState<CalfRecoveryCandidate[]>([]);
  const [recoveringCalvingId, setRecoveringCalvingId] = useState('');
  const [dismissingCalvingId, setDismissingCalvingId] = useState('');

  // Read-only, on-demand diagnostics: do not pull from cloud, save or sync.
  const [localAudit, setLocalAudit] = useState<StoredCalf[] | null>(null);
  const [homeAudit, setHomeAudit] = useState<Calf[] | null>(null);
  const [homeAuditError, setHomeAuditError] = useState('');
  const inspectHomeSummary = async () => {
    if (homeAudit !== null) { setHomeAudit(null); return; }
    try {
      // Read-only cloud/local summary used by Home; does not submit changes.
      const result = await getCalfListForHomeSummary();
      if (!mounted.current) return;
      setHomeAudit(result);
      setHomeAuditError('');
    } catch (error) {
      if (mounted.current) setHomeAuditError(error instanceof Error ? error.message : 'ホーム集計の取得に失敗しました。');
    }
  };
  const [localAuditError, setLocalAuditError] = useState('');
  const inspectLocalCalves = async () => {
    if (localAudit !== null) { setLocalAudit(null); return; }
    try {
      const local = await getAllRecords<StoredCalf>('calves');
      if (!mounted.current) return;
      setLocalAudit(local);
      setLocalAuditError('');
    } catch (error) {
      if (mounted.current) setLocalAuditError(error instanceof Error ? error.message : '端末データを確認できませんでした。');
    }
  };

  const [loadError, setLoadError] = useState('');
  const mounted = useRef(false);
  const loading = useRef(false);
  const reloadRequested = useRef(false);
  const load = useCallback(async () => {
    if (loading.current) { reloadRequested.current = true; return; }
    loading.current = true;
    try {
      do {
        reloadRequested.current = false;
        const context = getAnimalSyncContext();
        const [calfRows, cattle, candidates, sales] = await Promise.all([
          getCalfList(), getCattleList().catch(() => []), getCalfRecoveryCandidates().catch(() => []),
          getAllRecords<ParentSaleRow>('sales').catch(() => null),
        ]);
        assertAnimalSyncContext(context);
        if (!mounted.current) return;
        setRows(calfRows);
        setCattleRows(cattle as CattleLinkRow[]);
        setParentSales(sales);
        setRecoveryCandidates(candidates);
        setLoadError('');
      } while (reloadRequested.current && mounted.current);
    } catch (error) {
      if (mounted.current) setLoadError(error instanceof Error ? error.message : '子牛台帳を読み込めませんでした。');
    } finally { loading.current = false; }
  }, []);

  useEffect(() => {
    mounted.current = true;
    const reload = () => { if (document.visibilityState !== 'hidden') void load(); };
    void load();
    window.addEventListener('online', reload);
    window.addEventListener('focus', reload);
    window.addEventListener(ANIMAL_SYNC_STATUS_EVENT, reload);
    document.addEventListener('visibilitychange', reload);
    return () => {
      mounted.current = false;
      window.removeEventListener('online', reload);
      window.removeEventListener('focus', reload);
      window.removeEventListener(ANIMAL_SYNC_STATUS_EVENT, reload);
      document.removeEventListener('visibilitychange', reload);
    };
  }, [load]);

  const cloudEnabled = getAnimalSyncContext().cloudEnabled;
  const pendingCount = cloudEnabled ? rows.filter(row => row.cloudSyncPending).length : 0;

  const residentBreedingIds = useMemo(() => new Set(
    parentSales === null ? [] : cattleRows.filter((cattle) => cattle.stage !== '育成牛' && !isAnimalBreedingInactive(cattle) &&
      !parentSales.some((sale) => sale.status === '販売済み' && sale.targetType === '成牛' &&
        !sale.deletedAt && planAnimalMatch(sale, cattle) === 'match'))
      .map((cattle) => cattle.id),
  ), [cattleRows, parentSales]);

  const activeRows = useMemo(
    () => rows.filter((row) => {
      if (showDeceasedHistory) return isAnimalDeceased(row);
      if (showSoldHistory) return isSoldCalfRow(row, parentSales);
      return !isAnimalDeceased(row) && !isSoldCalfRow(row, parentSales) &&
        (showPromotedHistory || displayedCalfStatus(row, cattleRows) !== '牛台帳へ移行済み');
    }),
    [rows, cattleRows, parentSales, showPromotedHistory, showDeceasedHistory, showSoldHistory],
  );
  const residentRows = useMemo(() => rows.filter(row => !isAnimalDeceased(row) &&
    !isSoldCalfRow(row, parentSales) &&
    displayedCalfStatus(row, cattleRows) !== '牛台帳へ移行済み'), [rows, cattleRows, parentSales]);

  const filteredRows = useMemo(() => activeRows.filter((row) => {
    const keyword = search.trim().toLowerCase();
    const feedingMethod = row.feedingMethod || '人工哺育';
    const weaningStatus = row.weaningStatus || (row.weaningDate ? '離乳済み' : '離乳前');
    const status = animalLifecycleLabel(row) || displayedCalfStatus(row, cattleRows);
    const keywordOk = !keyword || [row.name, row.calfNumber, row.identificationNumber, row.motherName]
      .some((value) => String(value || '').toLowerCase().includes(keyword));
    const sexOk = matchesSexFilter(row.sex, sexFilter);
    const statusOk = statusFilter === 'すべて' || status === statusFilter;
    const feedingOk = feedingFilter === 'すべて' || feedingMethod === feedingFilter;
    const weaningOk = weaningFilter === 'すべて' || weaningStatus === weaningFilter;
    return keywordOk && sexOk && statusOk && feedingOk && weaningOk;
  }), [activeRows, cattleRows, search, sexFilter, statusFilter, feedingFilter, weaningFilter]);

  const summary = useMemo(() => {
    const weaningStatusFor = (row: StoredCalf) => row.weaningStatus || (row.weaningDate ? '離乳済み' : '離乳前');
    const nursing = residentRows.filter((row) => weaningStatusFor(row) === '離乳前').length;
    const weaned = residentRows.filter((row) => weaningStatusFor(row) === '離乳済み').length;
    return {
      resident: residentRows.length,
      nursing,
      weaned,
      unclassified: residentRows.length - nursing - weaned,
      retained: residentRows.filter((row) => !isAnimalBreedingInactive(row) && row.managementStatus === '繁殖候補として留保').length,
    };
  }, [residentRows]);

  const clearFilters = () => {
    setSearch('');
    setSexFilter('すべて');
    setStatusFilter('すべて');
    setFeedingFilter('すべて');
    setWeaningFilter('すべて');
  };

  const hasFilters = Boolean(
    search || sexFilter !== 'すべて' || statusFilter !== 'すべて' ||
    feedingFilter !== 'すべて' || weaningFilter !== 'すべて'
  );

  const openMenu = (event: React.MouseEvent<HTMLElement>, row: Calf) => {
    setMenuAnchor(event.currentTarget);
    setMenuRow(row);
  };

  const closeMenu = () => {
    setMenuAnchor(null);
    setMenuRow(null);
  };

  const handleDismissRecoveryCandidate = async (candidate: CalfRecoveryCandidate) => {
    const label = candidate.calfName || `${candidate.actualCalvingDate}生まれの子牛`;
    if (!confirm(`${label}を復旧候補から外しますか？\n分娩記録や他のデータは削除しません。`)) return;

    try {
      setDismissingCalvingId(candidate.calvingId);
      await dismissCalfRecoveryCandidate(candidate.calvingId);
      setMessage(`${label}を復旧候補から外しました。`);
      await load();
    } catch (error) {
      alert(error instanceof Error ? error.message : '復旧候補を閉じる処理に失敗しました。');
    } finally {
      setDismissingCalvingId('');
    }
  };

  const handleRecoverCalf = async (candidate: CalfRecoveryCandidate) => {
    const label = candidate.calfName || `${candidate.actualCalvingDate}生まれの子牛`;
    if (!confirm(`${label}を子牛台帳へ復旧しますか？`)) return;

    try {
      setRecoveringCalvingId(candidate.calvingId);
      await registerCalvingToCalfLedger(candidate.calvingId);
      setMessage(`${label}を子牛台帳へ復旧しました。`);
      await load();
    } catch (error) {
      alert(error instanceof Error ? error.message : '子牛の復旧に失敗しました。');
    } finally {
      setRecoveringCalvingId('');
    }
  };

  const handleDelete = async (id: number) => {
    if (!confirm('削除しますか？')) return;
    try {
      await deleteCalf(id);
      await load();
    } catch (error: any) {
      alert(error?.message || '子牛の削除に失敗しました。クラウド同期を確認してください。');
    }
  };

  const handlePromote = async (row: Calf) => {
    if (!confirm(`${calfDisplayName(row)}を牛台帳へ移行しますか？\n牛台帳では「育成牛」として登録されます。`)) return;
    try {
      const cattle = await promoteCalf(String(row.id));
      setMessage(`${calfDisplayName(row)}を牛台帳へ移行しました。`);
      await load();
      window.location.href = `/cattle/${cattle.id}`;
    } catch (error: any) {
      alert(error?.response?.data?.message || error?.message || '牛台帳への移行に失敗しました');
    }
  };

  return (
    <Stack spacing={1.5}>
      <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ xs: 'stretch', sm: 'center' }} spacing={1}>
        <Stack spacing={0.25}>
          <Typography variant="h5" fontWeight={800}>子牛台帳</Typography>
          <Typography color="text.secondary">表示：{filteredRows.length}件 / 全{activeRows.length}件</Typography>
        </Stack>
        <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
          <Button variant="outlined" onClick={() => setSearchOpen((value) => !value)}>
            {searchOpen ? '検索を閉じる' : hasFilters ? '検索・絞り込み中' : '検索・絞り込み'}
          </Button>
          {!showDeceasedHistory && !showSoldHistory && <Button variant="outlined" onClick={() => setShowPromotedHistory(value => !value)}>{showPromotedHistory ? "移行済み履歴を閉じる" : "移行済み履歴を見る"}</Button>}
          <CalfCertificateEntry calves={rows} />
          <Button component={RouterLink} to="/calves/new" variant="contained">新規登録</Button>
        </Stack>
      </Stack>

      <Alert severity="info">「登録証明書から入力」で、写真・PDFから子牛の基本情報を入力できます。</Alert>

      <TextField label="表示対象" select value={showDeceasedHistory ? 'deceased' : showSoldHistory ? 'sold' : 'resident'} size="small" sx={{ maxWidth: { sm: 300 } }}
        onChange={event => {
          setStatusFilter('すべて');
          setSearchParams(current => {
            const next = new URLSearchParams(current);
            if (event.target.value === 'deceased' || event.target.value === 'sold') next.set('state', event.target.value);
            else next.delete('state');
            return next;
          });
        }}>
        <MenuItem value="resident">在籍子牛</MenuItem>
        <MenuItem value="sold">販売済み子牛</MenuItem>
        <MenuItem value="deceased">死亡履歴</MenuItem>
      </TextField>

      {showSoldHistory && <Alert severity="info">販売済みの子牛を表示しています。「開く」から個体ストーリーを閲覧できます。販売記録や子牛データは変更しません。</Alert>}
      <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
        <Chip label={`在籍子牛 ${summary.resident}頭`} color="primary" variant="outlined" />
        {summary.unclassified > 0 && <Chip label={`離乳状態要確認 ${summary.unclassified}頭`} color="warning" variant="outlined" />}
        <Chip label={`離乳前 ${summary.nursing}頭`} color="warning" variant="outlined" />
        <Chip label={`離乳済み ${summary.weaned}頭`} color="success" variant="outlined" />
        <Chip label={`繁殖候補 ${summary.retained}頭`} color="primary" variant="outlined" />
      </Stack>

      {recoveryCandidates.length > 0 && (
        <Alert severity="warning">
          <Stack spacing={1}>
            <Typography fontWeight={800}>子牛台帳から消えている可能性がある記録があります</Typography>
            {recoveryCandidates.map((candidate) => (
              <Stack
                key={candidate.calvingId}
                direction={{ xs: 'column', sm: 'row' }}
                spacing={1}
                alignItems={{ xs: 'stretch', sm: 'center' }}
              >
                <Typography sx={{ flex: 1 }}>
                  {candidate.actualCalvingDate} / {candidate.calfName || '名号未登録'} / {candidate.calfSex} / 母牛 {candidate.cowName || '-'}
                </Typography>
                <Stack direction="row" spacing={1}>
                  <Button
                    variant="outlined"
                    size="small"
                    onClick={() => handleRecoverCalf(candidate)}
                    disabled={
                      recoveringCalvingId === candidate.calvingId ||
                      dismissingCalvingId === candidate.calvingId
                    }
                  >
                    {recoveringCalvingId === candidate.calvingId ? '復旧中...' : '復旧する'}
                  </Button>
                  <Button
                    variant="text"
                    size="small"
                    onClick={() => handleDismissRecoveryCandidate(candidate)}
                    disabled={
                      recoveringCalvingId === candidate.calvingId ||
                      dismissingCalvingId === candidate.calvingId
                    }
                  >
                    {dismissingCalvingId === candidate.calvingId ? '処理中...' : '不要'}
                  </Button>
                </Stack>
              </Stack>
            ))}
          </Stack>
        </Alert>
      )}

      {pendingCount > 0 && <Alert severity="warning">
        クラウド同期を保留している子牛が{pendingCount}件あります。端末の記録は保持されています。
      </Alert>}
      <Button size="small" variant="text" onClick={() => void inspectLocalCalves()}>
        {localAudit === null ? '端末内の子牛記録を確認（読み取りのみ）' : '端末内の子牛記録を閉じる'}
      </Button>
      {localAuditError && <Alert severity="warning">{localAuditError}</Alert>}
      <Button size="small" variant="text" onClick={() => void inspectHomeSummary()}>
        {homeAudit === null ? 'ホーム集計の取得内容を確認（クラウド照会あり・保存なし）' : 'ホーム集計の取得内容を閉じる'}
      </Button>
      {homeAuditError && <Alert severity="warning">{homeAuditError}</Alert>}
      {homeAudit !== null && <Card variant="outlined">
        <CardContent>
          <Stack spacing={1}>
            <Typography fontWeight={700}>ホーム集計用の取得結果（保存・更新しません）</Typography>
            <Typography variant="body2">取得件数：{homeAudit.length}件。クラウド照会できないときは端末内データへ切り替わるため、必ずしもクラウドそのものの内容ではありません。</Typography>
            {homeAudit.map((row, index) => (
              <Box key={String(row.calfNumber || 'unknown') + ':' + String(index)} sx={{ py: 0.75, borderBottom: '1px solid', borderColor: 'divider' }}>
                <Typography variant="body2" fontWeight={600}>{formatTemporaryCalfNumber(row.calfNumber, row.birthday)} {row.name || ''}</Typography>
                <Typography variant="caption" display="block">保存番号：{row.calfNumber || '未登録'} ／ 生年月日：{row.birthday || '未登録'} ／ 分娩紐付け：{row.calvingId || 'なし'}</Typography>
                <Typography variant="caption" display="block">ミルク終了日：{row.milkEndDate || '未登録'} ／ 離乳状態：{row.weaningStatus || '未登録'} ／ 飼養状態：{row.managementStatus || '未登録'}</Typography>
              </Box>
            ))}
          </Stack>
        </CardContent>
      </Card>}

      {localAudit !== null && <Card variant="outlined">
        <CardContent>
          <Stack spacing={1}>
            <Typography fontWeight={700}>端末内データ確認（保存・同期しません）</Typography>
            <Typography variant="body2">端末内の保存件数：{localAudit.length}件 ／ 台帳で読み込んだ件数：{rows.length}件 ／ 在籍判定：{residentRows.length}頭</Typography>
            <Typography variant="caption" color="text.secondary">同じ操作をPCとスマホで行い、耳標番号・ミルク終了日・離乳状態・同期保留を比較してください。表示されるのは、この端末に保存された元の記録です。</Typography>
            {localAudit.map((row) => (
              <Box key={row.id} sx={{ py: 0.75, borderBottom: '1px solid', borderColor: 'divider' }}>
                <Typography variant="body2" fontWeight={600}>{formatTemporaryCalfNumber(row.calfNumber, row.birthday)} {row.name || ''}</Typography>
                <Typography variant="caption" display="block">保存番号：{row.calfNumber || '未登録'} ／ 生年月日：{row.birthday || '未登録'}</Typography>
                <Typography variant="caption" display="block">端末内ID：{row.id} ／ 同期ID：{row.syncRecordId || 'なし'} ／ 分娩紐付け：{row.calvingId || 'なし'}</Typography>
                <Typography variant="caption" display="block">ミルク終了日：{row.milkEndDate || '未登録'} ／ 実際の離乳日：{row.weaningDate || '未登録'}</Typography>
                <Typography variant="caption" display="block">離乳状態：{row.weaningStatus || '未登録'} ／ 飼養状態：{row.managementStatus || '未登録'} ／ 同期保留：{row.cloudSyncPending ? 'あり' : 'なし'}</Typography>
                <Typography variant="caption" display="block">
                  台帳取得：{rows.some((loaded) => String(loaded.id) === String(row.id)) ? '対象' : '対象外（重複整理などの可能性）'}
                  {' ／ '}在籍判定：{isAnimalDeceased(row) ? '死亡・終了' :
                    row.managementStatus === '販売済み' ? '販売済み判定' :
                    parentSales === null ? '判定保留（販売履歴を取得できません）' :
                    isSoldCalfRow(row, parentSales) ? '販売済み判定' :
                    displayedCalfStatus(row, cattleRows) === '牛台帳へ移行済み' ? '牛台帳へ移行済み判定' : '在籍対象'}
                  {' ／ '}販売履歴照合：{parentSales === null ? '取得不可（在籍判定未確定）' : '取得済み'}
                  {' ／ '}販売照合候補：{(parentSales || []).filter((sale) =>
                    !sale.deletedAt && sale.targetType === '子牛' && sale.status === '販売済み' &&
                    (Boolean(row.calvingId && sale.calvingId && String(row.calvingId).trim() === String(sale.calvingId).trim()) ||
                      Boolean(sale.calfId && String(sale.calfId) === String(row.id)) ||
                      Boolean(row.calfNumber && !row.calfNumber.startsWith('TEMP-') &&
                        String(sale.targetNumber || '').trim() === String(row.calfNumber).trim()))
                  ).map((sale) => [sale.targetNumber || '番号なし', sale.calfId ? 'ID一致候補' : '', sale.calvingId ? '分娩IDあり' : ''].filter(Boolean).join('・')).join(' / ') || 'なし'}
                </Typography>
              </Box>
            ))}
          </Stack>
        </CardContent>
      </Card>}

      {loadError && <Alert severity="warning">{loadError}</Alert>}
      {message && <Alert severity="success">{message}</Alert>}

      {searchOpen && <Card>
        <CardContent sx={{ py: 1.5 }}>
          <Stack spacing={1}>
            <TextField label="名前・耳標番号・母牛で検索" value={search} onChange={(e) => setSearch(e.target.value)} size="small" fullWidth />
            <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
              <TextField label="性別" select value={sexFilter} onChange={(e) => setSexFilter(e.target.value)} size="small" fullWidth>
                <MenuItem value="すべて">すべて</MenuItem><MenuItem value="雄">♂</MenuItem><MenuItem value="雌">♀</MenuItem><MenuItem value="去勢">♂去</MenuItem>
              </TextField>
              <TextField label="飼養区分" select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} size="small" fullWidth>
                <MenuItem value="すべて">すべて</MenuItem><MenuItem value="販売予定">販売予定</MenuItem><MenuItem value="育成中">育成中</MenuItem><MenuItem value="繁殖候補として留保">繁殖候補として留保</MenuItem><MenuItem value="牛台帳へ移行済み">牛台帳へ移行済み</MenuItem><MenuItem value="死亡・その他">死亡・その他</MenuItem>
              </TextField>
              <TextField label="哺育方法" select value={feedingFilter} onChange={(e) => setFeedingFilter(e.target.value)} size="small" fullWidth>
                <MenuItem value="すべて">すべて</MenuItem><MenuItem value="人工哺育">人工哺育</MenuItem><MenuItem value="母乳哺育">母乳哺育</MenuItem><MenuItem value="混合哺育">混合哺育</MenuItem>
              </TextField>
              <TextField label="離乳状態" select value={weaningFilter} onChange={(e) => setWeaningFilter(e.target.value)} size="small" fullWidth>
                <MenuItem value="すべて">すべて</MenuItem><MenuItem value="離乳前">離乳前</MenuItem><MenuItem value="離乳済み">離乳済み</MenuItem>
              </TextField>
              <Button variant="outlined" onClick={clearFilters}>クリア</Button>
            </Stack>
          </Stack>
        </CardContent>
      </Card>}

      <Box sx={{ display: { xs: 'none', md: 'block' } }}>
        <TableContainer component={Card}>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>名前・耳標番号</TableCell>
                <TableCell>状態</TableCell>
                <TableCell>生年月日・日齢</TableCell>
                <TableCell align="center">AI / ET</TableCell>
                <TableCell>母牛</TableCell>
                <TableCell>代理母</TableCell>
                <TableCell>父牛</TableCell>
                <TableCell>現在体重</TableCell>
                <TableCell align="center">離乳</TableCell>
                <TableCell align="center">子牛カルテ</TableCell>
                <TableCell align="center">市場出荷</TableCell>
                <TableCell align="center" sx={{ width: 56 }}>操作</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {filteredRows.map((row) => {
                const status = animalLifecycleLabel(row) || displayedCalfStatus(row, cattleRows);
                const feedingMethod = row.feedingMethod || '人工哺育';
                const weaningStatus = row.weaningStatus || (row.weaningDate ? '離乳済み' : '離乳前');
                const motherCattleId = resolveGeneticMotherCattleId(row, cattleRows);
                const recipientCattleId = resolveRecipientCattleId(row, cattleRows);
                const motherName = parentDisplayName(geneticMotherName(row), motherCattleId, cattleRows, residentBreedingIds);
                const recipientName = parentDisplayName(recipientMotherName(row), recipientCattleId, cattleRows, residentBreedingIds);
                const breedingLabel = breedingMethodLabel(row);
                const weaningDate = row.weaningDate || row.weaningPlannedDate;
                return (
                  <TableRow key={row.id} hover>
                    <TableCell>
                      <Typography fontWeight={800}>{calfDisplayName(row)}</Typography>
                      {cloudEnabled && row.cloudSyncPending && <Chip size="small" color="warning" label="同期保留" />}
                      <Typography variant="body2" color="text.secondary">
                        {row.calfNumber?.startsWith('TEMP-')
                          ? formatTemporaryCalfNumber(row.calfNumber, row.birthday)
                          : `耳標 ${row.calfNumber || '-'}`}
                      </Typography>
                    </TableCell>
                    <TableCell>
                      <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap>
                        <Chip label={formatSex(row.sex)} size="small" />
                        {showSoldHistory ? <Chip label="販売済み" size="small" color="success" /> : status !== '販売済み' && <Chip label={status} size="small" color={statusColor(status as CalfStatus)} />}
                        <Chip label={feedingMethod} size="small" variant="outlined" />
                      </Stack>
                    </TableCell>
                    <TableCell>
                      <Typography variant="body2">{row.birthday || '-'}</Typography>
                      <Typography variant="body2" color="text.secondary">{displayedAgeDays(row) ?? '-'}日{isAnimalDeceased(row) && row.lifecycle?.death?.date ? '（死亡時）' : ''}</Typography>
                    </TableCell>
                    <TableCell align="center">
                      <Chip
                        label={breedingLabel}
                        size="small"
                        color={breedingLabel === 'ET' ? 'secondary' : 'default'}
                        variant={breedingLabel === 'ET' ? 'filled' : 'outlined'}
                      />
                    </TableCell>
                    <TableCell>
                      {motherCattleId ? (
                        <Button component={RouterLink} to={`/cattle/${motherCattleId}`} variant="text" size="small" sx={{ minWidth: 0, px: 0 }}>
                          {motherName || '母牛カルテ'}
                        </Button>
                      ) : (motherName || '-')}
                    </TableCell>
                    <TableCell>
                      {breedingLabel === 'ET' ? (
                        recipientCattleId ? (
                          <Button component={RouterLink} to={`/cattle/${recipientCattleId}`} variant="text" size="small" sx={{ minWidth: 0, px: 0 }}>
                            {recipientName || '代理母カルテ'}
                          </Button>
                        ) : (recipientName || '-')
                      ) : '-'}
                    </TableCell>
                    <TableCell>{row.sireName || '-'}</TableCell>
                    <TableCell>{row.currentWeight ? `${row.currentWeight}kg` : '-'}</TableCell>
                    <TableCell align="center">
                      <Stack alignItems="center" justifyContent="center" spacing={0.5}>
                        <Chip label={weaningStatus} size="small" color={weaningStatus === '離乳済み' ? 'success' : 'warning'} />
                        {weaningDate && (
                          <Typography variant="body2" color="text.secondary">{weaningDate}</Typography>
                        )}
                      </Stack>
                    </TableCell>
                    <TableCell align="center">
                      <Button component={RouterLink} to={`/calves/${row.id}`} variant="outlined" size="small">開く</Button>
                    </TableCell>
                    <TableCell align="center">
                      {showSoldHistory || status === '販売済み' ? (
                        <Chip label="販売済み" size="small" color="success" />
                      ) : isAnimalDeceased(row) ? <Typography color="text.secondary">在籍終了</Typography> : (
                        <Button component={RouterLink} to="/market-shipping-plan" variant="outlined" size="small">出荷予定を見る</Button>
                      )}
                    </TableCell>
                    <TableCell align="center">
                      <IconButton aria-label={`${calfDisplayName(row)}の操作`} disabled={showSoldHistory} onClick={(event) => openMenu(event, row)}>
                        <MoreVertIcon />
                      </IconButton>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      </Box>

      <Box sx={{ display: { xs: 'block', md: 'none' } }}>
      <Stack spacing={1.5}>
      {filteredRows.map((row) => {
        const status = animalLifecycleLabel(row) || displayedCalfStatus(row, cattleRows);
        const feedingMethod = row.feedingMethod || '人工哺育';
        const weaningStatus = row.weaningStatus || (row.weaningDate ? '離乳済み' : '離乳前');
        const canPromote = !isAnimalBreedingInactive(row) && isFemaleSex(row.sex) && status === '繁殖候補として留保';
        const motherCattleId = resolveGeneticMotherCattleId(row, cattleRows);
        const recipientCattleId = resolveRecipientCattleId(row, cattleRows);
        const motherName = parentDisplayName(geneticMotherName(row), motherCattleId, cattleRows, residentBreedingIds);
        const recipientName = parentDisplayName(recipientMotherName(row), recipientCattleId, cattleRows, residentBreedingIds);
        const breedingLabel = breedingMethodLabel(row);
        return (
          <Card key={row.id}>
            <CardContent>
              <Stack spacing={1}>
                <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" spacing={1}>
                  <Typography variant="h6" fontWeight={800}>{calfDisplayName(row)}</Typography>
                  {cloudEnabled && row.cloudSyncPending && <Chip size="small" color="warning" label="同期保留" />}
                  <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                    <Chip label={formatSex(row.sex)} size="small" />
                    {showSoldHistory ? <Chip label="販売済み" size="small" color="success" /> : status !== '販売済み' && <Chip label={status} size="small" color={statusColor(status as CalfStatus)} />}
                    <Chip label={feedingMethod} size="small" variant="outlined" />
                    <Chip label={weaningStatus} size="small" color={weaningStatus === '離乳済み' ? 'success' : 'warning'} />
                  </Stack>
                </Stack>
                <Typography>耳標番号：{row.calfNumber?.startsWith('TEMP-') ? '未装着' : row.calfNumber || '-'}</Typography>
                {row.calfNumber?.startsWith('TEMP-') && (
                  <Typography color="text.secondary">仮管理番号：{formatTemporaryCalfNumber(row.calfNumber, row.birthday)}</Typography>
                )}
                <Typography color="text.secondary">個体識別番号：{row.identificationNumber || '-'}</Typography>
                <Typography color="text.secondary">生年月日：{row.birthday || '-'} / 日齢：{displayedAgeDays(row) ?? '-'}日{isAnimalDeceased(row) && row.lifecycle?.death?.date ? '（死亡時）' : ''}</Typography>
                <Typography color="text.secondary">繁殖区分：{breedingLabel}</Typography>
                {motherCattleId ? (
                  <Button component={RouterLink} to={`/cattle/${motherCattleId}`} variant="text" sx={{ alignSelf: 'flex-start', alignItems: 'flex-start', textAlign: 'left', minWidth: 0, px: 0 }}>
                    母牛：{motherName || '個体カルテを開く'}
                  </Button>
                ) : (
                  <Typography color="text.secondary">母牛：{motherName || '-'}</Typography>
                )}
                {breedingLabel === 'ET' ? (
                  recipientCattleId ? (
                    <Button component={RouterLink} to={`/cattle/${recipientCattleId}`} variant="text" sx={{ alignSelf: 'flex-start', alignItems: 'flex-start', textAlign: 'left', minWidth: 0, px: 0 }}>
                      代理母：{recipientName || '個体カルテを開く'}
                    </Button>
                  ) : (
                    <Typography color="text.secondary">代理母：{recipientName || '-'}</Typography>
                  )
                ) : (
                  <Typography color="text.secondary">代理母：-</Typography>
                )}
                <Typography color="text.secondary">父牛：{row.sireName || '-'}</Typography>
                <Typography color="text.secondary">現在体重：{row.currentWeight || '-'}kg</Typography>
                <Typography color="text.secondary">離乳予定日：{row.weaningPlannedDate || '-'} / 実際の離乳日：{row.weaningDate || '-'}</Typography>
                {feedingMethod === '人工哺育' && <Typography color="text.secondary">ミルク終了日：{row.milkEndDate || '-'}</Typography>}
                {feedingMethod === '混合哺育' && <Typography color="text.secondary">補助ミルク終了日：{row.milkEndDate || '-'}</Typography>}
                {weaningStatus === '離乳済み' && (
                  <Typography color="text.secondary">離乳時体重：{row.weaningWeight || '-'}kg / スターター：{row.weaningStarterAmount || '-'}kg</Typography>
                )}
                {row.note && <Typography color="text.secondary">備考：{row.note}</Typography>}
                <Divider />
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} flexWrap="wrap" useFlexGap>
                  <Button component={RouterLink} to={`/calves/${row.id}`} variant="contained">子牛カルテ</Button>
                  {showSoldHistory || status === '販売済み' ? (
                    <Chip label="販売済み" color="success" />
                  ) : isAnimalDeceased(row) ? <Typography color="text.secondary">在籍終了</Typography> : (
                    <Button component={RouterLink} to="/market-shipping-plan" variant="outlined">市場出荷予定</Button>
                  )}
                  {!showSoldHistory && <Button component={RouterLink} to={`/calves/${row.id}/edit`} variant="outlined">編集</Button>}
                  {!showSoldHistory && canPromote && <Button color="success" variant="contained" onClick={() => handlePromote(row)}>牛台帳へ移行</Button>}
                  {status === '牛台帳へ移行済み' && resolvePromotedCattle(row, cattleRows) && <Button component={RouterLink} to={`/cattle/${resolvePromotedCattle(row, cattleRows)!.id}`} color="success" variant="outlined">牛情報</Button>}
                  {!showSoldHistory && <Button color="error" variant="text" onClick={() => handleDelete(row.id)}>削除</Button>}
                </Stack>
              </Stack>
            </CardContent>
          </Card>
        );
      })}
      </Stack>
      </Box>

      <Menu anchorEl={menuAnchor} open={Boolean(menuAnchor)} onClose={closeMenu}>
        {menuRow && <MenuItem component={RouterLink} to={`/calves/${menuRow.id}/edit`} onClick={closeMenu}>編集</MenuItem>}
        {menuRow && !isAnimalBreedingInactive(menuRow) && isFemaleSex(menuRow.sex) && (menuRow.managementStatus || '育成中') === '繁殖候補として留保' && (
          <MenuItem
            sx={{ color: 'success.main' }}
            onClick={() => {
              const row = menuRow;
              closeMenu();
              void handlePromote(row);
            }}
          >
            牛台帳へ移行
          </MenuItem>
        )}
        {menuRow && displayedCalfStatus(menuRow, cattleRows) === '牛台帳へ移行済み' && resolvePromotedCattle(menuRow, cattleRows) && (
          <MenuItem component={RouterLink} to={`/cattle/${resolvePromotedCattle(menuRow, cattleRows)!.id}`} onClick={closeMenu}>牛情報を開く</MenuItem>
        )}
        <MenuItem
          sx={{ color: 'error.main' }}
          onClick={() => {
            const id = menuRow?.id;
            closeMenu();
            if (id !== undefined) void handleDelete(id);
          }}
        >
          削除
        </MenuItem>
      </Menu>

      {filteredRows.length === 0 && <Alert severity="info">該当する子牛がありません。</Alert>}
    </Stack>
  );
}
