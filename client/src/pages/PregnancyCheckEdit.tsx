import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams, Link as RouterLink } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Grid,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { appendPregnancyRecheck, canRegisterPregnancyRecheck, pregnancyExpenseDetail, pregnancyHistory, restorePreviousPregnancyCheck } from '../../../server/src/shared/pregnancyCheckHistory';
import { plannedExecutionReturnTo, verifyPlannedBreedingRecord } from '../services/plannedCattleExecution';
import { getBreeding, getBreedingList, updateBreeding } from '../services/breedingApi';
import type { Breeding, BreedingInput } from '../types/breeding';
import { getExpensesList, updateExpense, upsertExpenseBySource, type ExpenseRecord } from '../services/expensesApi';

const pregnancyResults = ['未鑑定', '受胎', '空胎', '再鑑定予定', '流産・胎子喪失', '不明'];

function value(v: unknown) {
  if (v === null || v === undefined || v === '') return '-';
  return String(v);
}

function todayText() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function breedingType(row: Breeding) {
  if (row.breedingMethod === '種付') return '種付';
  if (row.breedingMethod === '受精卵移植') return '受精卵移植';
  return row.breedingMethod || '-';
}

function serviceDate(row: Breeding) {
  if (row.breedingMethod === '受精卵移植') return row.transferDate || row.transferPlannedDate || '';
  return row.inseminationDate || row.heatDate || '';
}

function sireName(row: Breeding) {
  return row.breedingMethod === '受精卵移植' ? row.embryoSireName : row.bullName;
}

function resultHelp(result: string) {
  if (result === '受胎') return '受胎を確認した記録として保存します。今後は分娩予定管理へつなげます。';
  if (result === '空胎') return '空胎として記録します。必要に応じて再種付・再移植を検討します。';
  if (result === '再鑑定予定') return '再鑑定が必要な状態として記録します。';
  if (result === '流産・胎子喪失') return '流産・胎子喪失として記録します。必要に応じて治療記録やメモを残してください。';
  if (result === '未鑑定') return 'まだ鑑定していない状態です。妊娠鑑定予定日の確認対象になります。';
  return '妊娠鑑定結果を記録します。';
}

function toInput(record: Breeding): BreedingInput {
  const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...input } = record;
  return input;
}

export function PregnancyCheckEdit() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const recheckMode = new URLSearchParams(location.search).get('recheck') === '1';
  const plannedScheduleId = new URLSearchParams(location.search).get('plannedScheduleId') || '';
  const returnTo = useMemo(() => {
    const params = new URLSearchParams(location.search);
    const requested = params.get('returnTo') || '';
    if (plannedScheduleId || recheckMode) return plannedExecutionReturnTo(requested, '/pregnancy-checks');
    return plannedExecutionReturnTo(requested, '/pregnancy-checks');
  }, [location.search, plannedScheduleId, recheckMode]);
  const [record, setRecord] = useState<Breeding | null>(null);
  const [form, setForm] = useState<BreedingInput | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [linkedExpenses, setLinkedExpenses] = useState<ExpenseRecord[]>([]);
  const [expenseAmount, setExpenseAmount] = useState('');
  const [expenseLoading, setExpenseLoading] = useState(true);
  const [expenseSaving, setExpenseSaving] = useState(false);
  const [expenseMessage, setExpenseMessage] = useState('');
  const [expenseError, setExpenseError] = useState('');

  useEffect(() => {
    async function load() {
      if (!id) {
        setError('対象の繁殖記録IDがありません。');
        setLoading(false);
        return;
      }

      setLoading(true);
      setRecord(null);setForm(null);
      setError('');
      try {
        const data = await getBreeding(id);
        if(recheckMode && !canRegisterPregnancyRecheck(data)) throw new Error('再鑑定の対象記録を確認できません。繁殖記録を開き直してください。');
        setRecord(data);
        setForm(recheckMode?{...toInput(data),pregnancyCheckDate:'',pregnancyResult:'未鑑定',pregnancyCheckCost:'',recheckExpectedDate:''}:toInput(data));
      } catch (err) {
        setError(err instanceof Error ? err.message : '妊娠鑑定記録を取得できませんでした。');
      } finally {
        setLoading(false);
      }
    }

    load();
  }, [id,recheckMode]);

  // The expense ledger is authoritative: a breeding's legacy cost field must
  // not replace a later edit to the linked expense.
  useEffect(() => {
    if (!record?.id || recheckMode) { setExpenseLoading(false); return; }
    let active = true;
    setExpenseLoading(true);
    setExpenseError('');
    setLinkedExpenses([]);
    setExpenseAmount('');
    void getExpensesList().then(rows => {
      if (!active) return;
      const matching = rows.filter(row => row.sourceType === 'breeding' &&
        String(row.sourceId) === String(record.id) &&
        row.category === '診療費' && row.sourceDetail === pregnancyExpenseDetail(record));
      setLinkedExpenses(matching);
      if (matching.length === 1) setExpenseAmount(matching[0].amount ?? '');
      if (matching.length > 1) setExpenseError('妊娠鑑定の経費が複数あります。重複防止のため、この画面では変更できません。経費管理で確認してください。');
    }).catch(() => {
      if (active) setExpenseError('経費を読み込めませんでした。金額を保存する前に経費管理を確認してください。');
    }).finally(() => { if (active) setExpenseLoading(false); });
    return () => { active = false; };
  }, [record?.id,record?.pregnancyCheckId,recheckMode]);

  async function handleSaveExpense() {
    if (recheckMode || !record?.id || !record.pregnancyCheckDate || expenseLoading || linkedExpenses.length > 1) return;
    const amount = expenseAmount.trim();
    if (amount !== '' && (!/^\d+(?:\.\d+)?$/.test(amount) || !Number.isFinite(Number(amount)))) {
      setExpenseError('金額は0以上の数字で入力してください。未確定なら空欄のまま保存できます。');
      return;
    }
    setExpenseSaving(true);
    setExpenseError('');
    setExpenseMessage('');
    try {
      // Re-read before writing so an expense created in another screen is not
      // duplicated. Existing financial data wins over legacy breeding fields.
      const current = (await getExpensesList()).filter(row =>
        row.sourceType === 'breeding' && String(row.sourceId) === String(record.id) &&
        row.category === '診療費' && row.sourceDetail === pregnancyExpenseDetail(record));
      if (current.length > 1) throw new Error('同じ妊娠鑑定の経費が複数あります。経費管理で確認してください。');
      const updated = current.length === 1
        ? await updateExpense(current[0].id, {
            paymentDate: current[0].paymentDate, category: current[0].category,
            description: current[0].description, vendor: current[0].vendor,
            amount, paymentMethod: current[0].paymentMethod, target: current[0].target,
            animalType: current[0].animalType, animalId: current[0].animalId,
            animalEarTag: current[0].animalEarTag, animalName: current[0].animalName,
            sourceType: current[0].sourceType, sourceId: current[0].sourceId,
            sourceDetail: current[0].sourceDetail,
            sourceSupplyMovementId: current[0].sourceSupplyMovementId,
            sourceSupplyPurchaseReference: current[0].sourceSupplyPurchaseReference,
            expenseCategoryMasterId: current[0].expenseCategoryMasterId,
            vendorMasterId: current[0].vendorMasterId, memo: current[0].memo,
          })
        : await upsertExpenseBySource({
            paymentDate: record.pregnancyCheckDate,
            category: '診療費', description: record.pregnancyCheckId?'再鑑定（診療費）':'妊娠鑑定（診療費）', vendor: '',
            amount, paymentMethod: '', target: [record.cowEarTag, record.cowName].filter(Boolean).join(' '),
            animalType: 'cattle', animalEarTag: record.cowEarTag,
            animalName: record.cowName, sourceType: 'breeding',
            sourceId: String(record.id), sourceDetail: pregnancyExpenseDetail(record),
            memo: '妊娠鑑定の編集画面から登録',
          });
      setLinkedExpenses([updated]);
      setExpenseAmount(updated.amount ?? '');
      setExpenseMessage('妊娠鑑定費を経費管理に保存しました。');
    } catch (err) {
      setExpenseError(err instanceof Error ? err.message : '妊娠鑑定費を保存できませんでした。');
    } finally {
      setExpenseSaving(false);
    }
  }

  const selectedResult = form?.pregnancyResult || '未鑑定';
  const help = useMemo(() => resultHelp(selectedResult), [selectedResult]);
  const hasPregnancyCheck = Boolean(
    form?.pregnancyCheckExpectedDate ||
    form?.pregnancyCheckDate ||
    (form?.pregnancyResult && form.pregnancyResult !== '未鑑定') ||
    form?.recheckExpectedDate
  );

  function update<K extends keyof BreedingInput>(key: K, nextValue: BreedingInput[K]) {
    setForm((prev) => (prev ? { ...prev, [key]: nextValue } : prev));
  }

  function quickResult(result: string) {
    setForm((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        pregnancyResult: result,
        pregnancyCheckDate: result === '未鑑定' ? prev.pregnancyCheckDate : (prev.pregnancyCheckDate || todayText()),
        recheckExpectedDate: result === '再鑑定予定' ? prev.recheckExpectedDate : '',
      };
    });
    setError('');
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form || !id || (plannedScheduleId && String(record?.id) !== id)) return;

    if (form.pregnancyResult !== '未鑑定' && !form.pregnancyCheckDate) {
      setError('妊娠鑑定の実施日を入力してください。');
      return;
    }
    if (form.pregnancyResult === '再鑑定予定' && !form.recheckExpectedDate) {
      setError('再鑑定予定日を入力してください。');
      return;
    }
    if (form.pregnancyCheckCost?.trim()) {
      const amount = Number(form.pregnancyCheckCost);
      if (!Number.isFinite(amount) || amount < 0) {
        setError('妊娠鑑定費は0以上の数字で入力してください。');
        return;
      }
    }

    setSaving(true);
    setMessage('');
    setError('');
    try {
      if (plannedScheduleId || recheckMode) await getBreedingList({requireCloudSync:true});
      const latest=plannedScheduleId||recheckMode?await getBreeding(id):record;
      const pregnancyScheduleId = plannedScheduleId && latest
        ? await verifyPlannedBreedingRecord(plannedScheduleId, 'pregnancy', latest, record?.updatedAt) : '';
      if(plannedScheduleId && latest && canRegisterPregnancyRecheck(latest) && !recheckMode)
        throw new Error('再鑑定は専用の登録画面から登録してください。');
      if(recheckMode && (!latest || latest.updatedAt!==record?.updatedAt || !canRegisterPregnancyRecheck(latest)))
        throw new Error('前回の鑑定が変更されています。開き直してください。');
      if (pregnancyScheduleId && (form.pregnancyResult === '未鑑定' || !form.pregnancyCheckDate)) {
        throw new Error('鑑定結果と実施日を入力してください。');
      }
      if(recheckMode && latest) {
        const checkId='recheck-'+(typeof globalThis.crypto?.randomUUID==='function'?globalThis.crypto.randomUUID():Date.now().toString(36)+'-'+Math.random().toString(36).slice(2));
        const patch=appendPregnancyRecheck(latest,form,checkId,todayText(),pregnancyScheduleId);
        await updateBreeding(id,{...form,...patch},latest.updatedAt);
      } else {
        await updateBreeding(id, { ...form, ...(pregnancyScheduleId ? {pregnancyScheduleId} : {}) });
      }
      setMessage('妊娠鑑定を更新しました。');
      setTimeout(() => navigate(returnTo), 700);
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新できませんでした。');
    } finally {
      setSaving(false);
    }
  }

  async function handleCancelPregnancyCheck() {
    if (!form || !id || recheckMode) return;
    if (!window.confirm('この妊娠鑑定を取消しますか？\n種付・移植など元の繁殖記録は残ります。')) return;

    const previous=restorePreviousPregnancyCheck(record||{});
    const cancelled: BreedingInput = previous ? {...form,...previous} : {
      ...form,
      pregnancyCheckExpectedDate: '',
      pregnancyCheckDate: '',
      pregnancyCheckCost: '',
      pregnancyResult: '未鑑定',
      recheckExpectedDate: '',
      pregnancyScheduleId:'',
    };

    setSaving(true);
    setMessage('');
    setError('');
    try {
      if(previous) await updateBreeding(id,cancelled,record?.updatedAt);
      else await updateBreeding(id,cancelled);
      setForm(cancelled);
      setMessage(previous?'今回の再鑑定を取消し、前回の鑑定を復元しました。経費は経費管理で確認してください。':'妊娠鑑定を取消しました。種付・移植の記録は残っています。');
      setTimeout(() => navigate(returnTo), 700);
    } catch (err) {
      setError(err instanceof Error ? err.message : '妊娠鑑定を取消できませんでした。');
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <Typography>妊娠鑑定記録を読み込み中...</Typography>;

  if (error && !form) {
    return (
      <Stack spacing={2}>
        <Alert severity="warning">{error}</Alert>
        <Button component={RouterLink} to="/pregnancy-checks" variant="outlined">妊娠鑑定一覧へ戻る</Button>
      </Stack>
    );
  }

  if (!form || !record) {
    return (
      <Stack spacing={2}>
        <Alert severity="warning">妊娠鑑定記録が見つかりません。</Alert>
        <Button component={RouterLink} to="/pregnancy-checks" variant="outlined">妊娠鑑定一覧へ戻る</Button>
      </Stack>
    );
  }

  return (
    <Stack spacing={2}>
      <Typography variant="h5" fontWeight={800}>{recheckMode?'再鑑定を登録':'妊娠鑑定を編集'}</Typography>
      <Alert severity="info">結果を選ぶと、妊娠鑑定実施日に今日の日付を自動入力します。必要なら日付を変更してから保存してください。</Alert>

      {message && <Alert severity="success">{message}</Alert>}
      {error && <Alert severity="warning">{error}</Alert>}

      <Card>
        <CardContent>
          <Stack spacing={1}>
            <Typography variant="h6" fontWeight={800}>対象記録</Typography>
            <Grid container spacing={2}>
              <Grid item xs={12} md={4}><Typography color="text.secondary">母牛・受卵牛</Typography><Typography fontWeight={800}>{value(record.cowEarTag)} {value(record.cowName)}</Typography></Grid>
              <Grid item xs={12} md={4}><Typography color="text.secondary">繁殖区分</Typography><Typography fontWeight={800}>{breedingType(record)}</Typography></Grid>
              <Grid item xs={12} md={4}><Typography color="text.secondary">実施日</Typography><Typography fontWeight={800}>{value(serviceDate(record))}</Typography></Grid>
              <Grid item xs={12} md={4}><Typography color="text.secondary">妊娠鑑定予定日</Typography><Typography fontWeight={800}>{value(form.pregnancyCheckExpectedDate)}</Typography></Grid>
              <Grid item xs={12} md={4}><Typography color="text.secondary">分娩予定日</Typography><Typography fontWeight={800}>{value(record.expectedCalvingDate)}</Typography></Grid>
              <Grid item xs={12} md={4}><Typography color="text.secondary">種雄牛</Typography><Typography fontWeight={800}>{value(sireName(record))}</Typography></Grid>
            </Grid>
          </Stack>
        </CardContent>
      </Card>

      {(pregnancyHistory(record).length>0||recheckMode)&&<Card variant="outlined"><CardContent><Stack spacing={.75}>
        <Typography fontWeight={800}>過去の妊娠鑑定</Typography>
        {pregnancyHistory(record).map(check=><Typography key={check.id||'initial'}>{check.date}　{check.result}</Typography>)}
        {recheckMode&&<Typography>{record.pregnancyCheckDate}　{record.pregnancyResult}（前回）</Typography>}
      </Stack></CardContent></Card>}
      {!recheckMode&&!plannedScheduleId&&canRegisterPregnancyRecheck(record)&&<Button component={RouterLink} to={`/pregnancy-checks/${id}/edit?recheck=1&returnTo=${encodeURIComponent(returnTo)}`} variant="contained">再鑑定を登録</Button>}
      <Card>
        <CardContent>
          <Box component="form"  onSubmit={handleSubmit}>
            <Stack spacing={3}>
              <Typography variant="h6" fontWeight={800}>鑑定結果</Typography>

              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                <Button type="button" variant={selectedResult === '受胎' ? 'contained' : 'outlined'} onClick={() => quickResult('受胎')}>受胎</Button>
                <Button type="button" variant={selectedResult === '空胎' ? 'contained' : 'outlined'} onClick={() => quickResult('空胎')}>空胎</Button>
                <Button type="button" variant={selectedResult === '再鑑定予定' ? 'contained' : 'outlined'} onClick={() => quickResult('再鑑定予定')}>再鑑定予定</Button>
                <Button type="button" variant={selectedResult === '流産・胎子喪失' ? 'contained' : 'outlined'} onClick={() => quickResult('流産・胎子喪失')}>流産・胎子喪失</Button>
              </Stack>

              <Alert severity="info">{help}</Alert>

              <Grid container spacing={2}>
                <Grid item xs={12} md={4}>
                  <Stack spacing={1}>
                    <TextField
                      label="妊娠鑑定実施日"
                      type="date"
                      fullWidth
                      required={selectedResult !== '未鑑定'}
                      helperText="結果を選ぶと今日の日付が入ります。実際の鑑定日が違う場合だけ変更してください。"
                      InputLabelProps={{ shrink: true }}
                      value={form.pregnancyCheckDate || ''}
                      onChange={(e) => update('pregnancyCheckDate', e.target.value)}
                    />
                    {form.pregnancyCheckDate && (
                      <Button
                        type="button"
                        variant="outlined"
                        color="error"
                        onClick={() => update('pregnancyCheckDate', '')}
                      >
                        実施日を空欄に戻す
                      </Button>
                    )}
                  </Stack>
                </Grid>
                <Grid item xs={12} md={4}>
                  <TextField
                    label="妊娠鑑定結果"
                    select
                    fullWidth
                    value={selectedResult}
                    onChange={(e) => quickResult(e.target.value)}
                  >
                    {pregnancyResults.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}
                  </TextField>
                </Grid>
                {!recheckMode&&<Grid item xs={12} md={4}>
                  <Stack spacing={1}>
                    <TextField
                      label="妊娠鑑定費（円）"
                      type="number"
                      fullWidth
                      inputProps={{ min: 0, step: 1 }}
                      placeholder="未確定の場合は空欄"
                      value={expenseAmount}
                      disabled={expenseLoading || expenseSaving || !record.pregnancyCheckDate || linkedExpenses.length > 1 || Boolean(expenseError && expenseError.includes('読み込めません'))}
                      onChange={e => { setExpenseAmount(e.target.value); setExpenseMessage(''); }}
                    />
                    {expenseLoading && <Typography variant="body2">経費記録を確認中...</Typography>}
                    {!record.pregnancyCheckDate && <Typography variant="body2" color="text.secondary">先に妊娠鑑定結果と実施日を保存してください。</Typography>}
                    {expenseError && <Alert severity="warning">{expenseError}</Alert>}
                    {expenseMessage && <Alert severity="success">{expenseMessage}</Alert>}
                    <Button type="button" variant="outlined" disabled={expenseLoading || expenseSaving || !record.pregnancyCheckDate || linkedExpenses.length > 1 || Boolean(expenseError && expenseError.includes('読み込めません'))} onClick={handleSaveExpense}>
                      {expenseSaving ? '経費を保存中...' : '妊娠鑑定費を経費に保存'}
                    </Button>
                    <Button component={RouterLink} to="/expenses" size="small" variant="text">経費管理を開く</Button>
                    <Typography variant="caption" color="text.secondary">金額は経費管理の記録だけを更新します。鑑定結果の保存とは別です。</Typography>
                  </Stack>
                </Grid>}
              </Grid>
              {recheckMode&&<Typography color="text.secondary">再鑑定の経費は前回と別の記録になります。鑑定結果の保存後、経費管理で金額を確認できます。</Typography>}

              {selectedResult === '再鑑定予定' && (
                <TextField
                  label="再鑑定予定日"
                  type="date"
                  fullWidth
                  required
                  InputLabelProps={{ shrink: true }}
                  value={form.recheckExpectedDate || ''}
                  onChange={(e) => update('recheckExpectedDate', e.target.value)}
                />
              )}

              <TextField
                label="メモ"
                fullWidth
                multiline
                minRows={4}
                value={form.note || ''}
                onChange={(e) => update('note', e.target.value)}
                placeholder="例：受胎確認済み。 / 空胎。再種付検討。 / 10日後に再鑑定。"
              />

              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                <Button type="submit" variant="contained" disabled={saving}>{saving ? '更新中...' : recheckMode?'再鑑定を保存':'妊娠鑑定を保存'}</Button>
                {hasPregnancyCheck && !plannedScheduleId && !recheckMode && <Button type="button" color="error" variant="outlined" onClick={handleCancelPregnancyCheck} disabled={saving}>妊娠鑑定を取消</Button>}
                <Button component={RouterLink} to={returnTo} variant="outlined">
                  {plannedScheduleId ? '元の画面へ戻る' : returnTo.startsWith('/cattle/') ? '個体カルテへ戻る' : '妊娠鑑定一覧へ戻る'}
                </Button>
                <Button component={RouterLink} to="/breedings" variant="outlined">繁殖管理へ戻る</Button>
              </Stack>
            </Stack>
          </Box>
        </CardContent>
      </Card>
    </Stack>
  );
}

export default PregnancyCheckEdit;
