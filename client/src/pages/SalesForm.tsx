import { loadPlannedExecution, plannedExecutionReturnTo, possibleSaleConflict, matchesPlannedRecord, type PlannedContext } from '../services/plannedCattleExecution';
import {bindNewSaleAnimal} from '../services/saleAnimalLink';
import { FormEvent, useEffect, useMemo, useState } from 'react';
import { Link as RouterLink, useNavigate, useSearchParams } from 'react-router-dom';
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
  Typography
} from '@mui/material';
import { createSale, updateSale, getSalesList, emptySaleInput, SaleInput, SaleStatus, TargetType, type SaleRecord } from '../services/salesApi';
import { getOrCreateSaleCostSnapshot } from '../services/saleCostSnapshot';
import { getCalfList, markCalfSold } from '../services/calfApi';
import { getTreatmentList } from '../services/treatmentApi';
import { PartnerSearchField } from '../components/PartnerSearchField';
import type { Calf } from '../types/calf';
import type { Treatment } from '../types/treatment';
import { useAiRecordFormDraft } from '../ai/useAiRecordFormDraft';
import { getAiRecordFormValues } from '../ai/recordFormDraft';
import { AiRecordDraftNotice } from '../components/AiRecordDraftNotice';
import { isAnimalDeceased } from '../utils/animalLifecycle';
import { SaleStatementImport } from '../components/SaleStatementImport';
import { getStoredAuthUser } from '../services/authClient';
import { getSaleStatementTargetErrors, normalizeSaleStatementCandidate, validateSaleStatementCandidate, type SaleStatementCandidate } from '../utils/saleStatementImport';
import { createSaleStatementHandoff, saleStatementTargetKey } from '../utils/saleStatementHandoff';
import { isSameSaleAnimal } from '../utils/saleDuplicateGuard';
import { findMatchingPlannedSales, promotePlannedSaleInput } from '../utils/salePlanPromotion';

const targetTypes: TargetType[] = ['子牛', '成牛', 'その他'];
const statuses: SaleStatus[] = ['出荷予定', '出荷済み', '販売済み', '取消'];
const breedingCowSaleRoutes = ['肥育してから販売・出荷', '即座に販売・出荷'] as const;
type BreedingCowSaleRoute = typeof breedingCowSaleRoutes[number] | '';

function todayText() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function calfOptionLabel(calf: Calf) {
  const name = calf.name && calf.name !== '耳標未装着' ? calf.name : '子牛';
  const number = calf.calfNumber?.startsWith('TEMP-') ? '耳標未装着' : calf.calfNumber || '耳標未装着';
  return `${name} / ${number} / ${calf.birthday || '生年月日未登録'}`;
}

export function SalesForm() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const hasLinkedInput = ['source', 'targetNumber', 'targetName', 'targetType', 'sex', 'birthday', 'motherName',
    'calfId', 'cattleId', 'calvingId', 'motherCowId'].some((key) => Boolean(searchParams.get(key)?.trim()));
  const aiDraft = useAiRecordFormDraft('sale', !hasLinkedInput);
  const linkedTargetNumber = searchParams.get('targetNumber') ?? '';
  const linkedTargetName = searchParams.get('targetName') ?? '';
  const linkedTargetType = searchParams.get('targetType') as TargetType | null;
  const linkedSex = searchParams.get('sex') ?? '';
  const linkedBirthday = searchParams.get('birthday') ?? '';
  const linkedMotherName = searchParams.get('motherName') ?? '';
  const linkedCalfId = searchParams.get('calfId') ?? '';
  const linkedCattleId = searchParams.get('cattleId') ?? '';
  const linkedCalvingId = searchParams.get('calvingId') ?? '';
  const linkedMotherCowId = searchParams.get('motherCowId') ?? '';
  const source = searchParams.get('source') ?? '';
  const openedForStatement = source === 'sale-statement';
  const plannedScheduleId=searchParams.get('plannedScheduleId') || '';
  const returnTo = plannedScheduleId ? plannedExecutionReturnTo(searchParams.get('returnTo') || '', '/sales') : searchParams.get('returnTo') ?? '';
  const openedFromCalf = !aiDraft.draft && source === 'calf';
  const openedFromAnimal = !aiDraft.draft && Boolean(linkedTargetNumber) && !openedFromCalf;
  const [saleRoute, setSaleRoute] = useState<BreedingCowSaleRoute>(plannedScheduleId ? '即座に販売・出荷' : '');
  const [aiUnlistedCalfConfirmed, setAiUnlistedCalfConfirmed] = useState(false);
  const [form, setForm] = useState<SaleInput>(() => aiDraft.draft ? {
    ...emptySaleInput,
    ...getAiRecordFormValues<SaleInput>(aiDraft.draft),
    // A candidate's visible number is not a local ledger ID. The user selects
    // an existing calf below, or explicitly confirms an unlisted past record.
    calfId: '', cattleId: '', calvingId: '', motherCowId: '',
  } : ({
    ...emptySaleInput,
    ...(plannedScheduleId ? {status:'出荷済み' as const} : {}),
    targetType: openedFromCalf ? '子牛' : openedFromAnimal ? '成牛' : linkedTargetType || emptySaleInput.targetType,
    targetNumber: linkedTargetNumber,
    targetName: linkedTargetName,
    sex: linkedSex,
    birthday: linkedBirthday,
    motherName: linkedMotherName,
    calfId: linkedCalfId,
    cattleId: linkedCattleId,
    calvingId: linkedCalvingId,
    motherCowId: linkedMotherCowId,
  }));
  const [calves, setCalves] = useState<Calf[]>([]);
  const [treatments, setTreatments] = useState<Treatment[]>([]);
  const [saving, setSaving] = useState(false);
  const [existingPlannedSale, setExistingPlannedSale] = useState<SaleRecord | null>(null);
  const [error, setError] = useState('');
  const [formOwner] = useState(() => getStoredAuthUser());
  const [statementOwner, setStatementOwner] = useState<{ farmId: string; userId: string } | null>(null);
  const [statementDraft, setStatementDraft] = useState<{
    candidate: SaleStatementCandidate; farmId: string; userId: string; targetKey: string;
  } | null>(null);
  const [savedStatementSaleId, setSavedStatementSaleId] = useState('');
  const [existingStatementSales, setExistingStatementSales] = useState<SaleRecord[]>([]);

  const selectedCalf = calves.find((calf) => String(calf.id) === form.calfId);
  const statementTarget = {
    targetNumber: form.targetNumber, targetName: form.targetName,
    identificationNumber: selectedCalf?.identificationNumber,
  };
  const statementTargetChanged = Boolean(statementDraft && statementDraft.targetKey !== saleStatementTargetKey(form));

  function assertCurrentInput() {
    aiDraft.assertCurrent();
    if (!statementOwner) return;
    const owner = getStoredAuthUser();
    if (!owner?.farmId || owner.farmId !== statementOwner.farmId || (owner.id || '') !== statementOwner.userId) {
      throw new Error('ログイン中の農場が変わりました。画面を開き直してください。');
    }
  }

  function applySaleStatement(value: SaleStatementCandidate) {
    const owner = getStoredAuthUser();
    if (!owner?.farmId) { setError('ログイン状態を確認してから読み取ってください。'); return; }
    if (!formOwner?.farmId || owner.farmId !== formOwner.farmId || (owner.id || '') !== (formOwner.id || '')) {
      setError('ログイン中の農場が変わりました。画面を開き直してください。'); return;
    }
    const candidate = normalizeSaleStatementCandidate(value);
    const check = validateSaleStatementCandidate(candidate);
    const errors = [...check.errors, ...getSaleStatementTargetErrors(candidate, statementTarget)];
    if (errors.length) { setError(errors.join(' / ')); return; }
    setError('');
    setExistingStatementSales([]);
    setStatementOwner({ farmId: owner.farmId, userId: owner.id || '' });
    setStatementDraft({ candidate, farmId: owner.farmId, userId: owner.id || '', targetKey: saleStatementTargetKey(form) });
    setForm((previous) => ({
      ...previous,
      saleDate: candidate.saleDate || previous.saleDate,
      marketName: candidate.marketName || previous.marketName,
      saleWeight: candidate.saleWeightKg || previous.saleWeight,
      salePrice: String(check.grossYen),
      status: '販売済み',
    }));
  }

  useEffect(() => {
    void Promise.all([
      getTreatmentList().then(setTreatments).catch(() => setTreatments([])),
      getCalfList().then((items) => setCalves(
        items.filter((calf) =>
          calf.managementStatus !== '販売済み' &&
          !isAnimalDeceased(calf) &&
          calf.managementStatus !== '牛台帳へ移行済み'
        )
      )).catch(() => setCalves([])),
    ]);
  }, []);

  const withdrawalEndDate = useMemo(() => {
    const target = form.targetNumber.trim();
    if (!target) return '';
    return treatments
      .filter((item) => item.targetNumber === target && Boolean(item.withdrawalEndDate))
      .map((item) => item.withdrawalEndDate)
      .sort((a, b) => b.localeCompare(a))[0] || '';
  }, [form.targetNumber, treatments]);

  const isCurrentlyInWithdrawal = Boolean(withdrawalEndDate && todayText() <= withdrawalEndDate);
  const plannedShipDate = form.shippingDate || form.shippingPlanDate || form.saleDate;
  const isPlannedBeforeWithdrawalEnd = Boolean(withdrawalEndDate && plannedShipDate && plannedShipDate <= withdrawalEndDate);

  function update<K extends keyof SaleInput>(key: K, value: SaleInput[K]) {
    setExistingStatementSales([]);
    if (aiDraft.draft && ['targetType', 'targetNumber', 'targetName'].includes(key)) {
      setAiUnlistedCalfConfirmed(false);
      setForm((prev) => ({ ...prev, [key]: value, calfId: '', cattleId: '', calvingId: '', motherCowId: '' }));
      return;
    }
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function selectCalf(calfId: string) {
    setExistingStatementSales([]);
    const calf = calves.find((item) => String(item.id) === calfId);
    if (!calf) {
      if (aiDraft.draft) {
        setAiUnlistedCalfConfirmed(false);
        setForm((prev) => ({ ...prev, calfId: '', cattleId: '', calvingId: '', motherCowId: '' }));
      }
      return;
    }
    setAiUnlistedCalfConfirmed(false);
    setForm((prev) => ({
      ...prev,
      targetType: '子牛',
      targetNumber: calf.calfNumber?.startsWith('TEMP-') ? '' : calf.calfNumber || '',
      targetName: calf.name === '耳標未装着' ? '' : calf.name || '',
      sex: calf.sex || '',
      birthday: calf.birthday || '',
      motherName: calf.motherName || '',
      calfId: String(calf.id),
      cattleId: '',
      calvingId: String(calf.calvingId || ''),
      motherCowId: String(calf.recipientCowId || calf.motherCowId || ''),
    }));
  }

  function updateSaleRoute(value: BreedingCowSaleRoute) {
    setSaleRoute(value);
    setForm((prev) => {
      const routeReasons = breedingCowSaleRoutes.map((item) => `繁殖不能・${item}`);
      const existingReason = prev.reason.trim();
      const reasonWithoutRoute = routeReasons.includes(existingReason as typeof routeReasons[number]) ? '' : existingReason;
      return {
        ...prev,
        reason: value ? `繁殖不能・${value}` : reasonWithoutRoute,
        status: value === '即座に販売・出荷' && prev.status === '出荷予定' ? '出荷済み' : prev.status,
      };
    });
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError('');
    setExistingPlannedSale(null);
    if (saving || savedStatementSaleId) return;

    if (statementDraft) {
      const check = validateSaleStatementCandidate(statementDraft.candidate);
      const errors = [...check.errors, ...getSaleStatementTargetErrors(statementDraft.candidate, {
        ...statementTarget, salePrice: form.salePrice, saleDate: form.saleDate,
      })];
      if (statementTargetChanged || errors.length || form.status !== '販売済み') {
        setError('対象の牛・販売日・販売金額・状態が変わっています。「精算書から入力」で内容を確認し直すか、手入力に戻してください。');
        return;
      }
    }

    if (!form.targetNumber.trim() && !form.targetName.trim()) {
      setError('対象番号または対象名を入力してください。');
      return;
    }

    if (aiDraft.draft && form.targetType === '子牛' && !form.calfId && !aiUnlistedCalfConfirmed) {
      setError('対象子牛を台帳から選択するか、台帳にない子牛として記録することを確認してください。');
      return;
    }

    if (openedFromAnimal && !saleRoute) {
      setError('販売・出荷までの進め方を選択してください。');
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
    let createdStatementSaleId = '';
    try {
      assertCurrentInput();
      const existingSales = plannedScheduleId || statementDraft || (form.targetType === '子牛' && form.status === '販売済み')
        ? await getSalesList({ requireCloudSync: true }) : [];
      assertCurrentInput();

      let sourceScheduleId = '';
      let plannedLedger: PlannedContext['ledger'] | undefined;
      if (plannedScheduleId) {
        const context=await loadPlannedExecution(plannedScheduleId,'shipping');
        const targetId=context.target.kind==='calf'?form.calfId:form.cattleId;
        if (String(context.target.animal.id)!==targetId || !matchesPlannedRecord(context,form)) throw new Error('予定と出荷対象が一致しません。予定を開き直してください。');
        if (existingSales.some(row=>possibleSaleConflict(context,row))) throw new Error('関連する出荷・販売記録があります。予定から開き直してください。');
        if (statementDraft || !['出荷済み','販売済み'].includes(form.status) || !form.shippingDate) throw new Error('出荷の実施日と状態を確認してください。');
        sourceScheduleId=context.reference;
        plannedLedger=context.ledger;
      }
      const confirmedInput={...form,...(sourceScheduleId ? {sourceScheduleId} : {}),...(form.targetType==='子牛'?bindNewSaleAnimal(form,plannedLedger?.calves || calves,plannedLedger?.cattle || []):{})};
      // A previously completed sale always takes priority over any still-active plan.
      if (statementDraft) {
        const soldMatches = existingSales.filter(row => {
          if (row.status !== '販売済み' || row.targetType !== form.targetType) return false;
          return isSameSaleAnimal(row,confirmedInput);
        });
        if (soldMatches.length) {
          setExistingStatementSales(soldMatches);
          setError('同じ牛の販売済み記録があります。二重販売を防ぐため、既存の販売精算を確認してください。');
          return;
        }
      }

      const plannedMatches = findMatchingPlannedSales(existingSales, confirmedInput);
      const looseMatches = existingSales.filter(row =>
        row.status === '出荷予定' && isSameSaleAnimal(row, confirmedInput));
      if (looseMatches.length > 1 || plannedMatches.length > 1) {
        setError('同じ子牛の出荷予定が複数あります。誤更新を避けるため、自動登録せず出荷・販売管理で確認してください。');
        return;
      }
      if (looseMatches.length === 1 && plannedMatches.length !== 1) {
        setExistingPlannedSale(looseMatches[0]);
        setError('出荷予定が見つかりましたが個体の一致を確定できません。出荷予定を確認してください。');
        return;
      }
      if (plannedMatches.length === 1 && !statementDraft) {
        setExistingPlannedSale(plannedMatches[0]);
        setError('同じ子牛の出荷予定があります。通常の販売入力では自動変更せず、出荷予定を編集してください。');
        return;
      }

      // Statement registration reuses the same record ID when a single plan matches.
      // A completed sale can never be overwritten by this path.
      const created = plannedMatches.length === 1 && statementDraft
        ? await updateSale(plannedMatches[0].id, promotePlannedSaleInput(plannedMatches[0], confirmedInput))
        : await createSale(confirmedInput);
      createdStatementSaleId = created.id;
      setSavedStatementSaleId(created.id);
      if (form.status === '販売済み') {
        assertCurrentInput();
        await getOrCreateSaleCostSnapshot(created);
      }
      if (form.targetType === '子牛' && form.calfId && form.status === '販売済み') {
        assertCurrentInput();
        await markCalfSold(created.calfId || form.calfId);
      }
      assertCurrentInput();
      if (statementDraft) {
        const path = `/sales/${created.id}/settlement`;
        try {
          navigate(path, { state: { farmproSaleStatement: createSaleStatementHandoff(
            statementDraft.candidate, { farmId: statementDraft.farmId, id: statementDraft.userId }, created,
          ) } });
        } catch {
          // The sale already exists. A history-state failure must never offer a second sale save.
          navigate(path);
        }
        return;
      }
      navigate(returnTo || '/sales');
    } catch (err) {
      setError(createdStatementSaleId
        ? '販売記録は保存済みです。続きの処理を完了できなかったため、販売記録を確認してください。'
        : err instanceof Error ? err.message : '登録に失敗しました。');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Stack spacing={{ xs: 1.5, sm: 1.25 }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ xs: 'stretch', sm: 'center' }}>
        <Typography variant="h5" fontWeight={800} sx={{ flexGrow: 1 }}>
          {openedForStatement ? '精算書から販売を登録' : '出荷・販売 新規登録'}
        </Typography>
        <Button component={RouterLink} to={returnTo || '/sales'} variant="outlined" sx={{ width: { xs: '100%', sm: 'auto' } }}>
          {plannedScheduleId ? '元の画面へ戻る' : returnTo ? (openedFromCalf ? '子牛情報へ戻る' : '個体カルテへ戻る') : '一覧へ戻る'}
        </Button>
      </Stack>

      <AiRecordDraftNotice draft={aiDraft.draft} />

      {openedForStatement && <Alert severity="info">対象の牛を選んで、精算書の写真・PDFを読み取ってください。</Alert>}
      {!openedForStatement && !openedFromAnimal && !openedFromCalf && (
        <Alert severity="info">
          <div>子牛は登録済みの子牛台帳から選択できます。成牛・その他は対象情報を入力してください。</div>
          <strong style={{ display: 'block', marginTop: 4 }}>
            FarmProを使い始める前の販売記録も登録できます。
          </strong>
          <div>子牛台帳にない子牛でも、耳標番号または名号を入力して、過去の販売日を指定できます。</div>
        </Alert>
      )}

      {error && <Alert severity="error">{error}</Alert>}
      {existingPlannedSale && <Button component={RouterLink} variant="outlined"
        to={`/sales/${existingPlannedSale.id}/edit`} sx={{ alignSelf: 'flex-start', minHeight: 44 }}>
        既存の出荷予定を編集する（{existingPlannedSale.targetNumber || existingPlannedSale.targetName}）
      </Button>}
      {statementDraft && existingStatementSales.map((existing) => <Button
        key={existing.id} component={RouterLink} variant="outlined"
        to={`/sales/${existing.id}/settlement`}
        state={{ farmproSaleStatement: createSaleStatementHandoff(statementDraft.candidate,
          { farmId: statementDraft.farmId, id: statementDraft.userId }, existing) }}
        sx={{ minHeight: 44 }}
      >{existing.targetName || existing.targetNumber}（{existing.saleDate}）の販売精算を開く</Button>)}
      {savedStatementSaleId && <Alert severity="info" action={
        <Button component={RouterLink} to={`/sales/${savedStatementSaleId}/edit`}>保存した販売を確認</Button>
      }>販売記録は保存済みです。同じ販売をもう一度登録する必要はありません。</Alert>}

      <Card>
        <CardContent sx={{ p: { xs: 1.25, sm: 1.5 }, '&:last-child': { pb: { xs: 1.25, sm: 1.5 } } }}>
          <Stack component="form" spacing={{ xs: 1.25, sm: 1 }} onSubmit={handleSubmit}>
            <Typography variant="subtitle1" fontWeight={900}>対象情報</Typography>

            {openedFromCalf ? (
              <Card variant="outlined">
                <CardContent sx={{ py: 0.9, px: 1.25, '&:last-child': { pb: 0.9 } }}>
                  <Grid container spacing={0.75} alignItems="center">
                    <Grid item xs={12} sm={3}><Typography fontWeight={900}>対象子牛</Typography></Grid>
                    <Grid item xs={7} sm={5}><Typography variant="h6" fontWeight={900}>{form.targetName || '-'}</Typography></Grid>
                    <Grid item xs={5} sm={4}><Typography color="text.secondary">耳標番号：{form.targetNumber || '-'}</Typography></Grid>
                    <Grid item xs={12} sm={4}><Typography color="text.secondary">性別：{form.sex || '-'}</Typography></Grid>
                    <Grid item xs={12} sm={4}><Typography color="text.secondary">生年月日：{form.birthday || '-'}</Typography></Grid>
                    <Grid item xs={12} sm={4}><Typography color="text.secondary">母牛：{form.motherName || '-'}</Typography></Grid>
                  </Grid>
                </CardContent>
              </Card>
            ) : openedFromAnimal ? (
              <Card variant="outlined">
                <CardContent sx={{ py: 0.9, px: 1.25, '&:last-child': { pb: 0.9 } }}>
                  <Grid container spacing={0.75} alignItems="center">
                    <Grid item xs={12} sm={3}><Typography fontWeight={900}>対象繁殖牛</Typography></Grid>
                    <Grid item xs={7} sm={5}><Typography variant="h6" fontWeight={900}>{form.targetName}</Typography></Grid>
                    <Grid item xs={5} sm={4}><Typography color="text.secondary">耳標番号：{form.targetNumber}</Typography></Grid>
                  </Grid>
                </CardContent>
              </Card>
            ) : (
              <Grid container spacing={{ xs: 1.25, sm: 1 }}>
                <Grid item xs={12} sm={4}>
                  <TextField select label="区分" value={form.targetType} onChange={(e) => update('targetType', e.target.value as TargetType)} fullWidth size="small">
                    {targetTypes.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}
                  </TextField>
                </Grid>
                {form.targetType === '子牛' && (
                  <Grid item xs={12} sm={8}>
                    <TextField
                      select
                      label="対象子牛"
                      value={form.calfId || ''}
                      onChange={(e) => selectCalf(e.target.value)}
                      fullWidth
                      size="small"
                      helperText={aiDraft.draft ? '入力候補の番号・名号を確認し、対象の子牛を選択してください。' : undefined}
                    >
                      <MenuItem value="">子牛を選択してください</MenuItem>
                      {calves.map((calf) => (
                        <MenuItem key={calf.id} value={String(calf.id)}>{calfOptionLabel(calf)}</MenuItem>
                      ))}
                    </TextField>
                    {aiDraft.draft && !form.calfId && <FormControlLabel
                      control={<Checkbox checked={aiUnlistedCalfConfirmed} onChange={(event) => setAiUnlistedCalfConfirmed(event.target.checked)} />}
                      label="台帳にない子牛として記録する"
                    />}
                  </Grid>
                )}
                <Grid item xs={12} sm={4}><TextField label="対象番号" value={form.targetNumber} onChange={(e) => update('targetNumber', e.target.value)} fullWidth size="small" placeholder="例：C-001 / 1234" /></Grid>
                <Grid item xs={12} sm={4}><TextField label="対象名" value={form.targetName} onChange={(e) => update('targetName', e.target.value)} fullWidth size="small" placeholder="例：さくら" /></Grid>
                <Grid item xs={12} sm={4}>
                  <TextField label="性別" select value={form.sex} onChange={(e) => update('sex', e.target.value)} fullWidth size="small">
                    <MenuItem value="雌">♀</MenuItem>
                    <MenuItem value="雄">♂</MenuItem>
                    <MenuItem value="去勢">♂去</MenuItem>
                    <MenuItem value="不明">－</MenuItem>
                  </TextField>
                </Grid>
                <Grid item xs={12} sm={4}><TextField label="生年月日" type="date" value={form.birthday} onChange={(e) => update('birthday', e.target.value)} fullWidth size="small" InputLabelProps={{ shrink: true }} /></Grid>
                <Grid item xs={12} sm={4}><TextField label="母牛" value={form.motherName} onChange={(e) => update('motherName', e.target.value)} fullWidth /></Grid>
              </Grid>
            )}

            {isCurrentlyInWithdrawal && (
              <Alert severity="warning">
                現在この個体は休薬中です。休薬終了日は {withdrawalEndDate} です。製品表示・獣医師の指示を確認してから出荷してください。
              </Alert>
            )}

            {isPlannedBeforeWithdrawalEnd && (
              <Alert severity="error">
                入力した出荷・販売日が休薬終了日 {withdrawalEndDate} 以前です。日付と休薬条件を再確認してください。
              </Alert>
            )}

            {openedFromAnimal && (
              <>
                <TextField
                  select
                  label="販売・出荷までの進め方"
                  value={saleRoute}
                  onChange={(e) => updateSaleRoute(e.target.value as BreedingCowSaleRoute)}
                  required
                  fullWidth
                  size="small"
                >
                  <MenuItem value="">選択してください</MenuItem>
                  {breedingCowSaleRoutes.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}
                </TextField>
                {saleRoute === '肥育してから販売・出荷' && (
                  <Alert severity="info">肥育期間を経て出荷するため、出荷予定日と状態「出荷予定」を登録します。</Alert>
                )}
                {saleRoute === '即座に販売・出荷' && (
                  <Alert severity="warning">すぐに出荷する場合は、出荷日または販売日と実際の状態を確認して登録してください。</Alert>
                )}
              </>
            )}

            <Typography variant="subtitle1" fontWeight={900}>出荷・販売情報</Typography>

            {!plannedScheduleId && <SaleStatementImport
              target={statementTarget}
              disabled={saving || Boolean(savedStatementSaleId) || (!form.targetNumber.trim() && !form.targetName.trim())}
              initialCandidate={statementDraft?.candidate}
              autoOpen={openedForStatement && form.targetType === '子牛' && Boolean(selectedCalf)}
              applyLabel="販売情報に反映"
              onApply={applySaleStatement}
            />}
            {!form.targetNumber.trim() && !form.targetName.trim() && <Typography variant="body2" color="text.secondary">
              対象の牛を選ぶと、精算書の写真・PDFから入力できます。
            </Typography>}
            {statementDraft && <Alert severity={statementTargetChanged ? 'warning' : 'info'} action={
              <Button disabled={saving || Boolean(savedStatementSaleId)} onClick={() => setStatementDraft(null)}>手入力に戻す</Button>
            }>
              {statementTargetChanged ? '対象の牛が変わりました。精算書の内容を確認し直してください。' :
                '精算書の販売情報を反映しました。販売を登録した後、控除の確認へ進みます。'}
            </Alert>}

            <Grid container spacing={{ xs: 1.25, sm: 1 }}>
              <Grid item xs={12} sm={4}><TextField label="出荷予定日" type="date" value={form.shippingPlanDate} onChange={(e) => update('shippingPlanDate', e.target.value)} fullWidth size="small" InputLabelProps={{ shrink: true }} /></Grid>
              <Grid item xs={12} sm={4}><TextField label="出荷日" type="date" value={form.shippingDate} onChange={(e) => update('shippingDate', e.target.value)} fullWidth size="small" required={form.status === '出荷済み'} InputLabelProps={{ shrink: true }} /></Grid>
              <Grid item xs={12} sm={4}><TextField label="販売日" type="date" value={form.saleDate} onChange={(e) => update('saleDate', e.target.value)} fullWidth size="small" required={form.status === '販売済み'} InputLabelProps={{ shrink: true }} /></Grid>
              <Grid item xs={12} sm={6}><PartnerSearchField value={form.buyer} onChange={(value) => update('buyer', value)} /></Grid>
              <Grid item xs={12} sm={6}><TextField label="市場名" value={form.marketName} onChange={(e) => update('marketName', e.target.value)} fullWidth size="small" placeholder="例：岩手県南家畜市場" /></Grid>
              <Grid item xs={12} sm={4}><TextField label="販売体重 kg" value={form.saleWeight} onChange={(e) => update('saleWeight', e.target.value)} fullWidth size="small" placeholder="例：285" /></Grid>
              <Grid item xs={12} sm={4}><TextField label="販売金額 円" value={form.salePrice} onChange={(e) => update('salePrice', e.target.value)} fullWidth size="small" placeholder="例：650000" /></Grid>
              <Grid item xs={12} sm={4}>
                <TextField select label="状態" value={form.status} onChange={(e) => update('status', e.target.value as SaleStatus)} fullWidth size="small">
                  {statuses.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}
                </TextField>
              </Grid>
              <Grid item xs={12}><TextField label="販売理由" value={form.reason} onChange={(e) => update('reason', e.target.value)} fullWidth size="small" placeholder="例：繁殖不能・肥育してから販売・出荷" /></Grid>
              <Grid item xs={12}><TextField label="メモ" value={form.memo} onChange={(e) => update('memo', e.target.value)} fullWidth size="small" multiline minRows={1} maxRows={3} placeholder="例：休薬確認済み、出荷前確認済み" /></Grid>
            </Grid>

            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={0.75} sx={{ pt: 0.25 }}>
              <Button type="submit" variant="contained" disabled={saving || Boolean(savedStatementSaleId)} fullWidth size="small">{saving ? '登録中...' : statementDraft ? '販売を登録して精算へ' : '登録する'}</Button>
              <Button component={RouterLink} to={returnTo || '/sales'} variant="outlined" fullWidth size="small">キャンセル</Button>
            </Stack>
          </Stack>
        </CardContent>
      </Card>
    </Stack>
  );
}
