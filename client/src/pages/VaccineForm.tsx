import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams, Link as RouterLink } from 'react-router-dom';
import { Alert, Button, Card, CardContent, Grid, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { Vaccine, VaccineInput, type VaccinePaymentMethod } from '../types/vaccine';
import { createVaccine, deleteVaccine, getVaccine, updateVaccine, VaccineExpenseCleanupError } from '../services/vaccineApi';
import { deleteExpenseBySource, upsertExpenseBySource } from '../services/expensesApi';
import { getCattleList } from '../services/api';
import { getCalfList } from '../services/calfApi';
import { daysUntil, judgeVaccineDue } from '../utils/vaccine';
import { formatTemporaryCalfNumber } from '../utils/temporaryCalfNumber';
import { CattlePicker } from '../components/CattlePicker';
import { CalfPicker } from '../components/CalfPicker';
import { MedicineSearchField } from '../components/MedicineSearchField';
import { useAiRecordFormDraft } from '../ai/useAiRecordFormDraft';
import { getAiRecordFormValues } from '../ai/recordFormDraft';
import { AiRecordDraftNotice } from '../components/AiRecordDraftNotice';

type Props = { mode: 'create' | 'edit' };

const initialForm: VaccineInput = {
  targetType: '成牛',
  targetNumber: '',
  targetName: '',
  vaccineName: '',
  vaccineCost: '',
  paymentMethod: '',
  vaccinationDate: '',
  nextDueDate: '',
  status: '未接種',
  note: ''
};

export function VaccineForm({ mode }: Props) {
  const navigate = useNavigate();
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const initialTargetNumber = mode === 'create' ? searchParams.get('targetNumber') ?? '' : '';
  const initialTargetName = mode === 'create' ? searchParams.get('targetName') ?? '' : '';
  const requestedTargetType = mode === 'create' ? searchParams.get('targetType') ?? '' : '';
  const returnTo = searchParams.get('returnTo') || '/vaccines';
  const hasLinkedInput = Array.from(searchParams.keys()).some(key => key !== 'returnTo');
  const aiDraft = useAiRecordFormDraft('vaccine', mode === 'create' && !hasLinkedInput);
  const [aiInitialValues] = useState(() => getAiRecordFormValues<VaccineInput>(aiDraft.draft));
  const initialTargetType = requestedTargetType === '子牛' ? '子牛' : '成牛';
  const openedFromAnimal = mode === 'create' && Boolean(initialTargetNumber);
  const [form, setForm] = useState<VaccineInput>(() => ({
    ...initialForm,
    targetType: aiDraft.draft ? '' : initialTargetType,
    targetNumber: initialTargetNumber,
    targetName: initialTargetName,
    ...(aiDraft.draft ? aiInitialValues : {}),
  }));
  const [loading, setLoading] = useState(mode === 'edit');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [error, setError] = useState('');
  const [originalCost, setOriginalCost] = useState('');
  const [originalPaymentMethod, setOriginalPaymentMethod] = useState('');
  const operationRef = useRef(false);
  const [cattleOptions, setCattleOptions] = useState<Awaited<ReturnType<typeof getCattleList>>>([]);
  const [calfOptions, setCalfOptions] = useState<Awaited<ReturnType<typeof getCalfList>>>([]);

  useEffect(() => {
    if (mode === 'create') {
      setForm({
        ...initialForm,
        targetType: aiDraft.draft ? '' : initialTargetType,
        targetNumber: initialTargetNumber,
        targetName: initialTargetName,
        ...(aiDraft.draft ? aiInitialValues : {}),
      });
      return;
    }

    if (mode === 'edit' && id) {
      getVaccine(id).then((data) => {
        setOriginalCost(data.vaccineCost || '');
        setOriginalPaymentMethod(data.paymentMethod || '');
        setForm({
          targetType: data.targetType,
          targetNumber: data.targetNumber,
          targetName: data.targetName,
          vaccineName: data.vaccineName,
          vaccineCost: data.vaccineCost || '',
          paymentMethod: data.paymentMethod || '',
          vaccinationDate: data.vaccinationDate,
          nextDueDate: data.nextDueDate,
          status: data.status,
          note: data.note
        });
      }).finally(() => setLoading(false));
    }
  }, [mode, id, initialTargetType, initialTargetNumber, initialTargetName]);

  useEffect(() => {
    Promise.all([
      getCattleList().catch(() => []),
      getCalfList().catch(() => []),
    ]).then(([cattle, calves]) => {
      setCattleOptions(cattle);
      setCalfOptions(calves);
    });
  }, []);

  const setValue = (key: keyof VaccineInput, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const handleTargetNumberChange = (value: string) => {
    const targetNumber = value.trim();
    let matchedName = '';

    if (form.targetType === '成牛') {
      matchedName = cattleOptions.find((item) => item.earTag.trim() === targetNumber)?.name || '';
    } else {
      const calf = calfOptions.find((item) => {
        const displayedNumber = formatTemporaryCalfNumber(item.calfNumber, item.birthday);
        return item.calfNumber.trim() === targetNumber
          || item.temporaryCalfNumber?.trim() === targetNumber
          || displayedNumber.trim() === targetNumber;
      });
      matchedName = calf?.name || '';
    }

    setForm((prev) => ({
      ...prev,
      targetNumber: value,
      targetName: matchedName,
    }));
  };

  const handleTargetTypeChange = (value: string) => {
    setForm((prev) => ({
      ...prev,
      targetType: value,
      targetNumber: '',
      targetName: '',
    }));
  };

  const validateForm = () => {
    if (!form.targetType || !form.targetNumber || !form.targetName || !form.vaccineName) {
      alert('必須項目を入力してください');
      return false;
    }

    if (form.paymentMethod === '現金払い' && form.vaccineCost.trim()) {
      const cost = Number(form.vaccineCost);
      if (!Number.isFinite(cost) || cost < 0) {
        alert('ワクチン費用は0以上の数字で入力してください');
        return false;
      }
      if (cost > 0 && form.status === '接種済み' && !form.vaccinationDate) {
        alert('ワクチン費用を経費へ反映するには接種日を入力してください');
        return false;
      }
    }

    if (mode === 'edit' && Number(originalCost || 0) > 0 &&
        originalPaymentMethod !== form.paymentMethod && form.paymentMethod !== '現金払い') {
      alert('現金払いの登録済み経費がある可能性があります。経費との重複を防ぐため、この画面での支払方法の変更は中止しました。先に経費管理の関連記録を確認してください。');
      return false;
    }

    return true;
  };

  const resolveExpenseAnimal = async () => {
    const targetNumber = form.targetNumber.trim();
    const [cattleList, calfList] = await Promise.all([
      getCattleList().catch(() => []),
      getCalfList().catch(() => []),
    ]);

    const cattle = form.targetType === '成牛'
      ? cattleList.find((item) => item.earTag.trim() === targetNumber) : undefined;
    if (cattle) {
      return {
        animalType: 'cattle' as const,
        animalId: String(cattle.id),
        animalEarTag: cattle.earTag,
        animalName: cattle.name,
      };
    }

    const calf = form.targetType === '子牛' ? calfList.find((item) => {
      const displayedNumber = formatTemporaryCalfNumber(item.calfNumber, item.birthday);
      return item.calfNumber.trim() === targetNumber
        || item.temporaryCalfNumber?.trim() === targetNumber
        || displayedNumber.trim() === targetNumber;
    }) : undefined;
    if (calf) {
      return {
        animalType: 'calf' as const,
        animalId: String(calf.id),
        animalEarTag: calf.calfNumber,
        animalName: calf.name,
      };
    }

    return {};
  };

  const syncVaccineExpense = async (vaccine: Vaccine) => {
    aiDraft.assertCurrent();
    const sourceId = String(vaccine.id);
    const cost = Number(form.vaccineCost || 0);

    if (form.paymentMethod === '精算書払い' || form.paymentMethod === '請求書払い') return;

    if (form.status !== '接種済み' || cost <= 0) {
      await deleteExpenseBySource('vaccine', sourceId, '医薬品費');
      return;
    }

    const animal = await resolveExpenseAnimal();
    aiDraft.assertCurrent();
    await upsertExpenseBySource({
      paymentDate: form.vaccinationDate,
      category: '医薬品費',
      expenseCategoryMasterId: undefined,
      description: `ワクチン：${form.vaccineName}`,
      vendor: '',
      vendorMasterId: undefined,
      amount: String(cost),
      paymentMethod: form.paymentMethod === '精算書払い' ? 'JA精算' : form.paymentMethod === '現金払い' ? '現金' : form.paymentMethod || '',
      target: `${form.targetNumber} ${form.targetName}`.trim(),
      ...animal,
      sourceType: 'vaccine',
      sourceId,
      memo: `ワクチン記録から自動作成（ワクチン記録ID: ${sourceId}）`,
    });
  };

  const handleSubmit = async () => {
    if (operationRef.current || deleted) return;
    if (!validateForm()) return;

    operationRef.current = true;
    setError('');
    setSaving(true);
    try {
      aiDraft.assertCurrent();
      // Preserve historical amounts on edits, even when the field is hidden.
      // New non-cash records never carry an invented fee.
      const input = mode === 'create' && form.paymentMethod !== '現金払い'
        ? { ...form, vaccineCost: '' }
        : form;
      const saved = mode === 'create'
        ? await createVaccine(input)
        : id
          ? await updateVaccine(id, input)
          : undefined;

      aiDraft.assertCurrent();
      if (saved) await syncVaccineExpense(saved);
      aiDraft.assertCurrent();
      navigate(returnTo);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'ワクチン記録の保存を確認できませんでした。');
    } finally {
      operationRef.current = false;
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (operationRef.current || deleted || mode !== 'edit' || !id) return;
    if (!window.confirm('このワクチン記録を削除しますか？')) return;
    operationRef.current = true;
    setDeleting(true);
    setError('');
    try {
      await deleteVaccine(Number(id));
      navigate(returnTo);
    } catch (cause) {
      if (cause instanceof VaccineExpenseCleanupError) setDeleted(true);
      setError(cause instanceof Error && !(cause instanceof TypeError)
        ? cause.message : 'ワクチン記録の削除を確認できませんでした。通信状態を確認して、もう一度お試しください。');
    } finally {
      operationRef.current = false;
      setDeleting(false);
    }
  };

  if (loading) return <Typography>読み込み中...</Typography>;

  const label = judgeVaccineDue(form.status, form.nextDueDate);

  return (
    <Stack spacing={1.25}>
      <Typography variant="h5" fontWeight={800}>{mode === 'create' ? 'ワクチン記録を新規登録' : 'ワクチン記録を編集'}</Typography>
      <AiRecordDraftNotice draft={aiDraft.draft} />
      {error && <Alert severity="error">{error}</Alert>}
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
                  <TextField label="対象区分" select value={form.targetType} onChange={(e) => handleTargetTypeChange(e.target.value)} fullWidth>
                    {aiDraft.draft && <MenuItem value="">対象区分を選択</MenuItem>}
                    <MenuItem value="成牛">繁殖牛</MenuItem>
                    <MenuItem value="子牛">子牛</MenuItem>
                  </TextField>
                </Grid>
                <Grid item xs={12} sm={4}><TextField label="対象番号" value={form.targetNumber} onChange={(e) => handleTargetNumberChange(e.target.value)} required fullWidth /></Grid>
                <Grid item xs={12} sm={4}><TextField label="対象名" value={form.targetName} onChange={(e) => setValue('targetName', e.target.value)} helperText="登録済みの対象番号と一致すると自動表示します。" required fullWidth /></Grid>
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

             <TextField
              select
              label="支払方法"
              value={form.paymentMethod || ''}
              onChange={(e) => setValue('paymentMethod', e.target.value as VaccinePaymentMethod | '')}
              helperText="現金払いのみ費用欄が表示されます。精算書払い・請求書払いの費用は各書類に基づき別途処理します。"
              fullWidth
            >
              <MenuItem value="">未設定（既存記録）</MenuItem>
              <MenuItem value="精算書払い">精算書払い（販売代金から控除）</MenuItem>
              <MenuItem value="請求書払い">請求書払い（後日支払い）</MenuItem>
              <MenuItem value="現金払い">現金払い</MenuItem>
            </TextField>

            {form.paymentMethod === '現金払い' && (
              <TextField
                label="ワクチン費用（円）"
                type="number"
                value={form.vaccineCost}
                onChange={(e) => setValue('vaccineCost', e.target.value)}
                inputProps={{ min: 0, step: 1 }}
                helperText="接種済みで保存すると「医薬品費」に反映します。"
                fullWidth
              />
            )}
            {(form.paymentMethod === '精算書払い' || form.paymentMethod === '請求書払い') && (
              <Alert severity="info">
                費用はここでは入力しません。{form.paymentMethod === '精算書払い'
                  ? '販売精算書の控除額から処理します。'
                  : '請求書に基づいて経費管理に登録します。'}
                {mode === 'edit' && Number(originalCost || 0) > 0
                  ? ' 以前登録した費用は削除せず保持します。既存の経費との重複をご確認ください。'
                  : ''}
              </Alert>
            )}
            {form.paymentMethod === '現金払い' && form.status === '未接種' && Number(form.vaccineCost || 0) > 0 && (
              <Alert severity="info">未接種の予定段階では経費へ反映しません。接種後に「接種済み」へ変更して保存すると反映されます。</Alert>
            )}

            <Typography color="text.secondary">判定：{label}{form.nextDueDate ? ` / あと${daysUntil(form.nextDueDate)}日` : ''}</Typography>
            <TextField label="メモ" value={form.note} onChange={(e) => setValue('note', e.target.value)} multiline minRows={2} fullWidth />

            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
              <Button variant="contained" size="large" onClick={handleSubmit} disabled={saving || deleting || deleted} fullWidth>{saving ? '保存中...' : '保存'}</Button>
              <Button component={RouterLink} to={returnTo} variant="outlined" size="large" fullWidth>戻る</Button>
              {mode === 'edit' && <Button color="error" variant="outlined" size="large" onClick={handleDelete} disabled={saving || deleting || deleted} fullWidth>{deleting ? '削除中...' : '削除'}</Button>}
            </Stack>
          </Stack>
        </CardContent>
      </Card>
    </Stack>
  );
}
