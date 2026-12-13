import { sortChronologically } from '../utils/search';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link as RouterLink, useSearchParams } from 'react-router-dom';
import { Alert, Box, Button, Card, CardContent, Chip, IconButton, MenuItem, Stack, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from '@mui/material';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import AddIcon from '@mui/icons-material/Add';
import { Vaccine } from '../types/vaccine';
import { assertVaccineSyncContext, deleteVaccine, getVaccineList, getVaccineSyncContext, getVaccineSyncStatus, VACCINE_SYNC_STATUS_EVENT, VaccineExpenseCleanupError } from '../services/vaccineApi';
import { daysUntil, judgeVaccineDue } from '../utils/vaccine';
import { matchesAnyText, matchesSelect } from '../utils/search';

export function VaccineList() {
  const [searchParams] = useSearchParams();
  const focusedRecordId = searchParams.get('recordId') || '';
  const [items, setItems] = useState<Vaccine[]>([]);
  const [loading, setLoading] = useState(true);
  const [keyword, setKeyword] = useState('');
  const [status, setStatus] = useState('すべて');
  const [searchOpen, setSearchOpen] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const deletingRef = useRef(false);
  const viewGeneration = useRef(0);
  const loadRef = useRef<() => Promise<void>>(async () => undefined);
  const context = getVaccineSyncContext();

  useEffect(() => {
    let active = true;
    let running: Promise<void> | undefined;
    let requestedAgain = false;
    viewGeneration.current += 1;
    deletingRef.current = false;
    setDeletingId(null);
    setItems([]);
    setLoading(true);
    setError('');
    const load = (): Promise<void> => {
      if (!active) return Promise.resolve();
      if (running) { requestedAgain = true; return running; }
      const read = async () => {
        do {
          requestedAgain = false;
          try {
            assertVaccineSyncContext(context);
            const records = await getVaccineList();
            assertVaccineSyncContext(context);
            if (active) { setItems(records); setLoadError(''); }
          } catch {
            if (active) setLoadError('ワクチン記録の一覧を確認できませんでした。画面を再読み込みしてください。');
          }
        } while (active && requestedAgain);
      };
      running = read().finally(() => {
        running = undefined;
        if (active) setLoading(false);
      });
      return running;
    };
    loadRef.current = load;
    const onResume = () => {
      if (!deletingRef.current && document.visibilityState !== 'hidden' && navigator.onLine !== false) void load();
    };
    const onVisible = () => { if (document.visibilityState === 'visible') onResume(); };
    window.addEventListener(VACCINE_SYNC_STATUS_EVENT, onResume);
    window.addEventListener('focus', onResume);
    window.addEventListener('online', onResume);
    document.addEventListener('visibilitychange', onVisible);
    void load();
    return () => {
      active = false;
      viewGeneration.current += 1;
      window.removeEventListener(VACCINE_SYNC_STATUS_EVENT, onResume);
      window.removeEventListener('focus', onResume);
      window.removeEventListener('online', onResume);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [context.farmId, context.userId, context.planId, context.token, context.cloudEnabled]);

  const syncStates = items.map(getVaccineSyncStatus);
  const pendingCount = syncStates.filter(state => state.pending).length;
  const syncWarnings = [...new Set(syncStates.map(state => state.warning).filter((warning): warning is string => Boolean(warning)))];

  const filteredItems = useMemo(() => sortChronologically(items.filter((item) =>
    (!focusedRecordId || String(item.id) === focusedRecordId) &&
    matchesAnyText([item.targetNumber, item.targetName, item.vaccineName, item.note], keyword) &&
    matchesSelect(item.status, status)
  ), row => row.vaccinationDate || row.createdAt), [items, keyword, status, focusedRecordId]);

  const handleDelete = async (item: Vaccine) => {
    if (deletingRef.current) return;
    if (!window.confirm(`${item.targetName}のワクチン記録を削除しますか？`)) return;
    const generation = viewGeneration.current;
    deletingRef.current = true;
    setDeletingId(item.id);
    setError('');
    try {
      await deleteVaccine(item.id);
      if (viewGeneration.current !== generation) return;
      setItems((current) => current.filter((record) => record.id !== item.id));
      await loadRef.current();
    } catch (cause) {
      if (viewGeneration.current !== generation) return;
      if (cause instanceof VaccineExpenseCleanupError) {
        setItems((current) => current.filter((record) => record.id !== item.id));
      }
      setError(cause instanceof Error && !(cause instanceof TypeError)
        ? cause.message : 'ワクチン記録の削除を確認できませんでした。通信状態を確認して、もう一度お試しください。');
    } finally {
      if (viewGeneration.current === generation) {
        deletingRef.current = false;
        setDeletingId(null);
      }
    }
  };

  const clearSearch = () => { setKeyword(''); setStatus('すべて'); };
  const hasFilters = Boolean(keyword || status !== 'すべて');
  const chipColor = (label: string) => label === '接種済み' ? 'success' : label === '期限超過' ? 'error' : label === 'まもなく' ? 'warning' : 'default';

  return (
    <Stack spacing={1.5}>
      <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ xs: 'stretch', sm: 'center' }} spacing={1}>
        <Stack spacing={0.25}>
          <Typography variant="h5" fontWeight={800}>ワクチン管理</Typography>
          <Typography color="text.secondary">表示：{filteredItems.length}件 / 全{items.length}件</Typography>
        </Stack>
        <Stack direction="row" spacing={1}>
          <Button variant="outlined" onClick={() => setSearchOpen((value) => !value)}>{searchOpen ? '検索を閉じる' : hasFilters ? '検索・絞り込み中' : '検索・絞り込み'}</Button>
          <Button component={RouterLink} to="/vaccines/new" variant="contained" startIcon={<AddIcon />}>新規登録</Button>
        </Stack>
      </Stack>

      {(error || loadError) && <Alert severity="error">{error || loadError}</Alert>}
      {(pendingCount > 0 || syncWarnings.length > 0) && <Alert severity={syncWarnings.length > 0 ? 'warning' : 'info'}>
        <Stack spacing={0.5}>
          {pendingCount > 0 && <Typography variant="body2">未送信のワクチン記録が{pendingCount}件あります。この端末に保存されています。</Typography>}
          {syncWarnings.map(warning => <Typography key={warning} variant="body2">{warning}</Typography>)}
        </Stack>
      </Alert>}

      {searchOpen && <Card><CardContent sx={{ py: 1.5 }}><Stack spacing={1}>
        <Typography fontWeight={700} color="text.secondary">検索・絞り込み</Typography>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          <TextField label="検索" placeholder="対象番号・対象名・ワクチン名" value={keyword} onChange={(e) => setKeyword(e.target.value)} fullWidth size="small" />
          <TextField label="状態" select value={status} onChange={(e) => setStatus(e.target.value)} size="small" sx={{ minWidth: 140 }}><MenuItem value="すべて">すべて</MenuItem><MenuItem value="未接種">未接種</MenuItem><MenuItem value="接種済み">接種済み</MenuItem></TextField>
          <Button variant="outlined" onClick={clearSearch} size="small">クリア</Button>
        </Stack>
      </Stack></CardContent></Card>}

      {focusedRecordId && <Alert severity="info">個体ストーリーから指定されたワクチン記録を表示しています。対象・接種日を確認してから削除してください。<Button component={RouterLink} to="/vaccines" size="small" sx={{ ml: 1 }}>すべての記録に戻る</Button></Alert>}
      {loading ? <Typography>読み込み中...</Typography> : <>
        <Card sx={{ display: { xs: 'none', md: 'block' } }}>
          <CardContent sx={{ overflowX: 'auto' }}>
            <Table size="small" sx={{ minWidth: 760 }}>
              <TableHead><TableRow><TableCell>対象</TableCell><TableCell>ワクチン名</TableCell><TableCell>接種日</TableCell><TableCell>次回予定</TableCell><TableCell>状態</TableCell><TableCell>費用・支払方法</TableCell><TableCell align="right">操作</TableCell></TableRow></TableHead>
              <TableBody>{filteredItems.map((item) => {
                const label = judgeVaccineDue(item.status, item.nextDueDate);
                const syncState = getVaccineSyncStatus(item);
                return <TableRow key={item.id}>
                  <TableCell>{item.targetName}<br /><Typography variant="caption">{item.targetType} / {item.targetNumber}</Typography></TableCell>
                  <TableCell>{item.vaccineName}</TableCell>
                  <TableCell>{item.vaccinationDate || '未接種'}</TableCell>
                  <TableCell>{item.nextDueDate || '未定'}{item.nextDueDate && <><br /><Typography variant="caption">あと{daysUntil(item.nextDueDate)}日</Typography></>}</TableCell>
                  <TableCell><Stack spacing={0.5} alignItems="flex-start">
                    <Chip size="small" label={label} color={chipColor(label) as any} />
                    {(syncState.pending || syncState.warning) && <Chip size="small" variant="outlined" color="warning" label={syncState.warning ? '同期の確認が必要' : '未送信'} />}
                  </Stack></TableCell>
                  <TableCell>{item.vaccineCost ? `${Number(item.vaccineCost).toLocaleString('ja-JP')}円` : '-'}<Typography variant="caption" display="block">{item.paymentMethod || '未設定'}</Typography></TableCell>
                  <TableCell align="right"><IconButton component={RouterLink} to={`/vaccines/${item.id}/edit`} disabled={deletingId !== null}><EditIcon /></IconButton><IconButton aria-label={`${item.targetName}のワクチン記録を削除`} color="error" disabled={deletingId !== null} onClick={() => handleDelete(item)}><DeleteIcon /></IconButton></TableCell>
                </TableRow>;
              })}</TableBody>
            </Table>
          </CardContent>
        </Card>

        <Stack spacing={1} sx={{ display: { xs: 'flex', md: 'none' } }}>
          {filteredItems.map((item) => {
            const label = judgeVaccineDue(item.status, item.nextDueDate);
            const syncState = getVaccineSyncStatus(item);
            return <Card key={item.id}><CardContent>
              <Stack spacing={1}>
                <Stack direction="row" justifyContent="space-between" alignItems="flex-start">
                  <Box><Typography fontWeight={800}>{item.targetName}</Typography><Typography variant="body2" color="text.secondary">{item.targetType} / {item.targetNumber}</Typography></Box>
                  <Stack spacing={0.5} alignItems="flex-end">
                    <Chip size="small" label={label} color={chipColor(label) as any} />
                    {(syncState.pending || syncState.warning) && <Chip size="small" variant="outlined" color="warning" label={syncState.warning ? '同期の確認が必要' : '未送信'} />}
                  </Stack>
                </Stack>
                <Typography><b>ワクチン：</b>{item.vaccineName}</Typography>
                <Typography><b>接種日：</b>{item.vaccinationDate || '未接種'}</Typography>
                <Typography><b>費用：</b>{item.vaccineCost ? `${Number(item.vaccineCost).toLocaleString('ja-JP')}円` : '-'} / <b>支払方法：</b>{item.paymentMethod || '未設定'}</Typography>
                <Typography><b>次回予定：</b>{item.nextDueDate || '未定'}{item.nextDueDate ? `（あと${daysUntil(item.nextDueDate)}日）` : ''}</Typography>
                <Stack direction="row" spacing={1}><Button component={RouterLink} to={`/vaccines/${item.id}/edit`} variant="outlined" startIcon={<EditIcon />} disabled={deletingId !== null}>編集</Button><Button color="error" variant="outlined" startIcon={<DeleteIcon />} disabled={deletingId !== null} onClick={() => handleDelete(item)}>{deletingId === item.id ? '削除中...' : '削除'}</Button></Stack>
              </Stack>
            </CardContent></Card>;
          })}
        </Stack>
      </>}
    </Stack>
  );
}
