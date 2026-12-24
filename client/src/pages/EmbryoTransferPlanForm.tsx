import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Alert,
  Button,
  Card,
  CardContent,
  Grid,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { CattlePicker } from '../components/CattlePicker';
import { verifyPlannedCattleExecution, plannedExecutionReturnTo, loadPlannedExecution, breedingExecutionCandidate, plannedBreedingAlreadyExecuted } from '../services/plannedCattleExecution';
import { createBreeding, updateBreeding, getBreedingList } from '../services/breedingApi';
import { createSchedule } from '../services/scheduleApi';
import type { BreedingInput } from '../types/breeding';

function addDays(dateText: string, days: number) {
  if (!dateText) return '';
  // Keep this date-only calculation in UTC so local midnight cannot shift a day.
  const date = new Date(`${dateText}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return '';
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const initialForm: BreedingInput = {
  cowEarTag: '',
  cowName: '',
  heatDate: '',
  estrusType: '',
  breedingMethod: '受精卵移植',
  breedingStatus: '移植予定',
  inseminationDate: '',
  bullName: '',
  bullMasterId: undefined,
  inseminatorName: '',
  inseminatorMasterId: undefined,
  transferPlannedDate: '',
  transferDate: '',
  transferCancelReason: '',
  embryoNumber: '',
  collectionDate: '',
  embryoType: '未選択',
  donorCowName: '',
  donorCowEarTag: '',
  embryoSireName: '',
  embryoSireMasterId: undefined,
  embryoGrade: '',
  strawNumber: '',
  supplierName: '',
  supplierMasterId: undefined,
  transferTechnician: '',
  transferTechnicianMasterId: undefined,
  nextHeatExpectedDate: '',
  pregnancyCheckExpectedDate: '',
  pregnancyCheckDate: '',
  pregnancyResult: '未鑑定',
  recheckExpectedDate: '',
  expectedCalvingDate: '',
  estrusSigns: [],
  estrusSignsOther: '',
  note: '',
};

export function EmbryoTransferPlanForm() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const targetNumber = searchParams.get('targetNumber') || '';
  const targetName = searchParams.get('targetName') || '';
  const plannedScheduleId=searchParams.get('plannedScheduleId') || '';
  const cattleId=searchParams.get('cattleId') || '';
  const returnTo = plannedScheduleId ? plannedExecutionReturnTo(searchParams.get('returnTo') || '', '/breedings') : searchParams.get('returnTo') || '/breedings';
  const openedFromAnimal = Boolean(targetNumber && targetName);
  const [form, setForm] = useState<BreedingInput>(() => ({
    ...initialForm,
    cowEarTag: targetNumber,
    cowName: targetName,
  }));
  const [saving, setSaving] = useState(false);

  const handleHeatDateChange = (heatDate: string) => {
    setForm((prev) => ({
      ...prev,
      heatDate,
      transferPlannedDate: addDays(heatDate, 7),
    }));
  };

  const handleSave = async () => {
    if (!form.cowEarTag || !form.cowName) return alert('対象牛を選択してください');
    if (!form.heatDate) return alert('発情確認日を入力してください');
    if (!form.transferPlannedDate) return alert('移植予定日を入力してください');

    setSaving(true);
    try {
      const transferScheduleId = plannedScheduleId
        ? await verifyPlannedCattleExecution(plannedScheduleId,'et',cattleId,form.cowEarTag,form.cowName) : '';
      if (plannedScheduleId) {
        const context=await loadPlannedExecution(plannedScheduleId,'et');
        const rows=await getBreedingList({requireCloudSync:true});
        if (plannedBreedingAlreadyExecuted(context,rows)) throw new Error('この予定の実施記録があります。再登録せず予定を確認してください。');
        if (rows.some(row=>breedingExecutionCandidate(context,'et',row))) throw new Error('既存の発情・移植予定があります。予定を開き直して選択してください。');
      }
      const breeding = await createBreeding({
        ...form,
        ...(transferScheduleId ? {transferScheduleId} : {}),
        breedingMethod: '受精卵移植',
        breedingStatus: '移植予定',
      }, ...(plannedScheduleId ? [cattleId] as [string] : []));
      if (plannedScheduleId) {
        navigate(`/breedings/${encodeURIComponent(breeding.id)}/transfer?${new URLSearchParams({plannedScheduleId,returnTo})}`);
        return;
      }

      const schedule = await createSchedule({
        scheduleType: 'その他',
        title: '受精卵移植（ET）',
        targetNumber: form.cowEarTag,
        targetName: form.cowName,
        dueDate: form.transferPlannedDate,
        status: '未完了',
        note: form.note || 'ET予定から自動登録',
      });

      await updateBreeding(breeding.id, {
        ...form,
        breedingMethod: '受精卵移植',
        breedingStatus: '移植予定',
        sourceScheduleId: String(schedule.id),
      });

      navigate(returnTo);
    } catch (error) {
      alert(error instanceof Error ? error.message : 'ET予定を保存できませんでした。');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Stack spacing={1.25}>
      <Typography variant="h5" fontWeight={800}>受精卵移植（ET）の予定を登録</Typography>
      <Alert severity="info" sx={{ py: 0.5 }}>
        発情確認日から7日後を移植予定日として自動入力します。実際の予定に合わせて移植予定日は修正できます。
      </Alert>

      <Card>
        <CardContent>
          <Stack spacing={1.5}>
            {!openedFromAnimal && (
              <CattlePicker breedingOnly
                onSelect={(cattle) => setForm((prev) => ({ ...prev, cowEarTag: cattle.earTag, cowName: cattle.name }))}
              />
            )}

            {form.cowEarTag && form.cowName && (
              <Alert severity="success">対象牛：{form.cowName}（耳標 {form.cowEarTag}）</Alert>
            )}

            <Grid container spacing={1.25}>
              <Grid item xs={12} sm={6}>
                <TextField
                  label="発情確認日"
                  type="date"
                  value={form.heatDate}
                  onChange={(event) => handleHeatDateChange(event.target.value)}
                  InputLabelProps={{ shrink: true }}
                  required
                  fullWidth
                />
              </Grid>
              <Grid item xs={12} sm={6}>
                <TextField
                  label="移植予定日（7日後を自動入力・修正可）"
                  type="date"
                  value={form.transferPlannedDate}
                  onChange={(event) => setForm((prev) => ({ ...prev, transferPlannedDate: event.target.value }))}
                  InputLabelProps={{ shrink: true }}
                  required
                  fullWidth
                />
              </Grid>
            </Grid>

            {form.transferPlannedDate && (
              <Alert severity="warning">
                移植予定日：{form.transferPlannedDate}。保存後はホームの近日予定・アラート・カレンダーへ連携します。
              </Alert>
            )}

            <TextField
              label="メモ"
              value={form.note}
              onChange={(event) => setForm((prev) => ({ ...prev, note: event.target.value }))}
              multiline
              minRows={2}
              fullWidth
            />

            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
              <Button variant="contained" size="large" onClick={handleSave} disabled={saving} fullWidth>
                {saving ? '保存中...' : 'ET予定を保存'}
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

export default EmbryoTransferPlanForm;
