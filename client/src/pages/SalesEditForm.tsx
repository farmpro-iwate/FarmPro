import { FormEvent, useEffect, useState } from 'react';
import { Link as RouterLink, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Alert, Button, Card, CardContent, Grid, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { loadPlannedExecution, plannedExecutionReturnTo, possibleSaleConflict, saleExecutionCandidate, matchesPlannedRecord } from '../services/plannedCattleExecution';
import { getSalesList, emptySaleInput, getSale, recordToInput, SaleInput, SaleStatus, TargetType, updateSale } from '../services/salesApi';
import { getCalfList, markCalfSold, resetCalfSoldStatus } from '../services/calfApi';
import { clearSaleCostSnapshot, refreshSaleProfitFromFixedCost } from '../services/saleCostSnapshot';
import { PartnerSearchField } from '../components/PartnerSearchField';
import { matchesCalfSaleIdentity } from '../services/soldCalfClassificationGuard';

const targetTypes: TargetType[] = ['子牛', '成牛', 'その他'];
const statuses: SaleStatus[] = ['出荷予定', '出荷済み', '販売済み', '取消'];

async function resolveCalfId(input: SaleInput) {
  if (input.targetType !== '子牛') return '';
  const calves = await getCalfList();
  const matches = calves.filter(calf => matchesCalfSaleIdentity(calf, input));
  return matches.length === 1 ? String(matches[0].id) : '';
}

export function SalesEditForm() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const soldHistoryEdit = searchParams.get('source') === 'sold-history';
  const plannedScheduleId = soldHistoryEdit ? '' : searchParams.get('plannedScheduleId') || '';
  const returnPath = plannedScheduleId ? plannedExecutionReturnTo(searchParams.get('returnTo') || '', '/sales') : soldHistoryEdit ? '/calves?state=sold' : '/sales';
  const [loadFailed, setLoadFailed] = useState(false);
  const [form, setForm] = useState<SaleInput>(emptySaleInput);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!id) {
      setError('編集する記録IDがありません。');
      setLoading(false);
      return;
    }

    getSale(id)
      .then((record) => {
        if (soldHistoryEdit && (record.status !== '販売済み' || record.targetType !== '子牛')) {
          throw new Error('販売済み子牛の記録ではありません。販売一覧から確認してください。');
        }
        setLoadFailed(false);
        setForm({ ...recordToInput(record), ...(plannedScheduleId && record.status==='出荷予定' ? {status:'出荷済み' as const} : {}) });
        setError('');
      })
      .catch((err) => {
        setLoadFailed(true);
        setError(err instanceof Error ? err.message : '出荷・販売記録を取得できませんでした。');
      })
      .finally(() => setLoading(false));
  }, [id, soldHistoryEdit, plannedScheduleId]);

  function update<K extends keyof SaleInput>(key: K, value: SaleInput[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (loadFailed || saving) return;
    setError('');

    if (!id) {
      setError('編集する記録IDがありません。');
      return;
    }

    if (!form.targetNumber.trim() && !form.targetName.trim()) {
      setError('対象番号または対象名を入力してください。');
      return;
    }

    if (form.status === '出荷済み' && !form.shippingDate) {
      setError('出荷済みにする場合は、出荷日を入力してください。');
      return;
    }

    if (form.status === '販売済み' && !form.saleDate) {
      setError('販売済みにする場合は、販売日を入力してください。');
      return;
    }

    setSaving(true);
    try {
      // History corrections do not change any calf lifecycle or resolve a stale numeric calf ID.
      let resolvedCalfId = soldHistoryEdit || plannedScheduleId ? '' : await resolveCalfId(form);
      if (form.targetType === '子牛' && form.status === '取消' && !resolvedCalfId) {
        throw new Error('販売取消の対象子牛を特定できません。対象番号・生年月日などを確認してください。');
      }

      let sourceScheduleId = '';
      if (plannedScheduleId) {
        const context = await loadPlannedExecution(plannedScheduleId,'shipping');
        const conflicts=(await getSalesList({requireCloudSync:true})).filter(row=>possibleSaleConflict(context,row));
        if (conflicts.length!==1 || conflicts[0].id!==id ||
            !saleExecutionCandidate(context,conflicts[0]) || !matchesPlannedRecord(context,form)) {
          throw new Error('対象または出荷記録が変更されました。予定を開き直してください。');
        }
        if (!['出荷済み','販売済み'].includes(form.status) || !form.shippingDate) throw new Error('出荷の実施日と状態を確認してください。');
        sourceScheduleId=context.reference;
        resolvedCalfId=context.target.kind==='calf'?String(context.target.animal.id):'';
      }
      const linkedForm = sourceScheduleId ? {...form,sourceScheduleId} : form;
      const formToSave = resolvedCalfId
        ? { ...linkedForm, calfId: resolvedCalfId }
        : linkedForm;

      if (soldHistoryEdit) await updateSale(id, formToSave, { preserveSoldCalfStatus: true });
      else await updateSale(id, formToSave);

      if (formToSave.status === '販売済み') {
        await refreshSaleProfitFromFixedCost(id);
      } else {
        await clearSaleCostSnapshot(id);
      }

      if (formToSave.targetType === '子牛' && resolvedCalfId) {
        if (formToSave.status === '販売済み') {
          await markCalfSold(resolvedCalfId);
        } else if (formToSave.status === '取消') {
          await resetCalfSoldStatus(resolvedCalfId);
        }
      }
      navigate(returnPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新に失敗しました。');
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <Typography>読み込み中...</Typography>;

  return (
    <Stack spacing={2}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ xs: 'stretch', sm: 'center' }}>
        <Typography variant="h5" fontWeight={800} sx={{ flexGrow: 1 }}>出荷・販売 編集</Typography>
        <Button component={RouterLink} to={returnPath} variant="outlined" sx={{ width: { xs: '100%', sm: 'auto' } }}>{plannedScheduleId ? '元の画面へ戻る' : '一覧へ戻る'}</Button>
      </Stack>

      <Alert severity="info">登録済みの出荷・販売記録を編集できます。更新後は一覧へ戻ります。</Alert>
      {soldHistoryEdit && <Alert severity="info">販売済みの状態を維持して販売記録を訂正します。子牛台帳の状態は変更しません。</Alert>}
      {error && <Alert severity="error">{error}</Alert>}

      <Card>
        <CardContent>
          <Stack component="form" spacing={2} onSubmit={handleSubmit}>
            <Typography variant="h6" fontWeight={800}>対象情報</Typography>
            <Grid container spacing={2}>
              <Grid item xs={12} sm={4}>
                <TextField select disabled={soldHistoryEdit || Boolean(plannedScheduleId)} label="区分" value={form.targetType} onChange={(e) => update('targetType', e.target.value as TargetType)} fullWidth>
                  {targetTypes.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}
                </TextField>
              </Grid>
              <Grid item xs={12} sm={4}><TextField disabled={Boolean(plannedScheduleId)} label="対象番号" value={form.targetNumber} onChange={(e) => update('targetNumber', e.target.value)} fullWidth /></Grid>
              <Grid item xs={12} sm={4}><TextField disabled={Boolean(plannedScheduleId)} label="対象名" value={form.targetName} onChange={(e) => update('targetName', e.target.value)} fullWidth /></Grid>
              <Grid item xs={12} sm={4}><TextField label="性別" select value={form.sex} onChange={(e) => update('sex', e.target.value)} fullWidth><MenuItem value="雌">♀</MenuItem><MenuItem value="雄">♂</MenuItem><MenuItem value="去勢">♂去</MenuItem><MenuItem value="不明">－</MenuItem></TextField></Grid>
              <Grid item xs={12} sm={4}><TextField disabled={Boolean(plannedScheduleId)} label="生年月日" type="date" value={form.birthday} onChange={(e) => update('birthday', e.target.value)} fullWidth InputLabelProps={{ shrink: true }} /></Grid>
              <Grid item xs={12} sm={4}><TextField label="母牛" value={form.motherName} onChange={(e) => update('motherName', e.target.value)} fullWidth /></Grid>
            </Grid>

            <Typography variant="h6" fontWeight={800}>出荷・販売情報</Typography>
            <Grid container spacing={2}>
              <Grid item xs={12} sm={4}><TextField label="出荷予定日" type="date" value={form.shippingPlanDate} onChange={(e) => update('shippingPlanDate', e.target.value)} fullWidth InputLabelProps={{ shrink: true }} /></Grid>
              <Grid item xs={12} sm={4}><TextField label="出荷日" type="date" value={form.shippingDate} onChange={(e) => update('shippingDate', e.target.value)} fullWidth required={form.status === '出荷済み'} InputLabelProps={{ shrink: true }} /></Grid>
              <Grid item xs={12} sm={4}><TextField label="販売日" type="date" value={form.saleDate} onChange={(e) => update('saleDate', e.target.value)} fullWidth required={form.status === '販売済み'} InputLabelProps={{ shrink: true }} /></Grid>
              <Grid item xs={12} sm={6}><PartnerSearchField value={form.buyer} onChange={(value) => update('buyer', value)} /></Grid>
              <Grid item xs={12} sm={6}><TextField label="市場名" value={form.marketName} onChange={(e) => update('marketName', e.target.value)} fullWidth /></Grid>
              <Grid item xs={12} sm={4}><TextField label="販売体重 kg" value={form.saleWeight} onChange={(e) => update('saleWeight', e.target.value)} fullWidth /></Grid>
              <Grid item xs={12} sm={4}><TextField label="販売金額 円" value={form.salePrice} onChange={(e) => update('salePrice', e.target.value)} fullWidth /></Grid>
              <Grid item xs={12} sm={4}><TextField select disabled={soldHistoryEdit} label="状態" value={form.status} onChange={(e) => update('status', e.target.value as SaleStatus)} fullWidth>{statuses.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}</TextField></Grid>
              <Grid item xs={12}><TextField label="販売理由" value={form.reason} onChange={(e) => update('reason', e.target.value)} fullWidth /></Grid>
              <Grid item xs={12}><TextField label="メモ" value={form.memo} onChange={(e) => update('memo', e.target.value)} fullWidth multiline minRows={3} /></Grid>
            </Grid>

            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
              <Button type="submit" variant="contained" disabled={saving || loadFailed} fullWidth>{saving ? '更新中...' : '更新する'}</Button>
              <Button component={RouterLink} to={returnPath} variant="outlined" fullWidth>キャンセル</Button>
            </Stack>
          </Stack>
        </CardContent>
      </Card>
    </Stack>
  );
}
