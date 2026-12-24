import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Alert,
  Button,
  Card,
  CardContent,
  Grid,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { InseminatorSearchField } from '../components/InseminatorSearchField';
import { PartnerSearchField } from '../components/PartnerSearchField';
import { SireSearchField } from '../components/SireSearchField';
import { getBreeding, getBreedingList, updateBreeding } from '../services/breedingApi';
import { getSupplyBatches, getSupplyMovements, type SupplyBatch } from '../services/supplyInventoryApi';
import { getFarmSettings } from '../services/settingsApi';
import { plannedExecutionReturnTo, verifyPlannedBreedingRecord } from '../services/plannedCattleExecution';
import { completeSchedules } from '../services/scheduleApi';
import type { BreedingInput } from '../types/breeding';
import {
  calculateExpectedCalvingDate,
  calculateNextHeatExpectedDate,
  calculatePregnancyCheckExpectedDate,
} from '../utils/breeding';

type Props = {
  kind: 'insemination' | 'transfer';
};

export function BreedingExecutionForm({ kind }: Props) {
  const navigate = useNavigate();
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const plannedScheduleId = searchParams.get('plannedScheduleId') || '';
  const requestedReturnTo = searchParams.get('returnTo') || '';
  const returnTo = plannedExecutionReturnTo(requestedReturnTo, '/breedings');

  const [loadedId, setLoadedId] = useState('');
  const [originalUpdatedAt, setOriginalUpdatedAt] = useState<string>();
  const [form, setForm] = useState<BreedingInput | null>(null);
  const [cycleDays, setCycleDays] = useState(21);
  const [saving, setSaving] = useState(false);
  const [embryoBatches, setEmbryoBatches] = useState<SupplyBatch[]>([]);
  useEffect(() => { void getSupplyMovements().then(rows => setEmbryoBatches(getSupplyBatches(rows, '受精卵'))).catch(() => setEmbryoBatches([])); }, []);

  useEffect(() => {
    async function load() {
      if (!id) return;
      const [breeding, settings] = await Promise.all([getBreeding(id), getFarmSettings()]);
      setLoadedId(String(id));
      setOriginalUpdatedAt(breeding.updatedAt);
      setCycleDays(settings.estrousCycleDays || 21);
      setForm({
        ...breeding,
        breedingMethod: kind === 'insemination' ? '種付' : '受精卵移植',
        transferDate:
          kind === 'transfer'
            ? breeding.transferDate || (plannedScheduleId ? '' : breeding.transferPlannedDate) || ''
            : breeding.transferDate,
      });
    }
    load();
  }, [id, kind, plannedScheduleId]);

  const setValue = (key: keyof BreedingInput, value: string) => {
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const handleSave = async () => {
    if (!id || !form || (plannedScheduleId && loadedId !== String(id))) return;
    const actionDate = kind === 'insemination' ? form.inseminationDate : form.transferDate;
    if (!actionDate) {
      alert(kind === 'insemination' ? '種付・授精日を入力してください' : '移植実施日を入力してください');
      return;
    }

    const costFields = kind === 'insemination'
      ? [['人工授精・種付費', form.inseminationCost] as const]
      : [
          ['受精卵代', form.embryoCost] as const,
          ['移植料', form.transferProcedureCost] as const,
          ['その他ET費', form.transferOtherCost] as const,
        ];
    for (const [label, costText] of costFields) {
      if (!costText?.trim()) continue;
      const amount = Number(costText);
      if (!Number.isFinite(amount) || amount < 0) {
        alert(`${label}は0以上の数字で入力してください`);
        return;
      }
    }

    setSaving(true);
    try {
      const scheduleBaseDate = kind === 'transfer' ? (form.heatDate || actionDate) : actionDate;
      const nextHeatExpectedDate = calculateNextHeatExpectedDate(scheduleBaseDate, cycleDays);
      const pregnancyCheckExpectedDate = calculatePregnancyCheckExpectedDate(scheduleBaseDate, cycleDays);
      const expectedCalvingDate = calculateExpectedCalvingDate(scheduleBaseDate);

      if (kind === 'transfer' && form.embryoSource === 'farm_stock' && Number(form.embryoCost || 0) > 0) {
        alert('農場在庫から使用した受精卵代は購入時に経費登録します。受精卵代を0円にして二重計上を防いでください。'); return;
      }
      if (kind === 'transfer' && !form.embryoSource) { alert('受精卵の使用元を選んでください'); return; }
      if (kind === 'transfer' && form.embryoSource === 'farm_stock' && !form.embryoInventoryBatchKey) { alert('使用する受精卵在庫を選んでください'); return; }
      if (plannedScheduleId) await getBreedingList({requireCloudSync:true});
      const linkedReference = plannedScheduleId ? await verifyPlannedBreedingRecord(plannedScheduleId,
        kind === 'insemination' ? 'ai' : 'et', await getBreeding(id), originalUpdatedAt) : '';
      // Keep the operation links independent of synchronization-program links.
      await updateBreeding(id, {
        ...form,
        ...(linkedReference ? (kind === 'insemination' ? {inseminationScheduleId:linkedReference} : {transferScheduleId:linkedReference}) : {}),
        breedingMethod: kind === 'insemination' ? '種付' : '受精卵移植',
        breedingStatus: kind === 'insemination' ? '種付実施' : '移植実施',
        nextHeatExpectedDate,
        pregnancyCheckExpectedDate,
        expectedCalvingDate,
      });
      if (kind === 'transfer' && form.sourceScheduleId && (!plannedScheduleId || String(form.sourceScheduleId) !== plannedScheduleId)) {
        await completeSchedules([form.sourceScheduleId]);
      }
      navigate(returnTo);
    } catch (error) {
      alert(
        error instanceof Error
          ? error.message
          : kind === 'insemination'
            ? '種付を保存できませんでした。'
            : '受精卵移植を保存できませんでした。'
      );
    } finally {
      setSaving(false);
    }
  };

  if (!form) return <Typography>読み込み中...</Typography>;

  const title = kind === 'insemination' ? '種付を実施' : '受精卵移植を実施';
  const saveLabel = kind === 'insemination' ? '種付を保存' : '受精卵移植を保存';

  return (
    <Stack spacing={1.25}>
      <Typography variant="h5" fontWeight={800}>{title}</Typography>
      <Alert severity="info" sx={{ py: 0.5 }}>
        {kind === 'insemination'
          ? '対象牛と発情日を引き継いでいます。ここでは種付・授精の実施内容を登録します。'
          : 'ET予定の対象牛・発情確認日・移植予定日を引き継いでいます。実際の移植日と受精卵情報を確認して保存してください。'}
      </Alert>

      <Card>
        <CardContent>
          <Stack spacing={1.5}>
            <Card variant="outlined">
              <CardContent sx={{ py: 1, '&:last-child': { pb: 1 } }}>
                <Grid container spacing={1} alignItems="center">
                  <Grid item xs={12} sm={3}><Typography fontWeight={900}>対象牛</Typography></Grid>
                  <Grid item xs={7} sm={5}><Typography variant="h6" fontWeight={900}>{form.cowName}</Typography></Grid>
                  <Grid item xs={5} sm={4}><Typography color="text.secondary">耳標番号：{form.cowEarTag}</Typography></Grid>
                  <Grid item xs={12} sm={3}><Typography fontWeight={700}>発情日</Typography></Grid>
                  <Grid item xs={12} sm={9}><Typography>{form.heatDate || '未入力'}</Typography></Grid>
                  {kind === 'transfer' && (
                    <>
                      <Grid item xs={12} sm={3}><Typography fontWeight={700}>移植予定日</Typography></Grid>
                      <Grid item xs={12} sm={9}><Typography>{form.transferPlannedDate || '未入力'}</Typography></Grid>
                    </>
                  )}
                </Grid>
              </CardContent>
            </Card>

            {kind === 'insemination' ? (
              <>
                <Typography variant="h6" fontWeight={800}>種付内容</Typography>
                <Grid container spacing={1.25}>
                  <Grid item xs={12} sm={4}>
                    <TextField
                      label="種付・授精日"
                      type="date"
                      value={form.inseminationDate}
                      onChange={(event) => setValue('inseminationDate', event.target.value)}
                      InputLabelProps={{ shrink: true }}
                      required
                      fullWidth
                    />
                  </Grid>
                  <Grid item xs={12} sm={4}>
                    <SireSearchField
                      value={form.bullName}
                      masterId={form.bullMasterId}
                      onChange={(name, masterId) => setForm((prev) => prev ? { ...prev, bullName: name, bullMasterId: masterId } : prev)}
                      label="種雄牛"
                    />
                  </Grid>
                  <Grid item xs={12} sm={4}>
                    <InseminatorSearchField
                      value={form.inseminatorName}
                      masterId={form.inseminatorMasterId}
                      onChange={(name, masterId) => setForm((prev) => prev ? { ...prev, inseminatorName: name, inseminatorMasterId: masterId } : prev)}
                    />
                  </Grid>
                  <Grid item xs={12} sm={4}>
                    <TextField
                      label="人工授精・種付費（円）"
                      type="number"
                      value={form.inseminationCost || ''}
                      onChange={(event) => setValue('inseminationCost', event.target.value)}
                      inputProps={{ min: 0, step: 1 }}
                      helperText="個体の繁殖費として経費管理へ反映します。"
                      fullWidth
                    />
                  </Grid>
                </Grid>
              </>
            ) : (
              <>
                <Typography variant="h6" fontWeight={800}>受精卵移植内容</Typography>
                <Grid container spacing={1.25}>
                  <Grid item xs={12} sm={6}>
                    <TextField
                      label="移植実施日"
                      type="date"
                      value={form.transferDate}
                      onChange={(event) => setValue('transferDate', event.target.value)}
                      InputLabelProps={{ shrink: true }}
                      required
                      fullWidth
                      helperText="移植予定日を初期表示します。実際の実施日に修正できます。"
                    />
                  </Grid>
                  <Grid item xs={12}>
                    <TextField select label="受精卵の使用元" value={form.embryoSource || ''} onChange={e => setForm(prev => prev ? { ...prev, embryoSource: e.target.value as BreedingInput['embryoSource'], embryoInventoryBatchKey: undefined } : prev)} fullWidth>
                      <MenuItem value="">選択してください</MenuItem>
                      <MenuItem value="farm_stock">農場在庫から使用</MenuItem>
                      <MenuItem value="external">外部持ち込み</MenuItem>
                    </TextField>
                  </Grid>
                  {form.embryoSource === 'farm_stock' && <Grid item xs={12}>
                    <TextField select label="使用する受精卵在庫" value={form.embryoInventoryBatchKey || ''} onChange={e => { const batch = embryoBatches.find(row => row.key === e.target.value); setForm(prev => prev ? { ...prev, embryoInventoryBatchKey: e.target.value, embryoNumber: batch?.lotNumber || prev.embryoNumber } : prev); }} fullWidth>
                      <MenuItem value="">在庫を選択</MenuItem>
                      {embryoBatches.filter(row => row.balance > 0 || row.key === form.embryoInventoryBatchKey).map(row => <MenuItem key={row.key} value={row.key}>{row.lotNumber}／{row.itemName}（残り{row.balance}個）</MenuItem>)}
                    </TextField>
                  </Grid>}
                  <Grid item xs={12} sm={6}>
                    <TextField
                      label="受精卵番号・管理番号"
                      value={form.embryoNumber}
                      onChange={(event) => setValue('embryoNumber', event.target.value)}
                      fullWidth
                    />
                  </Grid>
                  <Grid item xs={12} sm={4}>
                    <TextField
                      label="受精卵代（円）"
                      type="number"
                      value={form.embryoCost || ''}
                      onChange={(event) => setValue('embryoCost', event.target.value)}
                      inputProps={{ min: 0, step: 1 }}
                      fullWidth
                    />
                  </Grid>
                  <Grid item xs={12} sm={4}>
                    <TextField
                      label="移植料（円）"
                      type="number"
                      value={form.transferProcedureCost || ''}
                      onChange={(event) => setValue('transferProcedureCost', event.target.value)}
                      inputProps={{ min: 0, step: 1 }}
                      fullWidth
                    />
                  </Grid>
                  <Grid item xs={12} sm={4}>
                    <TextField
                      label="その他ET費（円）"
                      type="number"
                      value={form.transferOtherCost || ''}
                      onChange={(event) => setValue('transferOtherCost', event.target.value)}
                      inputProps={{ min: 0, step: 1 }}
                      fullWidth
                    />
                  </Grid>
                  <Grid item xs={12}>
                    <Alert severity="info" sx={{ py: 0.25 }}>
                      ET費合計：{Math.round(Number(form.embryoCost || 0) + Number(form.transferProcedureCost || 0) + Number(form.transferOtherCost || 0)).toLocaleString()}円
                    </Alert>
                  </Grid>
                  <Grid item xs={12} sm={4}>
                    <TextField
                      label="採卵日"
                      type="date"
                      value={form.collectionDate}
                      onChange={(event) => setValue('collectionDate', event.target.value)}
                      InputLabelProps={{ shrink: true }}
                      fullWidth
                    />
                  </Grid>
                  <Grid item xs={12} sm={4}>
                    <TextField
                      label="受精卵区分"
                      select
                      value={form.embryoType}
                      onChange={(event) => setValue('embryoType', event.target.value)}
                      fullWidth
                    >
                      <MenuItem value="未選択">未選択</MenuItem>
                      <MenuItem value="新鮮卵">新鮮卵</MenuItem>
                      <MenuItem value="凍結卵">凍結卵</MenuItem>
                    </TextField>
                  </Grid>
                  <Grid item xs={12} sm={4}>
                    <TextField
                      label="受精卵ランク・品質"
                      value={form.embryoGrade}
                      onChange={(event) => setValue('embryoGrade', event.target.value)}
                      fullWidth
                    />
                  </Grid>
                  <Grid item xs={12} sm={6}>
                    <TextField
                      label="供卵牛名（遺伝的母牛）"
                      value={form.donorCowName}
                      onChange={(event) => setValue('donorCowName', event.target.value)}
                      fullWidth
                    />
                  </Grid>
                  <Grid item xs={12} sm={6}>
                    <TextField
                      label="供卵牛耳標番号"
                      value={form.donorCowEarTag}
                      onChange={(event) => setValue('donorCowEarTag', event.target.value)}
                      fullWidth
                    />
                  </Grid>
                  <Grid item xs={12} sm={6}>
                    <SireSearchField
                      value={form.embryoSireName}
                      masterId={form.embryoSireMasterId}
                      onChange={(name, masterId) => setForm((prev) => prev ? { ...prev, embryoSireName: name, embryoSireMasterId: masterId } : prev)}
                      label="受精卵の父牛"
                    />
                  </Grid>
                  <Grid item xs={12} sm={6}>
                    <TextField
                      label="ストロー番号"
                      value={form.strawNumber}
                      onChange={(event) => setValue('strawNumber', event.target.value)}
                      fullWidth
                    />
                  </Grid>
                  <Grid item xs={12} sm={6}>
                    <PartnerSearchField
                      label="購入先・所有者"
                      value={form.supplierName}
                      masterId={form.supplierMasterId}
                      onChange={(name, masterId) => setForm((prev) => prev ? { ...prev, supplierName: name, supplierMasterId: masterId } : prev)}
                    />
                  </Grid>
                  <Grid item xs={12} sm={6}>
                    <InseminatorSearchField
                      label="移植担当者"
                      value={form.transferTechnician}
                      masterId={form.transferTechnicianMasterId}
                      onChange={(name, masterId) => setForm((prev) => prev ? { ...prev, transferTechnician: name, transferTechnicianMasterId: masterId } : prev)}
                    />
                  </Grid>
                </Grid>
              </>
            )}

            <TextField
              label="メモ"
              value={form.note}
              onChange={(event) => setValue('note', event.target.value)}
              multiline
              minRows={2}
              fullWidth
            />

            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
              <Button variant="contained" size="large" onClick={handleSave} disabled={saving} fullWidth>
                {saving ? '保存中...' : saveLabel}
              </Button>
              <Button variant="outlined" size="large" onClick={() => navigate(returnTo)} fullWidth>
                戻る
              </Button>
            </Stack>
          </Stack>
        </CardContent>
      </Card>
    </Stack>
  );
}
