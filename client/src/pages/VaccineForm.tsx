import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams, Link as RouterLink } from 'react-router-dom';
import { Button, Card, CardContent, Grid, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { VaccineInput, type VaccinePaymentMethod } from '../types/vaccine';
import { createVaccine, getVaccine, updateVaccine } from '../services/vaccineApi';
import { daysUntil, judgeVaccineDue } from '../utils/vaccine';
import { CattlePicker } from '../components/CattlePicker';
import { CalfPicker } from '../components/CalfPicker';
import { MedicineSearchField } from '../components/MedicineSearchField';

type Props = { mode: 'create' | 'edit' };

const initialForm: VaccineInput = {
  targetType: '成牛',
  targetNumber: '',
  targetName: '',
  vaccineName: '',
  vaccinationDate: '',
  nextDueDate: '',
  status: '未接種',
  cost: '',
  paymentMethod: '',
  note: ''
};

export function VaccineForm({ mode }: Props) {
  const navigate = useNavigate();
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const initialTargetNumber = mode === 'create' ? searchParams.get('targetNumber') ?? '' : '';
  const initialTargetName = mode === 'create' ? searchParams.get('targetName') ?? '' : '';
  const requestedTargetType = mode === 'create' ? searchParams.get('targetType') ?? '' : '';
  const initialTargetType = requestedTargetType === '子牛' ? '子牛' : '成牛';
  const openedFromAnimal = mode === 'create' && Boolean(initialTargetNumber);
  const [form, setForm] = useState<VaccineInput>(() => ({
    ...initialForm,
    targetType: initialTargetType,
    targetNumber: initialTargetNumber,
    targetName: initialTargetName
  }));
  const [loading, setLoading] = useState(mode === 'edit');

  useEffect(() => {
    if (mode === 'create') {
      setForm({
        ...initialForm,
        targetType: initialTargetType,
        targetNumber: initialTargetNumber,
        targetName: initialTargetName
      });
      return;
    }

    if (mode === 'edit' && id) {
      getVaccine(id).then((data) => {
        setForm({
          targetType: data.targetType,
          targetNumber: data.targetNumber,
          targetName: data.targetName,
          vaccineName: data.vaccineName,
          vaccinationDate: data.vaccinationDate,
          nextDueDate: data.nextDueDate,
          status: data.status,
          cost: data.cost ?? '',
          paymentMethod: data.paymentMethod ?? '',
          note: data.note
        });
      }).finally(() => setLoading(false));
    }
  }, [mode, id, initialTargetType, initialTargetNumber, initialTargetName]);

  const setValue = (key: keyof VaccineInput, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const handleSubmit = async () => {
    if (!form.targetType || !form.targetNumber || !form.targetName || !form.vaccineName) {
      alert('必須項目を入力してください');
      return;
    }

    if (form.cost && (!Number.isFinite(Number(form.cost)) || Number(form.cost) < 0)) {
      alert('費用は0以上の数字で入力してください');
      return;
    }
    if (form.cost && !form.paymentMethod) {
      alert('費用を登録する場合は支払方法を選択してください');
      return;
    }

    if (mode === 'create') await createVaccine(form);
    else if (id) await updateVaccine(id, form);

    navigate('/vaccines');
  };

  if (loading) return <Typography>読み込み中...</Typography>;

  const label = judgeVaccineDue(form.status, form.nextDueDate);

  return (
    <Stack spacing={1.25}>
      <Typography variant="h5" fontWeight={800}>{mode === 'create' ? 'ワクチン記録を新規登録' : 'ワクチン記録を編集'}</Typography>
      <Card>
        <CardContent sx={{ p: { xs: 1.5, sm: 2 }, '&:last-child': { pb: { xs: 1.5, sm: 2 } } }}>
          <Stack spacing={1.5}>
            {openedFromAnimal ? (
              <Card variant="outlined">
                <CardContent sx={{ py: 1.25, px: 1.5, '&:last-child': { pb: 1.25 } }}>
                  <Grid container spacing={1} alignItems="center">
                    <Grid item xs={12} sm={3}><Typography fontWeight={900}>対象個体</Typography></Grid>
                    <Grid item xs={7} sm={5}><Typography variant="h6" fontWeight={900}>{form.targetName}</Typography></Grid>
                    <Grid item xs={5} sm={4}><Typography color="text.secondary">耳標番号：{form.targetNumber}</Typography></Grid>
                  </Grid>
                </CardContent>
              </Card>
            ) : (
              <Grid container spacing={1.25}>
                <Grid item xs={12} sm={6}>
                  <CattlePicker
                    label="登録済み繁殖牛から選択"
                    onSelect={(cattle) => {
                      setForm((prev) => ({
                        ...prev,
                        targetType: '成牛',
                        targetNumber: cattle.earTag,
                        targetName: cattle.name
                      }));
                    }}
                  />
                </Grid>
                <Grid item xs={12} sm={6}>
                  <CalfPicker
                    label="登録済み子牛から選択"
                    onSelect={(calf) => {
                      setForm((prev) => ({
                        ...prev,
                        targetType: '子牛',
                        targetNumber: calf.calfNumber,
                        targetName: calf.name
                      }));
                    }}
                  />
                </Grid>
                <Grid item xs={12} sm={4}>
                  <TextField label="対象区分" select value={form.targetType} onChange={(e) => setValue('targetType', e.target.value)} fullWidth>
                    <MenuItem value="成牛">繁殖牛</MenuItem>
                    <MenuItem value="子牛">子牛</MenuItem>
                  </TextField>
                </Grid>
                <Grid item xs={12} sm={4}><TextField label="対象番号" value={form.targetNumber} onChange={(e) => setValue('targetNumber', e.target.value)} required fullWidth /></Grid>
                <Grid item xs={12} sm={4}><TextField label="対象名" value={form.targetName} onChange={(e) => setValue('targetName', e.target.value)} required fullWidth /></Grid>
              </Grid>
            )}

            <MedicineSearchField
              value={form.vaccineName}
              onChange={(value) => setValue('vaccineName', value)}
              required
            />

            <Grid container spacing={1.25}>
              <Grid item xs={12} sm={4}><TextField label="接種日" type="date" value={form.vaccinationDate} onChange={(e) => setValue('vaccinationDate', e.target.value)} InputLabelProps={{ shrink: true }} fullWidth /></Grid>
              <Grid item xs={12} sm={4}><TextField label="次回予定日" type="date" value={form.nextDueDate} onChange={(e) => setValue('nextDueDate', e.target.value)} InputLabelProps={{ shrink: true }} fullWidth /></Grid>
              <Grid item xs={12} sm={4}>
                <TextField label="状態" select value={form.status} onChange={(e) => setValue('status', e.target.value)} fullWidth>
                  <MenuItem value="未接種">未接種</MenuItem>
                  <MenuItem value="接種済み">接種済み</MenuItem>
                </TextField>
              </Grid>
            </Grid>

            <Grid container spacing={1.25}>
              <Grid item xs={12} sm={6}>
                <TextField label="費用（税込・円）" type="number" value={form.cost ?? ''} onChange={(e) => setValue('cost', e.target.value)} inputProps={{ min: 0, step: 1 }} fullWidth />
              </Grid>
              <Grid item xs={12} sm={6}>
                <TextField select label="支払方法" value={form.paymentMethod ?? ''} onChange={(e) => setValue('paymentMethod', e.target.value as VaccinePaymentMethod | '')} fullWidth>
                  <MenuItem value="">未設定</MenuItem>
                  <MenuItem value="精算書払い">精算書払い（販売代金から控除）</MenuItem>
                  <MenuItem value="請求書払い">請求書払い（後日支払い）</MenuItem>
                  <MenuItem value="現金払い">現金払い</MenuItem>
                </TextField>
              </Grid>
            </Grid>
            <Typography color="text.secondary" variant="body2">費用と支払方法をワクチン記録に保存します。精算書の控除や経費とはまだ自動連動しません。既存の記録は未設定のまま保持します。</Typography>

            <Typography color="text.secondary">判定：{label}{form.nextDueDate ? ` / あと${daysUntil(form.nextDueDate)}日` : ''}</Typography>
            <TextField label="メモ" value={form.note} onChange={(e) => setValue('note', e.target.value)} multiline minRows={2} fullWidth />

            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
              <Button variant="contained" size="large" onClick={handleSubmit} fullWidth>保存</Button>
              <Button component={RouterLink} to="/vaccines" variant="outlined" size="large" fullWidth>戻る</Button>
            </Stack>
          </Stack>
        </CardContent>
      </Card>
    </Stack>
  );
}
