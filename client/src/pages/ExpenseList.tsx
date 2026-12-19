import { useEffect, useMemo, useRef, useState } from 'react';
import { Link as RouterLink, useSearchParams } from 'react-router-dom';
import { Alert, Box, Button, Card, CardContent, Chip, Divider, Grid, MenuItem, Stack, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { assertExpenseSyncContext, deleteExpense, expenseSyncContext, EXPENSE_SYNC_STATUS_EVENT, getExpensesList, ExpenseRecord } from '../services/expensesApi';
import { getCurrentFarmProPlanId } from '../plans/current-plan';

type CategoryFilter = 'すべて' | string;
type TargetScopeFilter = 'すべて' | '農場全体' | '個体';

const materialEquipmentCategories = ['水道光熱費','電気代','燃料費','修繕費','機械・資材費','車両費','消耗品費'];

function value(v: unknown) { if (v === null || v === undefined || v === '') return '-'; return String(v); }
function rawValue(v: unknown) { if (v === null || v === undefined) return ''; return String(v); }
function yen(valueText: string) { const n = Number(valueText); if (Number.isNaN(n) || valueText === '') return '金額未確定'; return `${n.toLocaleString('ja-JP')}円`; }
function categoryColor(category: string) { if (category === '飼料費') return 'success'; if (category === '診療費' || category === '医薬品費') return 'error'; if (category === '種付け・繁殖費') return 'info'; if (materialEquipmentCategories.includes(category)) return 'warning'; return 'default'; }
function displayMemo(row: ExpenseRecord) { if (row.sourceType === 'treatment') return '治療記録から自動反映'; if (row.sourceType === 'breeding') return '繁殖記録から自動反映'; if (row.sourceType === 'feed-purchase') return row.memo ? `飼料購入に関連付け ／ ${row.memo}` : '飼料購入に関連付け'; return value(row.memo); }
function isIndividualExpense(row: ExpenseRecord) { return Boolean(row.animalType && (String(row.animalId || '').trim() || String(row.animalEarTag || '').trim())); }
function displayTargetScope(row: ExpenseRecord) { return isIndividualExpense(row) ? '個体' : '農場全体'; }
function csvEscape(valueText: string) { return `"${valueText.replace(/"/g, '""')}"`; }
function todayText() { const today = new Date(); return `${today.getFullYear()}${String(today.getMonth() + 1).padStart(2, '0')}${String(today.getDate()).padStart(2, '0')}`; }
function printedAtText() { return new Date().toLocaleString('ja-JP'); }
function initialExpenseMonth() { const date = new Date(); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`; }
function shiftExpenseMonth(month: string, offset: number) { const [year, mon] = month.split('-').map(Number); const date = new Date(year, mon - 1 + offset, 1); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`; }
function amountPending(row: ExpenseRecord) { return row.amount == null || String(row.amount).trim() === ''; }
function downloadCsv(rows: ExpenseRecord[]) {
  const headers = ['経費発生日','経費区分','内容','支払先','金額','対象区分','対象','メモ','作成日時','更新日時'];
  const body = rows.map((row) => [row.paymentDate,row.category,row.description,row.vendor,row.amount,displayTargetScope(row),row.target,row.memo,row.createdAt,row.updatedAt]);
  const lines = [headers.map(csvEscape).join(','), ...body.map((line) => line.map((item) => csvEscape(rawValue(item))).join(','))];
  const csv = '\ufeff' + lines.join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a'); link.href = url; link.download = `farmpro_expenses_${todayText()}.csv`; document.body.appendChild(link); link.click(); document.body.removeChild(link); URL.revokeObjectURL(url);
}

export function ExpenseList() {
  const [searchParams] = useSearchParams();
  const [rows, setRows] = useState<ExpenseRecord[]>([]);
  const [pendingDeletions, setPendingDeletions] = useState<ExpenseRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [deletingId, setDeletingId] = useState('');
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [keyword, setKeyword] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('すべて');
  const [targetScopeFilter, setTargetScopeFilter] = useState<TargetScopeFilter>('すべて');
  const [selectedMonth, setSelectedMonth] = useState<string>(() => {
    const month = searchParams.get('month');
    if (month === 'all') return '';
    return month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : initialExpenseMonth();
  });
  const expenseEditPath = (id: string) => `/expenses/${encodeURIComponent(id)}/edit?month=${selectedMonth || 'all'}`;
  const [searchOpen, setSearchOpen] = useState(false);
  const deletingRef = useRef(false);
  const viewGeneration = useRef(0);
  const mutationVersion = useRef(0);
  const loadRef = useRef<() => Promise<void>>(async () => undefined);
  const [, refreshContext] = useState(0);
  const context = { ...expenseSyncContext(), planId: getCurrentFarmProPlanId() };
  const assertContext = () => {
    assertExpenseSyncContext(context);
    if (getCurrentFarmProPlanId() !== context.planId) throw new Error('プランが変わったため、経費一覧を更新します。');
  };

  const groupFilter = searchParams.get('group') || '';
  const focusedRecordId = searchParams.get('recordId') || '';

  useEffect(() => {
    let active = true;
    let running: Promise<void> | undefined;
    let requestedAgain = false;
    viewGeneration.current += 1;
    mutationVersion.current += 1;
    deletingRef.current = false;
    setDeletingId('');
    setRows([]);
    setPendingDeletions([]);
    setLoading(true);
    setError('');
    setLoadError('');
    const currentContext = () => {
      try { assertContext(); return true; }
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
            const records = context.cloudEnabled ? await getExpensesList({ onPendingDeletion: pending => {
              if (active && currentContext() && !deletingRef.current && mutationVersion.current === version) setPendingDeletions(pending);
            } }) : await getExpensesList();
            if (!active || !currentContext()) return;
            if (!deletingRef.current && mutationVersion.current === version) {
              setRows(records);
              setLoadError('');
            }
          } catch (err) {
            if (active && currentContext() && !deletingRef.current && mutationVersion.current === version) {
              setLoadError(err instanceof Error ? err.message : '経費記録を取得できませんでした。');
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
    window.addEventListener(EXPENSE_SYNC_STATUS_EVENT, onResume);
    window.addEventListener('focus', onResume);
    window.addEventListener('online', onResume);
    document.addEventListener('visibilitychange', onVisible);
    void load();
    return () => {
      active = false;
      viewGeneration.current += 1;
      if (loadRef.current === load) loadRef.current = async () => undefined;
      window.removeEventListener(EXPENSE_SYNC_STATUS_EVENT, onResume);
      window.removeEventListener('focus', onResume);
      window.removeEventListener('online', onResume);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [context.farmId, context.userId, context.token, context.cloudEnabled, context.planId]);

  const currentView = (generation: number) => {
    if (viewGeneration.current !== generation) return false;
    try { assertContext(); return true; }
    catch { refreshContext(value => value + 1); return false; }
  };

  async function handleDelete(row: ExpenseRecord, confirmCloud = false) {
    if (deletingRef.current) return;
    const generation = viewGeneration.current;
    if (!currentView(generation)) return;
    const label = row.description || row.vendor || 'この経費記録';
    if (!window.confirm(confirmCloud ? label + ' のクラウド側の記録も削除しますか？\n他端末で変更・精算されている場合は削除しません。' : `${label} を削除しますか？\n削除すると元に戻せません。`)) return;
    if (!currentView(generation)) return;
    deletingRef.current = true;
    mutationVersion.current += 1;
    setDeletingId(row.id); setError('');
    try {
      if (confirmCloud) await deleteExpense(row.id, { confirmPendingCloudDeletion: true });
      else await deleteExpense(row.id);
      if (currentView(generation)) setRows((prev) => prev.filter((item) => item.id !== row.id));
    } catch (err) {
      if (currentView(generation)) setError(err instanceof Error ? err.message : '削除に失敗しました。');
    } finally {
      if (currentView(generation)) {
        deletingRef.current = false;
        setDeletingId('');
        await loadRef.current();
      }
    }
  }

  function clearFilters() { setKeyword(''); setCategoryFilter('すべて'); setTargetScopeFilter('すべて'); }

  const filteredRows = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return rows.filter((row) => {
      if (focusedRecordId && String(row.id) !== focusedRecordId) return false;
      // paymentDate is the expense occurrence date (not the later payment date).
      if (selectedMonth && !String(row.paymentDate || '').startsWith(`${selectedMonth}-`)) return false;
      if (groupFilter === 'feed' && row.category !== '飼料費' && row.category !== '敷料費') return false;
      if (groupFilter === 'medical' && row.category !== '診療費' && row.category !== '医薬品費') return false;
      if (groupFilter === 'breeding' && row.category !== '種付け・繁殖費') return false;
      if (groupFilter === 'labor' && row.category !== '人件費') return false;
      if (groupFilter === 'other' && (
        row.category === '飼料費' ||
        row.category === '敷料費' ||
        row.category === '診療費' ||
        row.category === '医薬品費' ||
        row.category === '種付け・繁殖費' ||
        row.category === '人件費'
      )) return false;
      if (categoryFilter !== 'すべて' && row.category !== categoryFilter) return false;
      if (targetScopeFilter === '個体' && !isIndividualExpense(row)) return false;
      if (targetScopeFilter === '農場全体' && isIndividualExpense(row)) return false;
      if (!q) return true;
      return [row.paymentDate,row.category,row.description,row.vendor,row.amount,displayTargetScope(row),row.target,row.memo].join(' ').toLowerCase().includes(q);
    }).sort((a, b) =>
      String(b.paymentDate || '').localeCompare(String(a.paymentDate || '')) ||
      String(b.createdAt || '').localeCompare(String(a.createdAt || '')) ||
      String(b.id).localeCompare(String(a.id))
    );
  }, [rows, keyword, categoryFilter, targetScopeFilter, groupFilter, selectedMonth, focusedRecordId]);

  const totalAmount = useMemo(() => filteredRows.reduce((sum, row) => { const n = Number(row.amount); return amountPending(row) || Number.isNaN(n) ? sum : sum + n; }, 0), [filteredRows]);
  const pendingAmountCount = useMemo(() => filteredRows.filter(amountPending).length, [filteredRows]);
  // Summary cards describe the chosen month, independently of category/search filters.
  const monthRows = useMemo(() => rows.filter((row) =>
    !selectedMonth || String(row.paymentDate || '').startsWith(`${selectedMonth}-`)
  ), [rows, selectedMonth]);
  const counts = useMemo(() => ({
    all: monthRows.length,
    feed: monthRows.filter((row) => row.category === '飼料費').length,
    medical: monthRows.filter((row) => row.category === '診療費' || row.category === '医薬品費').length,
    breeding: monthRows.filter((row) => row.category === '種付け・繁殖費').length,
    materialEquipment: monthRows.filter((row) => materialEquipmentCategories.includes(row.category)).length
  }), [monthRows]);
  const categoryOptions = useMemo(() => Array.from(new Set(rows.map((row) => (row.category || '').trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ja')), [rows]);
  const hasFilters = Boolean(keyword || categoryFilter !== 'すべて' || groupFilter);
  const pendingSyncCount = rows.filter((row) => row.cloudSyncPending === true).length;

  return <Stack spacing={2}>
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ xs: 'stretch', sm: 'center' }} className="no-print">
      <Typography variant="h5" fontWeight={800} sx={{ flexGrow: 1 }}>経費管理</Typography>
      <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
        <Button variant="outlined" onClick={() => setSearchOpen((value) => !value)}>{searchOpen ? '検索を閉じる' : hasFilters ? '検索・絞り込み中' : '検索・絞り込み'}</Button>
        <Button variant="outlined" onClick={() => window.print()} disabled={filteredRows.length === 0}>印刷</Button>
        <Button variant="outlined" onClick={() => downloadCsv(filteredRows)} disabled={filteredRows.length === 0}>CSV出力</Button>
        <Button component={RouterLink} to="/feed-inventory#purchase-history" variant="outlined">飼料購入から登録</Button>
        <Button component={RouterLink} to="/expenses/new" variant="contained">新規登録</Button>
      </Stack>
    </Stack>

    {searchOpen && <Card className="no-print"><CardContent sx={{ py: 1.5 }}><Stack spacing={1}>
      <Typography fontWeight={700} color="text.secondary">検索・絞り込み</Typography>
      <Grid container spacing={1}>
        <Grid item xs={12} md={6}><TextField label="検索" placeholder="日付、区分、内容、支払先など" value={keyword} onChange={(e) => setKeyword(e.target.value)} fullWidth size="small" /></Grid>
        <Grid item xs={12} sm={6} md={3}><TextField select label="経費区分" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} fullWidth size="small"><MenuItem value="すべて">すべて</MenuItem>{categoryOptions.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}</TextField></Grid>

      </Grid>
      {hasFilters && <Button variant="outlined" onClick={clearFilters} size="small">検索条件をクリア</Button>}
    </Stack></CardContent></Card>}

    <Stack spacing={0.5} className="print-only" sx={{ display: 'none', '@media print': { display: 'flex' } }}><Typography variant="h5" fontWeight={800}>経費台帳</Typography><Typography>印刷日時：{printedAtText()}</Typography><Typography>表示件数：{filteredRows.length}件 / 経費合計：{totalAmount.toLocaleString('ja-JP')}円</Typography></Stack>
    <Alert severity="info" className="no-print">経費発生日を基準に月別表示します。金額が未確定でも登録でき、後から編集できます。表示中の結果を印刷・CSV出力できます。</Alert>
    <Card className="no-print"><CardContent sx={{ py: 1.4, '&:last-child': { pb: 1.4 } }}><Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} alignItems={{ sm: 'center' }} justifyContent="space-between">
      <Typography fontWeight={800}>月別表示（経費発生日）</Typography>
      <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
        <Button variant="outlined" size="small" disabled={!selectedMonth} onClick={() => setSelectedMonth(shiftExpenseMonth(selectedMonth, -1))}>前月</Button>
        <TextField label="対象月" size="small" type="month" value={selectedMonth} onChange={(e) => setSelectedMonth(e.target.value)} InputLabelProps={{ shrink: true }} sx={{ width: 170 }} />
        <Button variant="outlined" size="small" disabled={!selectedMonth} onClick={() => setSelectedMonth(shiftExpenseMonth(selectedMonth, 1))}>翌月</Button>
        <Button variant={selectedMonth ? 'outlined' : 'contained'} size="small" onClick={() => setSelectedMonth('')}>全期間</Button>
        {!selectedMonth && <Button size="small" variant="outlined" onClick={() => setSelectedMonth(initialExpenseMonth())}>今月へ</Button>}
      </Stack>
    </Stack></CardContent></Card>

    <Grid container spacing={2} className="no-print">
      <Grid item xs={6} sm={2.4}><Card><CardContent><Typography color="text.secondary">全体</Typography><Typography variant="h5" fontWeight={800}>{counts.all}件</Typography></CardContent></Card></Grid>
      <Grid item xs={6} sm={2.4}><Card><CardContent><Typography color="text.secondary">飼料費</Typography><Typography variant="h5" fontWeight={800}>{counts.feed}件</Typography></CardContent></Card></Grid>
      <Grid item xs={6} sm={2.4}><Card><CardContent><Typography color="text.secondary">診療・医薬品</Typography><Typography variant="h5" fontWeight={800}>{counts.medical}件</Typography></CardContent></Card></Grid>
      <Grid item xs={6} sm={2.4}><Card><CardContent><Typography color="text.secondary">繁殖費</Typography><Typography variant="h5" fontWeight={800}>{counts.breeding}件</Typography></CardContent></Card></Grid>
      <Grid item xs={6} sm={2.4}><Card><CardContent><Typography color="text.secondary">資材・設備</Typography><Typography variant="h5" fontWeight={800}>{counts.materialEquipment}件</Typography></CardContent></Card></Grid>
    </Grid>

    <Card className="no-print"><CardContent sx={{ py: 1.1, '&:last-child': { pb: 1.1 } }}>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={{ xs: 1, md: 3 }} alignItems={{ md: 'center' }}>
        <Stack direction="row" spacing={{ xs: 1.5, sm: 3 }} flexWrap="wrap" useFlexGap alignItems="center">
          <Typography fontWeight={800}>{selectedMonth ? `${selectedMonth.replace('-', '年')}月` : '全期間'}の集計</Typography><Typography>表示件数：{filteredRows.length}件</Typography><Typography>経費合計：<strong>{totalAmount.toLocaleString('ja-JP')}円</strong></Typography><Typography>金額未確定：{pendingAmountCount}件</Typography>
        </Stack>
        <Divider orientation="vertical" flexItem sx={{ display: { xs: 'none', md: 'block' } }} />
        <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap alignItems="center">
          <Typography fontWeight={800}>対象区分</Typography>
          {(['すべて','農場全体','個体'] as TargetScopeFilter[]).map((scope) => <Button key={scope} size="small" variant={targetScopeFilter === scope ? 'contained' : 'outlined'} onClick={() => setTargetScopeFilter(scope)}>{scope}</Button>)}
        </Stack>
      </Stack>
    </CardContent></Card>

    {focusedRecordId && <Alert severity="info" className="no-print">個体ストーリーから指定された経費記録だけを表示しています。日付・内容・金額を確認してから削除してください。<Button component={RouterLink} to="/expenses?month=all" size="small" sx={{ ml: 1 }}>すべての記録に戻る</Button></Alert>}
    {loading && <Typography>読み込み中...</Typography>}
    {(error || loadError) && <Alert severity="error">{error || loadError}</Alert>}
    {pendingDeletions.length > 0 && <Alert severity="warning" className="no-print">
      <Typography fontWeight={700}>端末で削除済み・クラウド未確認の経費</Typography>
      <Typography variant="body2">通常の経費一覧と合計には含めていません。クラウド側の削除を確認してください。</Typography>
      {pendingDeletions.map(row => <Stack key={row.id} direction="row" spacing={1} alignItems="center" sx={{ mt: 1 }}>
        <Typography variant="body2" sx={{ flexGrow: 1 }}>{row.paymentDate} {row.description || row.category} {yen(row.amount)}</Typography>
        <Button size="small" color="error" variant="outlined" disabled={Boolean(deletingId)} onClick={() => handleDelete(row, true)}>クラウド側も削除</Button>
      </Stack>)}
    </Alert>}
    {pendingSyncCount > 0 && <Alert severity="warning" className="no-print">同期確認待ちの経費が{pendingSyncCount}件あります。記録はこの端末に保存されています。</Alert>}
    {!loading && !error && !loadError && filteredRows.length === 0 && <Alert severity="success">条件に合う経費記録はありません。</Alert>}

    {!loading && filteredRows.length > 0 && <>
      <Stack spacing={1.5} sx={{ display: { xs: 'flex', md: 'none' } }} className="no-print">
        {filteredRows.map((row) => <Card key={row.id}><CardContent><Stack spacing={1.25}>
          <Stack direction="row" justifyContent="space-between" alignItems="flex-start" spacing={1}><Box><Typography fontWeight={800}>{value(row.description)}</Typography><Typography color="text.secondary">{value(row.paymentDate)}</Typography></Box><Chip size="small" color={categoryColor(row.category) as any} label={value(row.category)} /></Stack>
          <Divider />
          <Typography><b>支払先：</b>{value(row.vendor)}</Typography><Typography><b>金額：</b>{yen(row.amount)}</Typography><Typography><b>対象区分：</b>{displayTargetScope(row)}</Typography><Typography><b>対象：</b>{value(row.target)}</Typography>{row.memo && <Typography sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}><b>メモ：</b>{displayMemo(row)}</Typography>}
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}><Button component={RouterLink} to={expenseEditPath(row.id)} variant="contained" disabled={Boolean(deletingId)} fullWidth>編集</Button><Button variant="outlined" color="error" fullWidth disabled={Boolean(deletingId)} onClick={() => handleDelete(row)}>{deletingId === row.id ? '削除中' : '削除'}</Button></Stack>
        </Stack></CardContent></Card>)}
      </Stack>

      <Card className="print-card" sx={{ display: { xs: 'none', md: 'block' }, overflowX: 'auto' }}><CardContent><Table size="small" className="print-table"><TableHead><TableRow><TableCell className="no-print">操作</TableCell><TableCell>経費発生日</TableCell><TableCell>経費区分</TableCell><TableCell>内容</TableCell><TableCell>支払先</TableCell><TableCell>金額</TableCell><TableCell>対象区分</TableCell><TableCell>対象</TableCell><TableCell>メモ</TableCell></TableRow></TableHead><TableBody>
        {filteredRows.map((row) => <TableRow key={row.id}><TableCell className="no-print"><Stack direction="row" spacing={1}><Button component={RouterLink} to={expenseEditPath(row.id)} variant="outlined" size="small" disabled={Boolean(deletingId)}>編集</Button><Button variant="outlined" color="error" size="small" disabled={Boolean(deletingId)} onClick={() => handleDelete(row)}>{deletingId === row.id ? '削除中' : '削除'}</Button></Stack></TableCell><TableCell>{value(row.paymentDate)}</TableCell><TableCell><Chip size="small" color={categoryColor(row.category) as any} label={value(row.category)} /></TableCell><TableCell>{value(row.description)}</TableCell><TableCell>{value(row.vendor)}</TableCell><TableCell>{yen(row.amount)}</TableCell><TableCell>{displayTargetScope(row)}</TableCell><TableCell>{value(row.target)}</TableCell><TableCell sx={{ maxWidth: 220, whiteSpace: 'normal !important', wordBreak: 'break-word' }}>{displayMemo(row)}</TableCell></TableRow>)}
      </TableBody></Table></CardContent></Card>
    </>}
  </Stack>;
}
