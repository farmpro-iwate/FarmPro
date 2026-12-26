import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams, Link as RouterLink } from 'react-router-dom';
import { Button, Card, CardContent, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { scheduleAction } from '../../../server/src/shared/scheduleCompletion';
import { ScheduleInput } from '../types/schedule';
import { createSchedule, deleteSchedule, getSchedule, updateSchedule } from '../services/scheduleApi';
import { daysUntil, judgeSchedule } from '../utils/schedule';
import { CattlePicker } from '../components/CattlePicker';
import { getCattleList } from '../services/api';
import { CalfPicker } from '../components/CalfPicker';

type Props = { mode: 'create' | 'edit' };

const scheduleContentOptions = [
  '発情確認',
  '人工授精',
  '受精卵移植',
  '妊娠鑑定',
  '再鑑定',
  '分娩予定',
  'ワクチン接種',
  '治療',
  '去勢',
  '削蹄',
  '除角',
  '離乳',
  '出荷'
];
const scheduleTypeByContent: Record<string, string> = {
  '発情確認': 'その他',
  '人工授精': 'その他',
  '受精卵移植': 'その他',
  '妊娠鑑定': '妊娠鑑定',
  '再鑑定': '妊娠鑑定',
  '分娩予定': '分娩',
  'ワクチン接種': 'ワクチン',
  '治療': '治療',
  '削蹄': 'その他',
  '除角': 'その他',
  '去勢': 'その他',
  '離乳': 'その他',
  '出荷': 'その他',
  'その他': 'その他'
};
const initialForm: ScheduleInput = {
  scheduleType: 'その他',
  title: '',
  targetNumber: '',
  targetName: '',
  dueDate: '',
  status: '未完了',
  note: ''
};

export function ScheduleForm({ mode }: Props) {
  const navigate = useNavigate();
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const returnTo = searchParams.get('returnTo') || '/schedules';
  const initialTargetNumber = mode === 'create' ? searchParams.get('targetNumber') || '' : '';
  const initialTargetName = mode === 'create' ? searchParams.get('targetName') || '' : '';
  const openedFromAnimal = mode === 'create' && Boolean(initialTargetNumber);
  const [form, setForm] = useState<ScheduleInput>(() => ({
    ...initialForm,
    targetNumber: initialTargetNumber,
    targetName: initialTargetName,
  }));
  const [loading, setLoading] = useState(mode === 'edit');
  const [contentOption, setContentOption] = useState('');
  const [savedPlanCanLink,setSavedPlanCanLink] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(mode === 'edit');

  useEffect(() => {
    if (mode === 'edit' && id) {
      getSchedule(id).then((data) => {
        setSavedPlanCanLink(Boolean(!data.synchronizationProgramId && data.status !== '完了' && scheduleAction(data) && scheduleAction(data)!=='weaning'));
        setForm({
          scheduleType: data.scheduleType,
          title: data.title,
          targetNumber: data.targetNumber,
          targetName: data.targetName,
          targetAnimalKind: data.targetAnimalKind,
          targetAnimalUid: data.targetAnimalUid,
          targetAnimalSyncId: data.targetAnimalSyncId,
          targetBirthday: data.targetBirthday,
          dueDate: data.dueDate,
          status: data.status,
          note: data.note
        });
        setContentOption(scheduleContentOptions.includes(data.title) ? data.title : 'その他');
      }).finally(() => setLoading(false));
    }
  }, [mode, id]);

  const setValue = (key: keyof ScheduleInput, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const handleSubmit = async () => {
    if (!form.scheduleType || !form.title || !form.dueDate) {
      alert('予定内容、予定日は必須です');
      return;
    }

    let payload = mode === 'create' ? { ...form, status: '未完了' } : form;
    // A card provides its local ID only as a selection hint, never as a
    // portable identity. Verify against the ledger before persisting.
    const cattleId = openedFromAnimal ? searchParams.get('cattleId') : '';
    if (cattleId) {
      try {
        const cows = await getCattleList();
        const matches = cows.filter(cow => String(cow.id) === cattleId && cow.earTag === form.targetNumber && cow.name === form.targetName);
        if (matches.length !== 1) throw new Error('対象を確認できません。個体カルテから予定を開き直してください。');
        payload = { ...payload, targetAnimalKind: 'cattle', targetAnimalUid: matches[0].animalUid || '', targetBirthday: matches[0].birthday || '' };
      } catch (error) {
        alert(error instanceof Error ? error.message : '対象牛を確認できませんでした。');
        return;
      }
    }

    if (mode === 'create') await createSchedule(payload);
    else if (id) await updateSchedule(id, payload);

    navigate(returnTo);
  };

  const handleDelete = async () => {
    if (mode !== 'edit' || !id) return;
    if (!window.confirm('この予定を削除しますか？')) return;
    await deleteSchedule(Number(id));
    navigate(returnTo);
  };

  if (loading) return <Typography>読み込み中...</Typography>;

  const judge = judgeSchedule(form.status, form.dueDate);

  return (
    <Stack spacing={1.5}>
      <Typography variant="h5" fontWeight={800}>{mode === 'create' ? '予定を登録' : '予定を編集'}</Typography>
      <Card>
        <CardContent sx={{ p: { xs: 1.5, sm: 2 }, '&:last-child': { pb: { xs: 1.5, sm: 2 } } }}>
          <Stack spacing={1.5}>
            {openedFromAnimal ? (
              <Card variant="outlined">
                <CardContent sx={{ py: 1.25, '&:last-child': { pb: 1.25 } }}>
                  <Stack spacing={0.25}>
                    <Typography fontWeight={900}>対象個体</Typography>
                    {form.targetName && <Typography variant="h6" fontWeight={900}>{form.targetName}</Typography>}
                    <Typography color="text.secondary">耳標番号：{form.targetNumber}</Typography>
                  </Stack>
                </CardContent>
              </Card>
            ) : (
              <>
                <CattlePicker
                  label="繁殖牛を選択"
                  onSelect={(cattle) => {
                    setForm((prev) => ({
                      ...prev,
                      targetNumber: cattle.earTag,
                      targetName: cattle.name,
                      targetAnimalKind: 'cattle',
                      targetAnimalUid: cattle.animalUid || '',
                      targetAnimalSyncId: '',
                      targetBirthday: cattle.birthday || ''
                    }));
                  }}
                />

                <CalfPicker
                  label="子牛を選択"
                  onSelect={(calf) => {
                    setForm((prev) => ({
                      ...prev,
                      targetNumber: calf.calfNumber,
                      targetName: calf.name,
                      targetAnimalKind: 'calf',
                      targetAnimalUid: calf.animalUid || '',
                      targetAnimalSyncId: '',
                      targetBirthday: calf.birthday || ''
                    }));
                  }}
                />
              </>
            )}

            <TextField
              label="予定内容"
              select
              value={contentOption}
              onChange={(e) => {
                const value = e.target.value;
                setContentOption(value);
                setForm((prev) => ({
                  ...prev,
                  title: value === 'その他' ? '' : value,
                  scheduleType: scheduleTypeByContent[value] || 'その他'
                }));
              }}
              required
              fullWidth
            >
              <MenuItem value="">選択してください</MenuItem>
              {scheduleContentOptions.map((option) => (
                <MenuItem key={option} value={option}>{option}</MenuItem>
              ))}
              <MenuItem value="その他">その他</MenuItem>
            </TextField>

            {contentOption === 'その他' && (
              <TextField
                label="予定内容を入力"
                value={form.title}
                onChange={(e) => setValue('title', e.target.value)}
                required
                fullWidth
              />
            )}

            {!openedFromAnimal && (
              <Card variant="outlined">
                <CardContent sx={{ py: 1.25, '&:last-child': { pb: 1.25 } }}>
                  <Typography fontWeight={800}>{form.targetName || '対象未選択'}</Typography>
                  {form.targetNumber && <Typography color="text.secondary">耳標番号：{form.targetNumber}</Typography>}
                </CardContent>
              </Card>
            )}

            <TextField label="予定日" type="date" value={form.dueDate} onChange={(e) => setValue('dueDate', e.target.value)} InputLabelProps={{ shrink: true }} required fullWidth />

            {mode === 'create' ? (
              <>
                <Button variant="outlined" onClick={() => setDetailsOpen((value) => !value)} fullWidth>
                  {detailsOpen ? '詳細を閉じる' : '詳細を入力'}
                </Button>
                {detailsOpen && (
                  <TextField label="メモ" value={form.note} onChange={(e) => setValue('note', e.target.value)} multiline minRows={2} fullWidth />
                )}
              </>
            ) : (
              <>
                <TextField label="状態" select value={form.status} onChange={(e) => setValue('status', e.target.value)} fullWidth>
                  <MenuItem value="未完了">未完了</MenuItem>
                  <MenuItem value="完了">完了</MenuItem>
                </TextField>
                <Typography color="text.secondary">
                  判定：{judge}{form.dueDate && form.status !== '完了' ? ` / あと${daysUntil(form.dueDate)}日` : ''}
                </Typography>
                <TextField label="メモ" value={form.note} onChange={(e) => setValue('note', e.target.value)} multiline minRows={2} fullWidth />
              </>
            )}

            {mode==='edit' && savedPlanCanLink && <Button component={RouterLink} to={`/schedules/${id}/evidence?returnTo=${encodeURIComponent(returnTo)}`} variant="outlined" fullWidth>既存の実施記録を紐付け</Button>}
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
              <Button variant="contained" size="large" onClick={handleSubmit} fullWidth>{mode === 'create' ? '予定を保存' : '保存'}</Button>
              <Button component={RouterLink} to={returnTo} variant="outlined" size="large" fullWidth>戻る</Button>
              {mode === 'edit' && <Button color="error" variant="outlined" size="large" onClick={handleDelete} fullWidth>削除</Button>}
            </Stack>
          </Stack>
        </CardContent>
      </Card>
    </Stack>
  );
}
