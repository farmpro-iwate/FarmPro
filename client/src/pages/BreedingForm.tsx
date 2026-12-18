import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams, Link as RouterLink } from 'react-router-dom';
import { Alert, Button, Card, CardContent, Checkbox, FormControlLabel, Grid, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { BreedingInput } from '../types/breeding';
import { createBreeding, deleteBreeding, getBreeding, updateBreeding } from '../services/breedingApi';
import {
  calculateExpectedCalvingDate,
  calculateNextHeatExpectedDate,
  calculatePregnancyCheckExpectedDate
} from '../utils/breeding';
import { getFarmSettings } from '../services/settingsApi';
import { FarmSettings } from '../types/settings';
import { CattlePicker } from '../components/CattlePicker';
import { SireSearchField } from '../components/SireSearchField';
import { InseminatorSearchField } from '../components/InseminatorSearchField';
import { PartnerSearchField } from '../components/PartnerSearchField';

type Props = { mode: 'create' | 'edit' };

const initialForm: BreedingInput = {
  cowEarTag: '', cowName: '', heatDate: '', breedingMethod: '未選択', breedingStatus: '発情予定',
  inseminationDate: '', inseminationCost: '', bullName: '', bullMasterId: undefined, inseminatorName: '', inseminatorMasterId: undefined,
  transferPlannedDate: '', transferDate: '', transferCost: '', embryoCost: '', transferProcedureCost: '', transferOtherCost: '', transferCancelReason: '',
  embryoNumber: '', collectionDate: '', embryoType: '未選択', donorCowName: '', donorCowEarTag: '',
  embryoSireName: '', embryoSireMasterId: undefined, embryoGrade: '', strawNumber: '', supplierName: '', supplierMasterId: undefined,
  transferTechnician: '', transferTechnicianMasterId: undefined,
  nextHeatExpectedDate: '', pregnancyCheckExpectedDate: '', pregnancyCheckDate: '', pregnancyCheckCost: '', pregnancyResult: '未鑑定',
  recheckExpectedDate: '', expectedCalvingDate: '', note: ''
};

function normalizePregnancyResult(value: string) {
  if (value === '妊娠') return '受胎';
  if (value === '不受胎') return '空胎';
  return value || '未鑑定';
}

function normalizeSettings(data: FarmSettings): FarmSettings {
  return {
    ...data,
    bullMasters: Array.isArray(data.bullMasters) ? data.bullMasters : [],
    supplierMasters: Array.isArray(data.supplierMasters) ? data.supplierMasters : []
  };
}

export function BreedingForm({ mode }: Props) {
  const navigate = useNavigate();
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const targetNumber = searchParams.get('targetNumber') || '';
  const targetName = searchParams.get('targetName') || '';
  const requestedReturnTo = searchParams.get('returnTo') || '';
  const returnTo = requestedReturnTo === '/pregnancy-checks' || requestedReturnTo === '/calendar' || requestedReturnTo.startsWith('/cattle/')
    ? requestedReturnTo
    : '/breedings';
  const openedFromCattle = mode === 'create' && Boolean(targetNumber && targetName);

  const [form, setForm] = useState<BreedingInput>(initialForm);
  const [selectedCattleId,setSelectedCattleId]=useState<string>();
  const cardCattleId=returnTo.match(/^\/cattle\/([^/]+)$/)?.[1];
  const [cycleDays, setCycleDays] = useState(21);
  const [loading, setLoading] = useState(true);
  const [operationError, setOperationError] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const operationRef = useRef(false);

  useEffect(() => {
    async function load() {
      try {
        const loadedSettings = normalizeSettings(await getFarmSettings());
        setCycleDays(loadedSettings.estrousCycleDays || 21);
        if (mode === 'edit' && id) {
          const data = await getBreeding(id);
          setForm({ ...initialForm, ...data, pregnancyResult: normalizePregnancyResult(data.pregnancyResult) });
        } else if (openedFromCattle) {
          setForm((prev) => ({ ...prev, cowEarTag: targetNumber, cowName: targetName }));
        }
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [mode, id, openedFromCattle, targetNumber, targetName]);

  const breedingDate = form.breedingMethod === '受精卵移植' ? form.transferDate : form.inseminationDate;
  const scheduleBaseDate = form.breedingMethod === '受精卵移植' ? form.heatDate : form.inseminationDate;
  const pregnancyCheckBaseDate = scheduleBaseDate;
  const showPostBreedingSections = ['種付実施', '移植実施', '中止'].includes(form.breedingStatus);
  const activityName = form.breedingMethod === '種付'
    ? '種付'
    : form.breedingMethod === '受精卵移植'
      ? '受精卵移植'
      : '発情';
  const pageTitle = mode === 'edit' ? `${activityName}記録を編集` : `${activityName}を登録`;

  useEffect(() => {
    // Preserve persisted dates when opening an existing record for editing.
    // Automatic schedule calculation remains available for new records only.
    if (mode === 'edit' || !breedingDate) return;
    setForm((prev) => ({
      ...prev,
      nextHeatExpectedDate: scheduleBaseDate
        ? calculateNextHeatExpectedDate(scheduleBaseDate, cycleDays)
        : prev.nextHeatExpectedDate,
      pregnancyCheckExpectedDate: pregnancyCheckBaseDate
        ? calculatePregnancyCheckExpectedDate(pregnancyCheckBaseDate, cycleDays)
        : prev.pregnancyCheckExpectedDate,
      expectedCalvingDate: scheduleBaseDate
        ? calculateExpectedCalvingDate(scheduleBaseDate)
        : prev.expectedCalvingDate
    }));
  }, [mode, breedingDate, scheduleBaseDate, pregnancyCheckBaseDate, cycleDays]);

  const etDateDifferences = mode === 'edit' && form.breedingMethod === '受精卵移植' && form.heatDate
    ? ([
        ['次回発情予定日', form.nextHeatExpectedDate, calculateNextHeatExpectedDate(form.heatDate, cycleDays)],
        ['妊娠鑑定予定日', form.pregnancyCheckExpectedDate, calculatePregnancyCheckExpectedDate(form.heatDate, cycleDays)],
        ['分娩予定日', form.expectedCalvingDate, calculateExpectedCalvingDate(form.heatDate)],
      ] as const).filter(([, saved, calculated]) => Boolean(saved) && saved !== calculated)
    : [];

  const setValue = (key: keyof BreedingInput, value: string) => {
    if (key==='cowEarTag' || key==='cowName') setSelectedCattleId(undefined);
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const handleSubmit = async () => {
    if (operationRef.current) return;
    setOperationError('');
    const submitForm: BreedingInput = openedFromCattle
      ? {
          ...form,
          cowEarTag: targetNumber,
          cowName: targetName,
          breedingStatus: form.heatDate ? '発情確認' : '発情予定'
        }
      : form;
    if (!submitForm.cowEarTag || !submitForm.cowName) return alert('耳標番号と牛名は必須です');
    if (submitForm.breedingMethod === '受精卵移植' && submitForm.breedingStatus === '移植実施' && !submitForm.transferDate) {
      return alert('移植実施の場合は移植実施日を入力してください');
    }
    if (submitForm.breedingMethod === '受精卵移植' && submitForm.breedingStatus === '中止' && !submitForm.transferCancelReason) {
      return alert('移植中止の理由を入力してください');
    }
    for (const [label, rawValue] of [
      ['人工授精・種付費', submitForm.inseminationCost],
      ['受精卵代', submitForm.embryoCost],
      ['移植料', submitForm.transferProcedureCost],
      ['その他ET費', submitForm.transferOtherCost],
      ['妊娠鑑定費', submitForm.pregnancyCheckCost],
    ] as const) {
      if (!rawValue?.trim()) continue;
      const amount = Number(rawValue);
      if (!Number.isFinite(amount) || amount < 0) return alert(`${label}は0以上の数字で入力してください`);
    }
    const legacyEtCost = Number(submitForm.transferCost || 0);
    const newEtBreakdown = Number(submitForm.embryoCost || 0)
      + Number(submitForm.transferProcedureCost || 0)
      + Number(submitForm.transferOtherCost || 0);
    if (submitForm.breedingMethod === '受精卵移植' && legacyEtCost > 0 && newEtBreakdown > 0) {
      return alert('旧ET費のある記録では、新しい費用内訳を同時保存できません。過去の経費を保護するため、入力内容は保存されていません。');
    }
    operationRef.current = true;
    setSaving(true);
    try {
      if (mode === 'create') {
        await createBreeding(submitForm,selectedCattleId || (openedFromCattle && cardCattleId ? decodeURIComponent(cardCattleId) : undefined));
      } else if (id) {
        const latest = await getBreeding(id);
        const protectedSubmitForm: BreedingInput = {
          ...submitForm,
          pregnancyCheckDate: submitForm.pregnancyCheckDate || latest.pregnancyCheckDate || '',
          pregnancyCheckCost: submitForm.pregnancyCheckCost || latest.pregnancyCheckCost || '',
          pregnancyResult:
            submitForm.pregnancyResult === '未鑑定' && latest.pregnancyResult && latest.pregnancyResult !== '未鑑定'
              ? latest.pregnancyResult
              : submitForm.pregnancyResult,
          recheckExpectedDate: submitForm.recheckExpectedDate || latest.recheckExpectedDate || '',
        };
        await updateBreeding(id, protectedSubmitForm);
      }
      navigate(mode === 'edit' ? returnTo : (openedFromCattle ? returnTo : '/breedings'));
    } catch (cause) {
      setOperationError(cause instanceof Error ? cause.message : '繁殖記録の保存を確認できませんでした。入力内容と通信状態を確認してください。');
    } finally {
      operationRef.current = false;
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (operationRef.current || mode !== 'edit' || !id) return;
    if (!window.confirm('この繁殖記録を削除しますか？\n関連する予定表示にも影響します。')) return;
    operationRef.current = true;
    setDeleting(true);
    setOperationError('');
    try {
      await deleteBreeding(id);
      navigate(returnTo);
    } catch (cause) {
      setOperationError(cause instanceof Error && !(cause instanceof TypeError)
        ? cause.message : '繁殖記録の削除を確認できませんでした。通信状態を確認して、もう一度お試しください。');
    } finally {
      operationRef.current = false;
      setDeleting(false);
    }
  };

  if (loading) return <Typography>読み込み中...</Typography>;

  return (
    <Stack spacing={openedFromCattle ? 0.75 : 1.25}>
      <Typography variant="h5" fontWeight={800}>{pageTitle}</Typography>
      {operationError && <Alert severity="error">{operationError}</Alert>}
      <Alert severity="info" sx={{ py: 0.25 }}>
        発情予定だけでも保存できます。種付・移植後の予定日は、農場設定の発情周期{cycleDays}日を基準に自動計算します。
      </Alert>

      {etDateDifferences.length > 0 && (
        <Alert severity="warning" sx={{ py: 0.5 }}>
          保存済みのET予定日と発情日基準の計算結果に差があります。表示のみの確認です。予定日は自動変更しません。
          {etDateDifferences.map(([label, saved, calculated]) => (
            <Typography key={label} variant="body2">{label}：保存済み {saved} ／ 発情日基準 {calculated}</Typography>
          ))}
        </Alert>
      )}

      <Card>
        <CardContent sx={{ p: openedFromCattle ? { xs: 1, sm: 1.25 } : { xs: 1.5, sm: 2 }, '&:last-child': { pb: openedFromCattle ? { xs: 1, sm: 1.25 } : { xs: 1.5, sm: 2 } } }}>
          <Stack spacing={openedFromCattle ? 1 : 1.5}>
            {openedFromCattle ? (
              <Card variant="outlined">
                <CardContent sx={{ py: 0.75, px: 1.25, '&:last-child': { pb: 0.75 } }}>
                  <Grid container spacing={0.75} alignItems="center">
                    <Grid item xs={12} sm={3}><Typography fontWeight={900}>対象牛</Typography></Grid>
                    <Grid item xs={7} sm={5}><Typography variant="h6" fontWeight={900}>{targetName}</Typography></Grid>
                    <Grid item xs={5} sm={4}><Typography color="text.secondary">耳標番号：{targetNumber}</Typography></Grid>
                  </Grid>
                </CardContent>
              </Card>
            ) : mode === 'create' ? (
              <CattlePicker breedingOnly onSelect={(cattle) => { setSelectedCattleId(String(cattle.id)); setForm((prev) => ({ ...prev, cowEarTag: cattle.earTag, cowName: cattle.name })); }} />
            ) : null}

            {!openedFromCattle && (
              <Grid container spacing={1.25}>
                <Grid item xs={12} sm={6}><TextField label="耳標番号" value={form.cowEarTag} onChange={(e) => setValue('cowEarTag', e.target.value)} required fullWidth /></Grid>
                <Grid item xs={12} sm={6}><TextField label="牛名" value={form.cowName} onChange={(e) => setValue('cowName', e.target.value)} required fullWidth /></Grid>
              </Grid>
            )}

            {openedFromCattle ? (
              <Grid container spacing={0.75}>
                <Grid item xs={12} md={6}>
                  <Typography variant="h6" fontWeight={800} sx={{ mb: 0.75 }}>登録する内容</Typography>
                  <TextField size="small" label="繁殖方法" select value={form.breedingMethod} onChange={(e) => setValue('breedingMethod', e.target.value)} fullWidth>
                    <MenuItem value="未選択">未選択</MenuItem><MenuItem value="種付">種付</MenuItem><MenuItem value="受精卵移植">受精卵移植</MenuItem>
                  </TextField>
                </Grid>
                <Grid item xs={12} md={6}>
                  <Typography variant="h6" fontWeight={800} sx={{ mb: 0.75 }}>発情・実施状況</Typography>
                  <TextField size="small" label="実際の発情日" type="date" value={form.heatDate} onChange={(e) => setValue('heatDate', e.target.value)} InputLabelProps={{ shrink: true }} fullWidth />
                </Grid>
              </Grid>
            ) : (
              <>
                <Typography variant="h6" fontWeight={800}>登録する内容</Typography>
                <Grid container spacing={1.25}>
                  <Grid item xs={12} sm={6}>
                    <TextField label="繁殖方法" select value={form.breedingMethod} onChange={(e) => setValue('breedingMethod', e.target.value)} fullWidth>
                      <MenuItem value="未選択">未選択</MenuItem><MenuItem value="種付">種付</MenuItem><MenuItem value="受精卵移植">受精卵移植</MenuItem>
                    </TextField>
                  </Grid>
                  <Grid item xs={12} sm={6}>
                    <TextField label="現在の段階" select value={form.breedingStatus} onChange={(e) => setValue('breedingStatus', e.target.value)} fullWidth>
                      <MenuItem value="発情予定">発情予定</MenuItem><MenuItem value="発情確認">発情確認</MenuItem><MenuItem value="種付予定">種付予定</MenuItem><MenuItem value="種付実施">種付実施</MenuItem><MenuItem value="移植予定">移植予定</MenuItem><MenuItem value="移植実施">移植実施</MenuItem><MenuItem value="中止">中止</MenuItem>
                    </TextField>
                  </Grid>
                </Grid>

                <Typography variant="h6" fontWeight={800}>発情・実施状況</Typography>
                <TextField label="実際の発情日" type="date" value={form.heatDate} onChange={(e) => setValue('heatDate', e.target.value)} InputLabelProps={{ shrink: true }} fullWidth />
              </>
            )}

            <Stack spacing={0.15}>
              <Typography variant="subtitle1" fontWeight={700}>発情兆候</Typography>
              <Stack direction="row" flexWrap="wrap" useFlexGap spacing={0.1}>
                {['粘液', 'スタンディング', '咆哮', '乗駕', '落ち着きがない', '外陰部の腫れ'].map((sign) => (
                  <FormControlLabel
                    key={sign}
                    label={sign}
                    sx={{ mr: 0.75, my: -0.35 }}
                    control={
                      <Checkbox
                        size="small"
                        checked={(form.estrusSigns ?? []).includes(sign)}
                        onChange={(event) => {
                          setForm((prev) => {
                            const current = prev.estrusSigns ?? [];
                            const estrusSigns = event.target.checked
                              ? [...current, sign]
                              : current.filter((item) => item !== sign);
                            return { ...prev, estrusSigns };
                          });
                        }}
                      />
                    }
                  />
                ))}
              </Stack>
            </Stack>

            <TextField
              size={openedFromCattle ? 'small' : 'medium'}
              label="その他の発情兆候"
              value={form.estrusSignsOther ?? ''}
              onChange={(event) => setValue('estrusSignsOther', event.target.value)}
              placeholder="例：食欲低下、尾を上げる、他牛への接近など"
              fullWidth
            />

            {form.breedingMethod === '種付' && (
              <Grid container spacing={1.25}>
                <Grid item xs={12} sm={3}><TextField label="種付・授精日" type="date" value={form.inseminationDate} onChange={(e) => setValue('inseminationDate', e.target.value)} InputLabelProps={{ shrink: true }} fullWidth /></Grid>
                <Grid item xs={12} sm={3}>
                  <SireSearchField value={form.bullName} masterId={form.bullMasterId} onChange={(name, id) => { setValue('bullName', name); setForm((prev) => ({ ...prev, bullMasterId: id })); }} label="種雄牛" required={false} />
                </Grid>
                <Grid item xs={12} sm={3}>
                  <InseminatorSearchField value={form.inseminatorName} masterId={form.inseminatorMasterId} onChange={(name, id) => { setValue('inseminatorName', name); setForm((prev) => ({ ...prev, inseminatorMasterId: id })); }} />
                </Grid>
                <Grid item xs={12} sm={3}>
                  <TextField label="人工授精・種付費（円）" type="number" value={form.inseminationCost || ''} onChange={(e) => setValue('inseminationCost', e.target.value)} inputProps={{ min: 0, step: 1 }} fullWidth />
                </Grid>
              </Grid>
            )}

            {form.breedingMethod === '受精卵移植' && (
              <Stack spacing={1.25}>
                <Typography variant="h6" fontWeight={800}>受精卵移植</Typography>
                <Alert severity="info" sx={{ py: 0.25 }}>受卵牛は上の対象牛です。供卵牛と父牛は子牛の血統情報として分けて記録します。</Alert>
                <Grid container spacing={1.25}>
                  <Grid item xs={12} sm={4}><TextField label="移植予定日" type="date" value={form.transferPlannedDate} onChange={(e) => setValue('transferPlannedDate', e.target.value)} InputLabelProps={{ shrink: true }} fullWidth /></Grid>
                  <Grid item xs={12} sm={4}><TextField label="移植実施日" type="date" value={form.transferDate} onChange={(e) => setValue('transferDate', e.target.value)} InputLabelProps={{ shrink: true }} fullWidth /></Grid>
                  <Grid item xs={12} sm={4}><TextField label="移植手数料（円）" type="number" value={form.transferProcedureCost ?? ''} onChange={(e) => setValue('transferProcedureCost', e.target.value)} inputProps={{ min: 0, step: 1 }} fullWidth /></Grid>
                  <Grid item xs={12} sm={4}><TextField label="受精卵代（円）" type="number" value={form.embryoCost ?? ''} onChange={(e) => setValue('embryoCost', e.target.value)} inputProps={{ min: 0, step: 1 }} fullWidth /></Grid>
                  <Grid item xs={12} sm={4}><TextField label="ET費合計（円・自動計算）" value={((Number(form.transferProcedureCost || 0) || 0) + (Number(form.embryoCost || 0) || 0)).toLocaleString('ja-JP')} InputProps={{ readOnly: true }} helperText="移植手数料＋受精卵代。旧ET費は含みません。" fullWidth /></Grid>
                  {Boolean(form.transferCost) && <Grid item xs={12}><TextField label="旧ET費（保存済・変更なし）" value={form.transferCost} InputProps={{ readOnly: true }} helperText="過去の金額を保護するため表示しています。新しい2項目には自動振り分けしません。" fullWidth /></Grid>}
                  <Grid item xs={12} sm={6}><TextField label="受精卵番号・管理番号" value={form.embryoNumber} onChange={(e) => setValue('embryoNumber', e.target.value)} fullWidth /></Grid>
                  <Grid item xs={12} sm={3}><TextField label="採卵日" type="date" value={form.collectionDate} onChange={(e) => setValue('collectionDate', e.target.value)} InputLabelProps={{ shrink: true }} fullWidth /></Grid>
                  <Grid item xs={12} sm={3}><TextField label="受精卵区分" select value={form.embryoType} onChange={(e) => setValue('embryoType', e.target.value)} fullWidth><MenuItem value="未選択">未選択</MenuItem><MenuItem value="新鮮卵">新鮮卵</MenuItem><MenuItem value="凍結卵">凍結卵</MenuItem></TextField></Grid>
                  <Grid item xs={12} sm={6}><TextField label="供卵牛名（遺伝的母牛）" value={form.donorCowName} onChange={(e) => setValue('donorCowName', e.target.value)} fullWidth /></Grid>
                  <Grid item xs={12} sm={6}><TextField label="供卵牛耳標番号" value={form.donorCowEarTag} onChange={(e) => setValue('donorCowEarTag', e.target.value)} fullWidth /></Grid>
                  <Grid item xs={12} sm={6}><SireSearchField value={form.embryoSireName} masterId={form.embryoSireMasterId} onChange={(name, id) => { setValue('embryoSireName', name); setForm((prev) => ({ ...prev, embryoSireMasterId: id })); }} label="受精卵の父牛" required={false} /></Grid>
                  <Grid item xs={12} sm={3}><TextField label="受精卵ランク・品質" value={form.embryoGrade} onChange={(e) => setValue('embryoGrade', e.target.value)} fullWidth /></Grid>
                  <Grid item xs={12} sm={3}><TextField label="ストロー番号" value={form.strawNumber} onChange={(e) => setValue('strawNumber', e.target.value)} fullWidth /></Grid>
                  <Grid item xs={12} sm={6}><PartnerSearchField label="購入先・所有者" value={form.supplierName} masterId={form.supplierMasterId} onChange={(name, id) => { setValue('supplierName', name); setForm((prev) => ({ ...prev, supplierMasterId: id })); }} /></Grid>
                  <Grid item xs={12} sm={6}><InseminatorSearchField label="移植担当者" value={form.transferTechnician} masterId={form.transferTechnicianMasterId} onChange={(name, id) => { setValue('transferTechnician', name); setForm((prev) => ({ ...prev, transferTechnicianMasterId: id })); }} /></Grid>
                </Grid>
                {form.breedingStatus === '中止' && <TextField label="移植中止理由" value={form.transferCancelReason} onChange={(e) => setValue('transferCancelReason', e.target.value)} placeholder="発情状態、黄体状態、体調、獣医師判断など" required fullWidth />}
              </Stack>
            )}

            {returnTo === '/pregnancy-checks' && (
              <TextField
                label="妊娠鑑定費（円）"
                type="number"
                value={form.pregnancyCheckCost || ''}
                onChange={(e) => setValue('pregnancyCheckCost', e.target.value)}
                inputProps={{ min: 0, step: 1 }}
                fullWidth
              />
            )}

            {showPostBreedingSections && (
              <Stack spacing={1.25}>
                <Typography variant="h6" fontWeight={800}>{mode === 'edit' ? '保存済みの予定日' : '自動計算される予定'}</Typography>
                <Grid container spacing={1.25}>
                  <Grid item xs={12} sm={6}><TextField label="次回発情予定日" type="date" value={form.nextHeatExpectedDate} onChange={(e) => setValue('nextHeatExpectedDate', e.target.value)} InputLabelProps={{ shrink: true }} helperText={form.breedingMethod === '受精卵移植' ? `発情日から発情周期${cycleDays}日後。` : `実施日から発情周期${cycleDays}日後。`} fullWidth /></Grid>
                  <Grid item xs={12} sm={6}><TextField label="妊娠鑑定予定日" type="date" value={form.pregnancyCheckExpectedDate} onChange={(e) => setValue('pregnancyCheckExpectedDate', e.target.value)} InputLabelProps={{ shrink: true }} helperText={form.breedingMethod === '受精卵移植' ? `発情日から${cycleDays * 2}日後。` : `実施日から${cycleDays * 2}日後。`} fullWidth /></Grid>
                  <Grid item xs={12} sm={6}><TextField label="分娩予定日" type="date" value={form.expectedCalvingDate} onChange={(e) => setValue('expectedCalvingDate', e.target.value)} InputLabelProps={{ shrink: true }} helperText={form.breedingMethod === '受精卵移植' ? '発情日から自動計算します。' : '実施日から自動計算します。'} fullWidth /></Grid>
                </Grid>
              </Stack>
            )}

            <TextField size={openedFromCattle ? 'small' : 'medium'} label="メモ" value={form.note} onChange={(e) => setValue('note', e.target.value)} multiline minRows={openedFromCattle ? 1 : 2} fullWidth />
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={openedFromCattle ? 0.75 : 1}>
              <Button variant="contained" size={openedFromCattle ? 'medium' : 'large'} onClick={handleSubmit} disabled={saving || deleting} fullWidth>{saving ? '保存中...' : '保存'}</Button>
              <Button component={RouterLink} to={mode === 'edit' ? returnTo : (openedFromCattle ? returnTo : '/breedings')} variant="outlined" size={openedFromCattle ? 'medium' : 'large'} fullWidth>戻る</Button>
              {mode === 'edit' && <Button color="error" variant="outlined" size="large" onClick={handleDelete} disabled={saving || deleting} fullWidth>{deleting ? '削除中...' : '削除'}</Button>}
            </Stack>
          </Stack>
        </CardContent>
      </Card>
    </Stack>
  );
}
