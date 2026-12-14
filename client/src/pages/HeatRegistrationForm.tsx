import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Alert,
  Button,
  Card,
  CardContent,
  Checkbox,
  FormControlLabel,
  Grid,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { CattlePicker } from '../components/CattlePicker';
import { createBreeding } from '../services/breedingApi';
import type { BreedingInput } from '../types/breeding';
import { getFarmSettings } from '../services/settingsApi';
import { calculateNextHeatExpectedDate } from '../utils/breeding';

const initialForm: BreedingInput = {
  cowEarTag: '',
  cowName: '',
  heatDate: '',
  estrusType: '',
  breedingMethod: '未選択',
  breedingStatus: '発情予定',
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

export function HeatRegistrationForm() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const targetNumber = searchParams.get('targetNumber') || '';
  const targetName = searchParams.get('targetName') || '';
  const heatDate = searchParams.get('heatDate') || '';
  const requestedReturnTo = searchParams.get('returnTo') || '';
  const returnTo = requestedReturnTo.startsWith('/cattle/') ? requestedReturnTo : '/breedings';
  const openedFromCattle = Boolean(targetNumber && targetName);

  const [form, setForm] = useState<BreedingInput>(() => ({
    ...initialForm,
    cowEarTag: targetNumber,
    cowName: targetName,
    heatDate,
  }));
  const [saving, setSaving] = useState(false);
  const [savedId, setSavedId] = useState<string | number | null>(null);
  const [cycleDays, setCycleDays] = useState(21);
  const [settingsReady, setSettingsReady] = useState(false);
  const [settingsError, setSettingsError] = useState('');
  const savingRef = useRef(false);

  useEffect(() => {
    let active = true;
    getFarmSettings()
      .then((settings) => {
        if (!active) return;
        const days = Number(settings.estrousCycleDays);
        setCycleDays(Number.isInteger(days) && days > 0 ? days : 21);
      })
      .catch(() => {
        if (active) setSettingsError('農場設定を取得できませんでした。発情周期は21日で計算します。');
      })
      .finally(() => { if (active) setSettingsReady(true); });
    return () => { active = false; };
  }, []);

  const nextHeatDate = form.heatDate ? calculateNextHeatExpectedDate(form.heatDate, cycleDays) : '';

  const setValue = (key: keyof BreedingInput, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const handleSave = async (action: 'only' | 'insemination' | 'transfer') => {
    if (savingRef.current || !settingsReady) return;
    const cowEarTag = openedFromCattle ? targetNumber : form.cowEarTag;
    const cowName = openedFromCattle ? targetName : form.cowName;
    if (!cowEarTag || !cowName) return alert('対象牛を選択してください');
    if (!form.heatDate) return alert('発情日を入力してください');
    if (!form.estrusType) return alert('発情区分を選択してください');

    savingRef.current = true;
    setSaving(true);
    try {
      const created = await createBreeding({
        ...form,
        cowEarTag,
        cowName,
        breedingMethod: '未選択',
        breedingStatus: '発情確認',
        // Heat-only records must schedule the next expected heat from the
        // observed heat date, using this farm's configured estrous cycle.
        // Do not invent insemination, pregnancy-check or calving dates.
        nextHeatExpectedDate: nextHeatDate,
      });
      setSavedId(created.id);
      if (action === 'only') {
        navigate(returnTo);
      } else {
        const params = new URLSearchParams({ returnTo });
        navigate(`/breedings/${created.id}/${action}?${params.toString()}`);
      }
    } catch (error) {
      alert(error instanceof Error ? error.message : '発情を保存できませんでした。');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const goToAction = (kind: 'insemination' | 'transfer') => {
    if (!savedId) return;
    const params = new URLSearchParams({ returnTo });
    navigate(`/breedings/${savedId}/${kind}?${params.toString()}`);
  };

  return (
    <Stack spacing={1.25}>
      <Typography variant="h5" fontWeight={800}>発情を登録</Typography>
      <Alert severity="info" sx={{ py: 0.5 }}>
        発情だけを記録するか、保存後に種付へ進むかを選べます。次回発情予定日は農場設定の発情周期から計算します。
      </Alert>

      <Card>
        <CardContent>
          <Stack spacing={1.5}>
            {openedFromCattle ? (
              <Card variant="outlined">
                <CardContent sx={{ py: 1, '&:last-child': { pb: 1 } }}>
                  <Grid container spacing={1} alignItems="center">
                    <Grid item xs={12} sm={3}><Typography fontWeight={900}>対象牛</Typography></Grid>
                    <Grid item xs={7} sm={5}><Typography variant="h6" fontWeight={900}>{targetName}</Typography></Grid>
                    <Grid item xs={5} sm={4}><Typography color="text.secondary">耳標番号：{targetNumber}</Typography></Grid>
                  </Grid>
                </CardContent>
              </Card>
            ) : (
              <CattlePicker breedingOnly
                onSelect={(cattle) => setForm((prev) => ({ ...prev, cowEarTag: cattle.earTag, cowName: cattle.name }))}
              />
            )}

            {!openedFromCattle && form.cowEarTag && form.cowName && (
              <Alert severity="success">対象牛：{form.cowName}（耳標 {form.cowEarTag}）</Alert>
            )}

            <Typography variant="h6" fontWeight={800}>発情</Typography>
            <Grid container spacing={1.25}>
              <Grid item xs={12} sm={6}>
                <TextField
                  label="発情日"
                  type="date"
                  value={form.heatDate}
                  onChange={(event) => setValue('heatDate', event.target.value)}
                  InputLabelProps={{ shrink: true }}
                  required
                  fullWidth
                />
              </Grid>
              <Grid item xs={12} sm={6}>
                <TextField
                  label="発情区分"
                  select
                  value={form.estrusType ?? ''}
                  onChange={(event) => setValue('estrusType', event.target.value)}
                  required
                  fullWidth
                >
                  <MenuItem value="">選択してください</MenuItem>
                  <MenuItem value="自然発情">自然発情</MenuItem>
                  <MenuItem value="繁殖治療による発情">繁殖治療による発情</MenuItem>
                </TextField>
              </Grid>
            </Grid>

            <Stack spacing={0.25}>
              <Typography variant="subtitle1" fontWeight={700}>発情兆候</Typography>
              <Stack direction="row" flexWrap="wrap" useFlexGap spacing={0.5}>
                {['粘液', 'スタンディング', '咆哮', '乗駕', '落ち着きがない', '外陰部の腫れ'].map((sign) => (
                  <FormControlLabel
                    key={sign}
                    label={sign}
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
              label="その他の発情兆候"
              value={form.estrusSignsOther ?? ''}
              onChange={(event) => setValue('estrusSignsOther', event.target.value)}
              placeholder="例：食欲低下、尾を上げる、他牛への接近など"
              fullWidth
            />

            {settingsError && <Alert severity="warning">{settingsError}</Alert>}
            {form.heatDate && (
              <Alert severity="info">
                次回発情予定：{nextHeatDate}（{form.heatDate}から{cycleDays}日後・予測）
              </Alert>
            )}

            <TextField
              label="メモ"
              value={form.note}
              onChange={(event) => setValue('note', event.target.value)}
              multiline
              minRows={2}
              fullWidth
            />

            {!savedId ? (
              <Stack spacing={1}>
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                  <Button variant="contained" size="large" onClick={() => handleSave('only')} disabled={saving || !settingsReady} fullWidth>
                    {saving ? '保存中...' : '発情だけ登録'}
                  </Button>
                  <Button variant="outlined" size="large" onClick={() => handleSave('insemination')} disabled={saving || !settingsReady} fullWidth>
                    発情を保存して種付へ
                  </Button>
                </Stack>
                <Button variant="text" size="medium" onClick={() => handleSave('transfer')} disabled={saving || !settingsReady}>
                  発情を保存して受精卵移植へ
                </Button>
                <Button variant="text" onClick={() => navigate(returnTo)} disabled={saving}>
                  保存せず戻る
                </Button>
              </Stack>
            ) : (
              <Stack spacing={1}>
                <Alert severity="success">発情を保存しました。必要な場合だけ次の作業へ進んでください。</Alert>
                <Grid container spacing={1}>
                  <Grid item xs={12} sm={6}>
                    <Button variant="contained" size="large" onClick={() => goToAction('insemination')} fullWidth>
                      種付を登録
                    </Button>
                  </Grid>
                  <Grid item xs={12} sm={6}>
                    <Button variant="outlined" size="large" onClick={() => goToAction('transfer')} fullWidth>
                      受精卵移植を登録
                    </Button>
                  </Grid>
                </Grid>
                <Button variant="text" onClick={() => navigate(returnTo)}>発情登録だけで終了</Button>
              </Stack>
            )}
          </Stack>
        </CardContent>
      </Card>
    </Stack>
  );
}

export default HeatRegistrationForm;
