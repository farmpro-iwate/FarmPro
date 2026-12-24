import { hasBreedingAnimalLink,resolveBoundBreedingCow } from '../services/breedingAnimalLink';
import { verifyPlannedCattleExecution, plannedExecutionReturnTo } from '../services/plannedCattleExecution';
import { getCattleList } from '../services/api';
import type { Cattle } from '../types/cattle';
﻿import { useEffect, useMemo, useState } from 'react';
import { Link as RouterLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Card,
  CardContent,
  Grid,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { createCalving, registerCalvingToCalfLedger, type CalvingRecord } from '../services/calvingsApi';
import { ensureCalvingMotherCattle } from '../services/motherCattleLink';
import { getBreedingList } from '../services/breedingApi';
import type { Breeding } from '../types/breeding';
import { formatSex } from '../utils/sex';

const calfSexOptions = ['メス', 'オス', '不明'];
const calvingResultOptions = ['自然分娩', '難産', '外科的処置', '死産'];
const colostrumStatusOptions = ['未確認', '確認済み', '要確認'];

type CalvingFormRecord = CalvingRecord & {
  cattleId?: string;
};

function today() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function calculateDaysFromExpected(actual?: string, expected?: string) {
  if (!actual || !expected) return '';
  const actualDate = new Date(`${actual}T00:00:00`);
  const expectedDate = new Date(`${expected}T00:00:00`);
  if (Number.isNaN(actualDate.getTime()) || Number.isNaN(expectedDate.getTime())) return '';
  const diff = Math.round((actualDate.getTime() - expectedDate.getTime()) / (1000 * 60 * 60 * 24));
  if (diff === 0) return '予定日どおり';
  if (diff > 0) return `予定日より${diff}日遅れ`;
  return `予定日より${Math.abs(diff)}日早い`;
}

function initialForm(): CalvingFormRecord {
  return {
    cattleId: '',
    cowId: '',
    cowName: '',
    expectedCalvingDate: '',
    actualCalvingDate: today(),
    calfName: '',
    calfSex: '不明',
    birthWeightKg: '',
    calvingResult: '自然分娩',
    colostrumStatus: '未確認',
    memo: '',
    registeredToCalfLedger: false,
    breedingId: '',
  };
}

function isPregnantBreeding(record: Breeding) {
  if (record.breedingStatus === '分娩済み') return false;
  return ['受胎', '妊娠'].includes(record.pregnancyResult) || Boolean(record.expectedCalvingDate);
}

function breedingActionDate(record: Breeding) {
  return record.transferDate || record.transferPlannedDate || record.inseminationDate || record.heatDate || '';
}

export function CalvingForm() {
  const navigate = useNavigate();
  const location = useLocation();
  const query = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const linkedBreedingId = query.get('breedingId') || '';
  const linkedEarTag = query.get('targetNumber') || '';
  const linkedCowName = query.get('targetName') || '';
  const plannedScheduleId = query.get('plannedScheduleId') || '';
  const returnTo = plannedScheduleId ? plannedExecutionReturnTo(query.get('returnTo') || '', '/calvings') : query.get('returnTo') || '';
  const returnToCattleMatch = returnTo.match(/^\/cattle\/([^/]+)$/);
  const linkedCattleId = query.get('cattleId') || (returnToCattleMatch ? decodeURIComponent(returnToCattleMatch[1]) : '');
  const openedFromCattle = Boolean((returnToCattleMatch || plannedScheduleId) && linkedEarTag && linkedCowName);
  const openedFromBreeding = Boolean(linkedEarTag && linkedCowName);

  const [form, setForm] = useState<CalvingFormRecord>(() => ({
    ...initialForm(),
    cattleId: linkedCattleId,
    cowId: linkedEarTag,
    cowName: linkedCowName,
    actualCalvingDate: openedFromCattle ? '' : today(),
  }));
  const [breedingRecords, setBreedingRecords] = useState<Breeding[]>([]);
  const [cattleLedger,setCattleLedger]=useState<Cattle[]>([]);
  const [manualEntry, setManualEntry] = useState(false);
  const [loadingBreedings, setLoadingBreedings] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [resultDialog, setResultDialog] = useState({
    open: false,
    success: false,
    title: '',
    message: '',
    createdId: '',
    calfCreated: false,
  });

  useEffect(() => {
    async function loadBreedings() {
      try {
        const [records,cattle] = await Promise.all([getBreedingList(),getCattleList()]);
        setCattleLedger(cattle);
        setBreedingRecords(records);
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : '分娩記録を登録できませんでした。';
        setError(errorMessage);
        setResultDialog({
          open: true,
          success: false,
          title: '登録できませんでした',
          message: errorMessage,
          createdId: '',
          calfCreated: false,
        });
      } finally {
        setLoadingBreedings(false);
      }
    }
    loadBreedings();
  }, []);

  const matchesLinkedCow=(record:Breeding) => {
    if (!hasBreedingAnimalLink(record)) return record.cowEarTag===linkedEarTag && (!linkedCowName || !record.cowName || record.cowName===linkedCowName);
    const cow=resolveBoundBreedingCow(record,cattleLedger);
    return !!cow && (linkedCattleId ? String(cow.id)===linkedCattleId : cow.earTag===linkedEarTag && cow.name===linkedCowName);
  };
  const pregnantBreedingRecords = useMemo(
    () => breedingRecords.filter(record=>isPregnantBreeding(record) && (!hasBreedingAnimalLink(record) || resolveBoundBreedingCow(record,cattleLedger))),
    [breedingRecords,cattleLedger],
  );

  const availableBreedingRecords = useMemo(
    () => openedFromBreeding
      ? pregnantBreedingRecords.filter(matchesLinkedCow)
      : pregnantBreedingRecords,
    [linkedCowName, linkedEarTag, linkedCattleId, cattleLedger, openedFromBreeding, pregnantBreedingRecords],
  );

  const currentCowExpectedRecord = useMemo(() => {
    if (!openedFromCattle || (plannedScheduleId && availableBreedingRecords.length > 1)) return undefined;
    return [...breedingRecords]
      .filter((record) =>
        matchesLinkedCow(record) &&
        record.breedingStatus !== '分娩済み' &&
        Boolean(record.expectedCalvingDate),
      )
      .sort((a, b) => breedingActionDate(b).localeCompare(breedingActionDate(a)))[0];
  }, [breedingRecords, cattleLedger, linkedCattleId, linkedCowName, linkedEarTag, openedFromCattle, plannedScheduleId, availableBreedingRecords.length]);

  const daysText = useMemo(
    () => calculateDaysFromExpected(form.actualCalvingDate, form.expectedCalvingDate),
    [form.actualCalvingDate, form.expectedCalvingDate],
  );

  const selectedBreeding = useMemo(
    () => breedingRecords.find((record) => String(record.id) === String(form.breedingId || '')),
    [breedingRecords, form.breedingId],
  );

  const selectedEtBreeding = selectedBreeding?.breedingMethod === '受精卵移植'
    ? selectedBreeding
    : undefined;


  function update<K extends keyof CalvingFormRecord>(key: K, value: CalvingFormRecord[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function updateMotherField(key: 'cowId' | 'cowName', value: string) {
    setForm((prev) => ({
      ...prev,
      [key]: value,
      cattleId: '',
    }));
  }

  function applyBreeding(record: Breeding) {
    const bound=hasBreedingAnimalLink(record)?resolveBoundBreedingCow(record,cattleLedger):undefined;
    if (hasBreedingAnimalLink(record) && (!bound || (linkedCattleId && String(bound.id)!==linkedCattleId))) {
      setError('繁殖記録の対象牛を確認できません。牛台帳を確認してください。');return;
    }
    const sameLinkedCow = Boolean(linkedCattleId) && record.cowEarTag === linkedEarTag;
    setForm((prev) => ({
      ...prev,
      cattleId: bound ? String(bound.id) : sameLinkedCow ? linkedCattleId : '',
      breedingId: String(record.id),
      cowId: bound ? bound.earTag : record.cowEarTag,
      cowName: bound ? bound.name : record.cowName,
      expectedCalvingDate: record.expectedCalvingDate,
    }));
  }

  function startManualEntry() {
    setManualEntry(true);
    setForm((prev) => ({
      ...prev,
      breedingId: '',
      cattleId: '',
      cowId: '',
      cowName: '',
      expectedCalvingDate: '',
    }));
  }

  function selectBreeding(id: string) {
    if (!id) {
      startManualEntry();
      return;
    }
    setManualEntry(false);
    const record = breedingRecords.find((item) => String(item.id) === id);
    if (!record) return;
    applyBreeding(record);
  }

  useEffect(() => {
    if (manualEntry || loadingBreedings || form.breedingId) return;

    if (linkedBreedingId) {
      const linkedRecord = breedingRecords.find((record) => String(record.id) === linkedBreedingId);
      if (linkedRecord) {
        applyBreeding(linkedRecord);
        return;
      }
    }

    if (!openedFromBreeding || availableBreedingRecords.length !== 1) return;
    applyBreeding(availableBreedingRecords[0]);
  }, [availableBreedingRecords, breedingRecords, form.breedingId, linkedBreedingId, loadingBreedings, manualEntry, openedFromBreeding]);

  useEffect(() => {
    if (!openedFromCattle || loadingBreedings || form.expectedCalvingDate || !currentCowExpectedRecord) return;
    setForm((prev) => ({
      ...prev,
      cattleId: linkedCattleId || prev.cattleId,
      breedingId: String(currentCowExpectedRecord.id),
      expectedCalvingDate: currentCowExpectedRecord.expectedCalvingDate,
    }));
  }, [currentCowExpectedRecord, form.expectedCalvingDate, linkedCattleId, loadingBreedings, openedFromCattle]);

  function validate() {
    if (plannedScheduleId && availableBreedingRecords.length > 1 && !form.breedingId) return '対象牛の繁殖記録が複数あります。分娩に対応する記録を選択してください。';
    if (!form.cowName?.trim()) return '母牛名を入力してください。';
    if (!form.actualCalvingDate) return '実分娩日を入力してください。';
    const current = new Date();
    const todayText = `${current.getFullYear()}-${String(current.getMonth() + 1).padStart(2, '0')}-${String(current.getDate()).padStart(2, '0')}`;
    if (form.actualCalvingDate > todayText) {
      return '実分娩日は今日以前の日付を入力してください。';
    }
    if (form.birthWeightKg !== '' && form.birthWeightKg !== undefined && Number(form.birthWeightKg) < 0) {
      return '出生体重は0以上で入力してください。';
    }
    return '';
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setMessage('');
    setError('');
    const validationError = validate();
    if (validationError) {
      setError(validationError);
      setResultDialog({
        open: true,
        success: false,
        title: '入力内容を確認してください',
        message: validationError,
        createdId: '',
        calfCreated: false,
      });
      return;
    }

    setSaving(true);
    try {
      const sourceScheduleId = plannedScheduleId
        ? await verifyPlannedCattleExecution(plannedScheduleId, 'calving', linkedCattleId, String(form.cowId || ''), String(form.cowName || ''))
        : '';
      if (sourceScheduleId && String(form.cattleId || '') !== linkedCattleId) throw new Error('分娩対象が予定と一致しません。');
      const payload: CalvingFormRecord = {
        ...form,
        ...(sourceScheduleId ? { sourceScheduleId } : {}),
        birthWeightKg:
          form.birthWeightKg === '' || form.birthWeightKg === undefined || form.birthWeightKg === null
            ? ''
            : Number(form.birthWeightKg),
        registeredToCalfLedger: false,
      };

      const createdCalving = await createCalving(payload);
      let linkedCalving:CalvingRecord;
      try {linkedCalving=await ensureCalvingMotherCattle(createdCalving);}
      catch(err){
        const reason=err instanceof Error?err.message:'母牛台帳との紐付けを確認できません。';
        setError(reason);
        setResultDialog({open:true,success:false,title:'分娩記録は保存しました',message:'母牛台帳との照合を確認してください。'+reason,createdId:String(createdCalving.id),calfCreated:false});
        return;
      }
      const createdId = String(linkedCalving.id);

      let cloudPending=Boolean(linkedCalving.calvingPortableSyncPending);
      if (form.calvingResult !== '死産') {
        try {
          const registered=await registerCalvingToCalfLedger(createdId);
          cloudPending=Boolean(registered?.calving?.calvingPortableSyncPending);
        } catch (err) {
          const calfError = err instanceof Error ? err.message : '子牛台帳へ自動登録できませんでした。';
          setError(calfError);
          setResultDialog({
            open: true,
            success: false,
            title: '分娩記録は保存しました',
            message: `分娩記録は保存しましたが、子牛台帳への自動登録に失敗しました。${calfError}`,
            createdId,
            calfCreated: false,
          });
          return;
        }
      }

      const calfCreated = form.calvingResult !== '死産';
      const successMessage = cloudPending ? '端末内に保存しました。クラウドへの反映は同期完了後です。' : calfCreated
        ? '分娩記録と子牛台帳への登録が完了しました。'
        : '分娩記録を登録しました。死産のため子牛台帳は作成していません。';

      setMessage(successMessage);
      setResultDialog({
        open: true,
        success: true,
        title: '登録が完了しました',
        message: successMessage,
        createdId,
        calfCreated,
      });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : '分娩記録を登録できませんでした。';
      setError(errorMessage);
      setResultDialog({
        open: true,
        success: false,
        title: '登録できませんでした',
        message: errorMessage,
        createdId: '',
        calfCreated: false,
      });
    } finally {
      setSaving(false);
    }
  }

  const chooseBreeding = !openedFromCattle || Boolean(plannedScheduleId && availableBreedingRecords.length > 1);
  const sectionOffset = chooseBreeding ? 1 : 0;
  const motherSection = 1 + sectionOffset;
  const calfSection = 2 + sectionOffset;
  const resultSection = 3 + sectionOffset;

  return (
    <Stack spacing={2}>
      <Typography variant="h5" fontWeight={800}>分娩記録 新規登録</Typography>
      {openedFromCattle && (
        <Alert severity="success">
          対象牛：{linkedCowName}（耳標 {linkedEarTag}）を設定しました。
        </Alert>
      )}
      {chooseBreeding && (
        <Alert severity="info">
          {plannedScheduleId ? '対象牛の繁殖記録が複数あります。分娩に対応する記録を選択してください。' : '受胎済みの繁殖記録を選ぶと、母牛耳標番号・母牛名・分娩予定日を自動入力します。該当記録がない場合は、従来どおり手入力できます。'}
        </Alert>
      )}
      {!chooseBreeding && openedFromCattle && selectedEtBreeding && (
        <Alert severity="info">
          <Stack spacing={0.5}>
            <Typography fontWeight={800}>受精卵移植（ET）の分娩です</Typography>
            <Typography>分娩母・受卵牛：{selectedEtBreeding.cowEarTag || '-'} {selectedEtBreeding.cowName || ''}</Typography>
            <Typography>遺伝的母牛・供卵牛：{selectedEtBreeding.donorCowEarTag || '-'} {selectedEtBreeding.donorCowName || ''}</Typography>
            <Typography>父牛：{selectedEtBreeding.embryoSireName || '未登録'}</Typography>
            <Typography variant="body2">子牛台帳では、母牛は供卵牛、受卵牛は代理母として分けて保存されます。</Typography>
          </Stack>
        </Alert>
      )}
      {message && <Alert severity="success">{message}</Alert>}
      {error && <Alert severity="warning">{error}</Alert>}

      <Card>
        <CardContent>
          <Box component="form" onSubmit={handleSubmit}>
            <Stack spacing={3}>
              {chooseBreeding && (
                <>
                  <Typography variant="h6" fontWeight={800}>1. 繁殖記録との連携</Typography>
                  <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                    <Button
                      variant={!manualEntry ? 'contained' : 'outlined'}
                      onClick={() => setManualEntry(false)}
                      fullWidth
                    >
                      繁殖記録から選ぶ
                    </Button>
                    <Button
                      variant={manualEntry ? 'contained' : 'outlined'}
                      onClick={startManualEntry}
                      disabled={Boolean(plannedScheduleId)}
                      fullWidth
                    >
                      手入力する
                    </Button>
                  </Stack>

                  {!manualEntry ? (
                    <TextField
                      label="受胎済み繁殖記録から選ぶ"
                      select
                      fullWidth
                      value={form.breedingId || ''}
                      onChange={(e) => selectBreeding(e.target.value)}
                      disabled={loadingBreedings}
                      helperText={loadingBreedings
                        ? '繁殖記録を読み込み中です。'
                        : linkedBreedingId && form.breedingId
                          ? '繁殖管理で選んだ記録を連携しています。'
                          : openedFromBreeding && availableBreedingRecords.length === 1
                            ? 'この牛の受胎済み繁殖記録を自動連携しました。'
                          : openedFromBreeding
                            ? 'この牛の受胎済み繁殖記録から選んでください。'
                            : '登録済みの繁殖記録から選んでください。'}
                    >
                      <MenuItem value="">選択してください</MenuItem>
                      {availableBreedingRecords.map((record) => (
                        <MenuItem key={record.id} value={String(record.id)}>
                          {record.cowEarTag}・{record.cowName}　{record.breedingMethod === '受精卵移植' ? 'ET　' : ''}分娩予定日：{record.expectedCalvingDate || '未設定'}
                        </MenuItem>
                      ))}
                    </TextField>
                  ) : (
                    <Alert severity="success">
                      手入力モードです。下の「母牛耳標番号」「母牛名」から入力してください。
                    </Alert>
                  )}
                  {!loadingBreedings && availableBreedingRecords.length === 0 && (
                    <Alert severity="info">
                      {openedFromBreeding
                        ? 'この牛には、受胎済みでまだ分娩済みになっていない繁殖記録がありません。'
                        : '受胎済みで、まだ分娩済みになっていない繁殖記録はありません。'}
                    </Alert>
                  )}
                  {selectedEtBreeding && (
                    <Alert severity="info">
                      <Stack spacing={0.5}>
                        <Typography fontWeight={800}>受精卵移植（ET）の分娩です</Typography>
                        <Typography>分娩母・受卵牛：{selectedEtBreeding.cowEarTag || '-'} {selectedEtBreeding.cowName || ''}</Typography>
                        <Typography>遺伝的母牛・供卵牛：{selectedEtBreeding.donorCowEarTag || '-'} {selectedEtBreeding.donorCowName || ''}</Typography>
                        <Typography>父牛：{selectedEtBreeding.embryoSireName || '未登録'}</Typography>
                        <Typography variant="body2">子牛台帳では、母牛は供卵牛、受卵牛は代理母として分けて保存されます。</Typography>
                      </Stack>
                    </Alert>
                  )}
                </>
              )}

              <Typography variant="h6" fontWeight={800}>{motherSection}. 母牛と分娩日</Typography>
              <Grid container spacing={2}>
                <Grid item xs={12} md={4}>
                  <TextField label="母牛耳標番号" disabled={Boolean(plannedScheduleId)} fullWidth value={form.cowId || ''} onChange={(e) => updateMotherField('cowId', e.target.value)} placeholder="例：1234" />
                </Grid>
                <Grid item xs={12} md={8}>
                  <TextField label="母牛名" disabled={Boolean(plannedScheduleId)} fullWidth required value={form.cowName || ''} onChange={(e) => updateMotherField('cowName', e.target.value)} placeholder="例：はなこ" />
                </Grid>
                <Grid item xs={12} md={6}>
                  <TextField label="分娩予定日" type="date" fullWidth InputLabelProps={{ shrink: true }} value={form.expectedCalvingDate || ''} onChange={(e) => update('expectedCalvingDate', e.target.value)} />
                </Grid>
                <Grid item xs={12} md={6}>
                  <TextField label="実分娩日" type="date" fullWidth required InputLabelProps={{ shrink: true }} value={form.actualCalvingDate || ''} onChange={(e) => update('actualCalvingDate', e.target.value)} />
                </Grid>
              </Grid>
              {daysText && <Alert severity="info">予定日との差：{daysText}</Alert>}

              <Typography variant="h6" fontWeight={800}>{calfSection}. 子牛情報</Typography>
              <Grid container spacing={2}>
                <Grid item xs={12} md={5}>
                  <TextField label="子牛耳標番号" fullWidth value={form.calfName || ''} onChange={(e) => update('calfName', e.target.value)} placeholder="例：1234-1" helperText="耳標装着前は空欄のまま登録できます。" />
                </Grid>
                <Grid item xs={12} md={3}>
                  <TextField label="性別" select fullWidth value={form.calfSex || '不明'} onChange={(e) => update('calfSex', e.target.value)}>
                    {calfSexOptions.map((item) => <MenuItem key={item} value={item}>{formatSex(item)}</MenuItem>)}
                  </TextField>
                </Grid>
                <Grid item xs={12} md={4}>
                  <TextField label="出生体重" type="number" fullWidth value={form.birthWeightKg ?? ''} onChange={(e) => update('birthWeightKg', e.target.value)} InputProps={{ endAdornment: <Typography color="text.secondary">kg</Typography> }} inputProps={{ min: 0, step: 0.1 }} />
                </Grid>
              </Grid>

              <Typography variant="h6" fontWeight={800}>{resultSection}. 分娩結果と初乳確認</Typography>
              <Grid container spacing={2}>
                <Grid item xs={12} md={6}>
                  <TextField label="分娩結果" select fullWidth value={form.calvingResult || '自然分娩'} onChange={(e) => update('calvingResult', e.target.value)} helperText="帝王切開などは「外科的処置」にします。">
                    {calvingResultOptions.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}
                  </TextField>
                </Grid>
                <Grid item xs={12} md={6}>
                  <TextField label="初乳確認" select fullWidth value={form.colostrumStatus || '未確認'} onChange={(e) => update('colostrumStatus', e.target.value)}>
                    {colostrumStatusOptions.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}
                  </TextField>
                </Grid>
              </Grid>

              <TextField label="メモ" fullWidth multiline minRows={4} value={form.memo || ''} onChange={(e) => update('memo', e.target.value)} placeholder="自然分娩、初乳確認済み、難産で軽く牽引、獣医対応など" />
              <Alert severity="info">死産以外は、分娩記録の保存と同時に子牛台帳へ自動登録します。</Alert>
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                <Button type="submit" variant="contained" disabled={saving}>{saving ? '登録中...' : '分娩記録を登録'}</Button>
                <Button component={RouterLink} to={returnTo || '/calvings'} variant="outlined">戻る</Button>
              </Stack>
            </Stack>
          </Box>
        </CardContent>
      </Card>

      <Dialog open={resultDialog.open} maxWidth="sm" fullWidth>
        <DialogTitle>{resultDialog.title}</DialogTitle>
        <DialogContent>
          <Alert severity={resultDialog.success ? 'success' : 'error'} sx={{ mt: 1 }}>
            {resultDialog.message}
          </Alert>
        </DialogContent>
        <DialogActions>
          {plannedScheduleId && resultDialog.success && resultDialog.calfCreated && <Button onClick={() => navigate('/calves')}>子牛台帳を見る</Button>}
          <Button
            variant="contained"
            onClick={() => {
              if (!plannedScheduleId && resultDialog.success && resultDialog.calfCreated) {
                navigate('/calves');
                return;
              }
              if (resultDialog.success) {
                navigate(returnTo || '/calvings');
                return;
              }
              setResultDialog((prev) => ({ ...prev, open: false }));
            }}
          >
            {!plannedScheduleId && resultDialog.success && resultDialog.calfCreated ? '子牛台帳を見る' : resultDialog.success ? (plannedScheduleId ? '元の画面へ戻る' : '完了') : '入力画面へ戻る'}
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}

export default CalvingForm;