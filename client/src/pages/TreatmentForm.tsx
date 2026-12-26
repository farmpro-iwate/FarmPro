import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams, Link as RouterLink } from 'react-router-dom';
import { Alert, Box, Button, Card, CardContent, Grid, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { Treatment, TreatmentInput } from '../types/treatment';
import { resolveTreatmentAnimal } from '../components/TreatmentHistory';
import { explainTreatmentIdentity } from '../utils/treatmentIdentityDiagnostics';
import { getAllRecords } from '../storage/repository';
import { getSupplyBatches, getSupplyMovements, type SupplyBatch } from '../services/supplyInventoryApi';
import { createTreatment, getTreatment, getTreatmentList, linkLegacyTreatmentToCalf, updateTreatment } from '../services/treatmentApi';
import { deleteExpenseBySource, getExpensesList, upsertExpenseBySource } from '../services/expensesApi';
import { getCattleList } from '../services/api';
import { getCalf, getCalfList } from '../services/calfApi';
import { isPendingSchedule, resolveScheduleAnimal, scheduleAction, scheduleReference, treatmentScheduleAction } from '../../../server/src/shared/scheduleCompletion';
import { getSchedule, updateSchedule } from '../services/scheduleApi';
import { daysUntil, judgeWithdrawal } from '../utils/treatment';
import { isTreatmentRecovered, treatmentCourseKey } from '../utils/treatmentRecovery';
import { formatTemporaryCalfNumber } from '../utils/temporaryCalfNumber';
import { CattlePicker } from '../components/CattlePicker';
import { CalfPicker } from '../components/CalfPicker';
import { MedicineSearchField, MedicineOption } from '../components/MedicineSearchField';
import { StaffSearchField } from '../components/StaffSearchField';
import { DiseaseSearchField } from '../components/DiseaseSearchField';
import { TreatmentProcedureSearchField } from '../components/TreatmentProcedureSearchField';
import { getAuthToken, getStoredAuthUser } from '../services/authClient';
import { getCurrentFarmProPlanId } from '../plans/current-plan';
import { useAiRecordFormDraft } from '../ai/useAiRecordFormDraft';
import { getAiRecordFormValues } from '../ai/recordFormDraft';
import { AiRecordDraftNotice } from '../components/AiRecordDraftNotice';
import { TreatmentMedicineStockFields } from '../components/TreatmentMedicineStockFields';
import { getSupplyInventorySyncStatus } from '../services/supplyInventorySync';
import { assertSafeLinkedCalfMedication } from '../services/calfMedicationIdentity';
import { shouldVerifyTreatmentCattleAtSave, verifyTreatmentCattleAtSave, type TreatmentCattleIdentity } from '../services/treatmentCattleIdentity';
import { verifiedMedicationCourseLink, verifiedObservationCourseLink } from '../services/treatmentCourseMedicationLink';

type Props = { mode: 'create' | 'edit'; hoofEntry?: boolean };

function treatmentFormContext() {
  const user = getStoredAuthUser();
  return { farmId: user?.farmId ?? null, userId: user?.id ?? null,
    token: getAuthToken(), planId: getCurrentFarmProPlanId() };
}
import { isProcedureType, hasProcedureOutcome, procedureOutcomes, hoofPurposes, procedureReference } from '../../../server/src/shared/procedureCare';

type SaveAttempt = { context: ReturnType<typeof treatmentFormContext>; localId: number | null };

const recordTypeOptions = [
  { value: '治療', label: '一般治療' },
  { value: '繁殖治療', label: '繁殖治療' },
  { value: '予防', label: '予防' },
  { value: '去勢', label: '去勢' },
  { value: '削蹄', label: '削蹄' },
  { value: '除角', label: '除角' },
  { value: 'その他の処置', label: 'その他の処置' }
] as const;

const breedingTreatmentTypeOptions = [
  '発情誘起処置',
  '排卵誘起処置',
  '発情・排卵同期化',
  '黄体関連処置',
  'その他の繁殖処置'
] as const;

const hoofAbnormalityOptions = ['未記録', '異常なし', '異常あり'] as const;

const initialForm: TreatmentInput = {
  recordType: '治療',
  breedingTreatmentType: '',
  targetNumber: '',
  targetName: '',
  symptom: '',
  diagnosis: '',
  diseaseMasterId: undefined,
  treatmentProcedure: '',
  treatmentProcedureMasterId: undefined,
  treatmentDate: '',
  medicine: '',
  dosage: '',
  medicineCost: '',
  medicalFee: '',
  withdrawalEndDate: '',
  veterinarian: '',
  progress: '治療中',
  note: ''
};

function addCalendarDays(dateText: string, days: number) {
  if (!dateText || !Number.isFinite(days)) return '';
  const [year, month, day] = dateText.split('-').map(Number);
  if (!year || !month || !day) return '';
  const date = new Date(year, month - 1, day);
  date.setDate(date.getDate() + days);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const doseUnits = ['mL', 'cc', '分包', '包', '錠', 'mg', 'g', '本', 'カプセル'] as const;

/** Store dosage as its original text for backwards compatibility. */
function DosageInput({ value, onChange, required = false }: {
  value: string; onChange: (value: string) => void; required?: boolean;
}) {
  const saved = String(value ?? '');
  // Parse only complete unit names, not partial keyboard input such as "15m".
  const known = doseUnits.join('|');
  const match = saved.trim().match(new RegExp('^([0-9]+(?:\\.[0-9]+)?)\\s*(' + known + ')$'));
  const legacy = match ? null : saved.trim().match(/^([0-9]+(?:\.[0-9]+)?)\s+([^\s]+)$/);
  const amount = match?.[1] ?? legacy?.[1] ?? saved;
  const unit = match?.[2] ?? legacy?.[2] ?? '';
  const units: string[] = [...doseUnits];
  if (unit && !units.includes(unit)) units.push(unit);
  const compose = (nextAmount: string, nextUnit: string) =>
    onChange(nextAmount + (nextUnit ? ' ' + nextUnit : ''));
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(125px, 1fr)', gap: 1 }}>
      <TextField label="投薬量" value={amount}
        onChange={event => compose(event.target.value, unit)}
        inputProps={{ inputMode: 'decimal' }} required={required} fullWidth />
      <TextField label="単位" select value={unit}
        onChange={event => compose(amount, event.target.value)}
        helperText="単位を選択" fullWidth>
        <MenuItem value="">未選択</MenuItem>
        {units.map(item => <MenuItem key={item} value={item}>{item}</MenuItem>)}
      </TextField>
    </Box>
  );
}

export function TreatmentForm({ mode, hoofEntry = false }: Props) {
  const navigate = useNavigate();
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const initialTargetNumber = mode === 'create' ? searchParams.get('targetNumber') ?? '' : '';
  const initialTargetName = mode === 'create' ? searchParams.get('targetName') ?? '' : '';
  const linkedCalfId = mode === 'create' ? searchParams.get('calfId') ?? '' : '';
  const linkedCattleId = mode === 'create' ? searchParams.get('cattleId') ?? '' : '';
  const initialRecordType = mode === 'create' ? hoofEntry ? '削蹄' : searchParams.get('recordType') ?? '' : '';
  const initialBreedingTreatmentType = mode === 'create' ? searchParams.get('breedingTreatmentType') ?? '' : '';
  const initialTreatmentDate = mode === 'create' ? searchParams.get('treatmentDate') ?? '' : '';
  const initialSymptom = mode === 'create' ? searchParams.get('symptom') ?? '' : '';
  const plannedScheduleId = mode === 'create' ? searchParams.get('plannedScheduleId') ?? '' : '';
  const sourceScheduleId = mode === 'create' ? searchParams.get('sourceScheduleId') ?? '' : '';
  const sourceTreatmentId = mode === 'create' ? searchParams.get('sourceTreatmentId') ?? '' : '';
  const entry = mode === 'create' ? searchParams.get('entry') ?? '' : '';
  const priorProcedureId = mode === 'create' ? searchParams.get('priorProcedureId') || '' : '';
  const returnTo = searchParams.get('returnTo') ?? '';
  const hasLinkedInput = Array.from(searchParams.keys()).some(key => key !== 'returnTo');
  const aiDraft = useAiRecordFormDraft('treatment', mode === 'create' && !hasLinkedInput && !hoofEntry);
  const [aiInitialValues] = useState(() => getAiRecordFormValues<TreatmentInput>(aiDraft.draft));
  const [verifiedCalf, setVerifiedCalf] = useState<{ id: string; number: string; name: string; birthday: string } | null>(null);
  const [selectedCalf, setSelectedCalf] = useState<{ id: string; number: string; name: string; birthday: string } | null>(null);
  const [selectedCattleId, setSelectedCattleId] = useState<string | null>(linkedCattleId || null);
  const [linkedCalfError, setLinkedCalfError] = useState('');
  const [legacyLinkRecord, setLegacyLinkRecord] = useState<Treatment | null>(null);
  const [legacyLinkCalf, setLegacyLinkCalf] = useState<{ id: string; number: string; name: string; birthday: string } | null>(null);
  const [legacyLinkBusy, setLegacyLinkBusy] = useState(false);
  const [legacyLinkNotice, setLegacyLinkNotice] = useState('');
  const [medicationIdentityCheck, setMedicationIdentityCheck] = useState<{ status: 'loading' | 'matched' | 'unmatched' | 'error'; detail?: string; reason?: string } | null>(null);
  const [linkedCalfLoading, setLinkedCalfLoading] = useState(Boolean(linkedCalfId));
  const [targetKind, setTargetKind] = useState<'cattle' | 'calf' | ''>(() =>
    aiDraft.draft?.fields.targetType === '子牛' ? 'calf' : aiDraft.draft?.fields.targetType === '成牛' ? 'cattle' : '');
  const openedFromAnimal = mode === 'create' && Boolean(initialTargetNumber);
  const openedFromSynchronizationSchedule = Boolean(sourceScheduleId);
  const openedFromBreedingCheck = entry === 'breeding-check';
  const [form, setForm] = useState<TreatmentInput>(() => ({
    ...initialForm,
    recordType: initialRecordType || initialForm.recordType,
    breedingTreatmentType: (initialBreedingTreatmentType || '') as TreatmentInput['breedingTreatmentType'],
    targetNumber: initialTargetNumber,
    targetName: initialTargetName,
    treatmentDate: initialTreatmentDate,
    symptom: initialSymptom,
    procedureOutcome: isProcedureType(initialRecordType || aiInitialValues.recordType) ? '未確認' : undefined,
    procedurePurpose: (initialRecordType || aiInitialValues.recordType) === '削蹄' ? (hoofPurposes.find(p => p === aiInitialValues.treatmentProcedure) || '') : undefined,
    progress: isProcedureType(initialRecordType || aiInitialValues.recordType) || initialRecordType === '投薬' ? '' : initialRecordType === '繁殖治療' ? '繁殖継続' : initialForm.progress,
    ...(aiDraft.draft ? aiInitialValues : {}),
  }));
  const isMedication = form.recordType === '投薬';
  const isObservation = form.recordType === '経過観察';
  const [selectedMedicine, setSelectedMedicine] = useState<MedicineOption | null>(null);
  const [continuationSource, setContinuationSource] = useState<Treatment | null>(null);
  const [loading, setLoading] = useState(mode === 'edit');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const progressEditedRef = useRef(false);
  const saveAttempt = useRef<SaveAttempt>({ context: treatmentFormContext(), localId: null });
  const [saveError, setSaveError] = useState('');
  const [partiallySavedTreatmentId, setPartiallySavedTreatmentId] = useState<string | null>(null);
  const [expenseAuditBusy, setExpenseAuditBusy] = useState(false);
  const [expenseAuditMessage, setExpenseAuditMessage] = useState('');
  const [expenseAuditWarning, setExpenseAuditWarning] = useState(false);
  const [expenseRepairBusy, setExpenseRepairBusy] = useState(false);
  const [expenseRepairEligible, setExpenseRepairEligible] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [medicineBatches, setMedicineBatches] = useState<SupplyBatch[]>([]);
  const [medicineStockReload, setMedicineStockReload] = useState(0);
  const [medicineStockLoading, setMedicineStockLoading] = useState(true);
  const [medicineStockError, setMedicineStockError] = useState('');
  const [medicineStockSyncWarning, setMedicineStockSyncWarning] = useState('');
  const [medicineStockNotice, setMedicineStockNotice] = useState('');

  useEffect(() => {
    const attempt: SaveAttempt = { context: treatmentFormContext(), localId: null };
    saveAttempt.current = attempt;
    setMedicineStockNotice('');
    const invalidateAttempt = () => {
      if (saveAttempt.current === attempt) saveAttempt.current = { ...attempt, localId: null };
    };
    if (mode === 'create') {
      setSelectedCalf(null);
      setSelectedCattleId(linkedCattleId || null);
      progressEditedRef.current = false;
      setForm({
        ...initialForm,
        recordType: initialRecordType || initialForm.recordType,
        breedingTreatmentType: (initialBreedingTreatmentType || '') as TreatmentInput['breedingTreatmentType'],
        targetNumber: initialTargetNumber,
        targetName: initialTargetName,
        treatmentDate: initialTreatmentDate,
        symptom: initialSymptom,
        procedureOutcome: isProcedureType(initialRecordType || aiInitialValues.recordType) ? '未確認' : undefined,
    procedurePurpose: (initialRecordType || aiInitialValues.recordType) === '削蹄' ? (hoofPurposes.find(p => p === aiInitialValues.treatmentProcedure) || '') : undefined,
    progress: isProcedureType(initialRecordType || aiInitialValues.recordType) || initialRecordType === '投薬' ? '' : initialRecordType === '繁殖治療' ? '繁殖継続' : initialForm.progress,
        ...(aiDraft.draft ? aiInitialValues : {}),
      });
      setSelectedMedicine(null);
      setDetailsOpen(false);
      return invalidateAttempt;
    }

    if (mode === 'edit' && id) {
      setExpenseAuditMessage('');
      setExpenseRepairEligible(false);
      setSelectedCalf(null);
      setSelectedCattleId(null);
      setLegacyLinkRecord(null);
      setLegacyLinkCalf(null);
      setLegacyLinkNotice('');
      getTreatment(id).then((data) => {
        setLegacyLinkRecord(data);
        setForm({
          recordType: data.recordType || '治療',
          breedingTreatmentType: data.breedingTreatmentType || '',
          targetNumber: data.targetNumber,
          targetName: data.targetName,
          targetType: data.targetType,
          targetBirthday: data.targetBirthday,
          targetIdentificationNumber: data.targetIdentificationNumber,
          symptom: data.symptom,
          diagnosis: data.diagnosis,
          diseaseMasterId: data.diseaseMasterId,
          treatmentProcedure: data.treatmentProcedure || '',
          treatmentProcedureMasterId: data.treatmentProcedureMasterId,
          priorProcedureReference: data.priorProcedureReference,
          nextProcedureDate: data.nextProcedureDate,
          procedurePerformer: data.procedurePerformer,
          procedurePurpose: data.procedurePurpose,
          procedureOutcome: data.procedureOutcome,
          hoofAbnormality: data.hoofAbnormality || '未記録',
          nextScheduledDate: data.nextScheduledDate || '',
          treatmentDate: data.treatmentDate,
          medicine: data.medicine,
          dosage: data.dosage,
          medicineCost: data.medicineCost || '',
          medicalFee: data.medicalFee || '',
          withdrawalEndDate: data.withdrawalEndDate,
          veterinarian: data.veterinarian,
          progress: data.progress,
          note: data.note,
          medicineSource: data.medicineSource || '',
          medicineInventoryBatchKey: data.medicineInventoryBatchKey,
          medicineInventoryQuantity: data.medicineInventoryQuantity
        });
      }).finally(() => setLoading(false));
    }
    return invalidateAttempt;
  }, [mode, id, initialTargetNumber, initialTargetName, initialRecordType, initialBreedingTreatmentType, initialTreatmentDate, initialSymptom, sourceScheduleId, sourceTreatmentId, plannedScheduleId]);

  // Inspect the exact saved record against the same device ledger used by the
  // cattle story. This is diagnostic only: never mutate or infer an owner.
  useEffect(() => {
    let active = true;
    if (mode !== 'edit' || !legacyLinkRecord || legacyLinkRecord.recordType !== '投薬') {
      setMedicationIdentityCheck(null);
      return () => { active = false; };
    }
    setMedicationIdentityCheck({ status: 'loading' });
    void Promise.all([
      getAllRecords<Record<string, any> & { id: string | number }>('cattle'),
      getAllRecords<Record<string, any> & { id: string | number }>('calves'),
    ]).then(([cattle, calves]) => {
      if (!active) return;
      const match = resolveTreatmentAnimal(legacyLinkRecord, { cattle, calves });
      setMedicationIdentityCheck(match
        ? { status: 'matched', detail: `${match.kind === 'calf' ? '子牛' : '牛'}台帳：${String(match.animal.earTag || match.animal.calfNumber || '')} ${String(match.animal.name || '')}` }
        : { status: 'unmatched', reason: explainTreatmentIdentity(legacyLinkRecord, { cattle, calves }) });
    }).catch(() => {
      if (active) setMedicationIdentityCheck({ status: 'error' });
    });
    return () => { active = false; };
  }, [mode, legacyLinkRecord]);

  useEffect(() => {
    let active = true;
    const attempt = saveAttempt.current;
    setMedicineStockLoading(true);
    setMedicineStockError('');
    setMedicineStockSyncWarning('');
    const load = async () => {
      try {
        assertSaveAttempt(attempt);
        const rows = await getSupplyMovements();
        if (!active) return;
        assertSaveAttempt(attempt);
        setMedicineBatches(getSupplyBatches(rows, '医薬品'));
        const status = getSupplyInventorySyncStatus();
        setMedicineStockSyncWarning(status.state === 'pending' || status.state === 'conflict' ? status.message : '');
      } catch {
        if (!active) return;
        try {
          assertSaveAttempt(attempt);
          setMedicineStockError('在庫を読み込めませんでした。「在庫を再読み込み」を押してください。');
        } catch {
          setMedicineBatches([]);
          setMedicineStockError('ログイン中の農場または利用者が変わりました。画面を開き直してください。');
        }
      } finally {
        if (active) setMedicineStockLoading(false);
      }
    };
    void load();
    return () => { active = false; };
  }, [medicineStockReload, mode, id, initialTargetNumber, initialTargetName, initialRecordType, initialBreedingTreatmentType, initialTreatmentDate, initialSymptom, sourceScheduleId, sourceTreatmentId, plannedScheduleId]);

  useEffect(() => {
    if (form.medicineSource !== 'farm_stock') return;
    const refresh = () => { if (!savingRef.current) setMedicineStockReload(value => value + 1); };
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [form.medicineSource]);

  // The URL is only a navigation hint. Resolve the calf from this farm's
  // IndexedDB before allowing any medication or expense write.
  useEffect(() => {
    if (mode !== 'create' || !linkedCalfId) {
      setVerifiedCalf(null);
      setLinkedCalfError('');
      setLinkedCalfLoading(false);
      return;
    }
    let active = true;
    const context = treatmentFormContext();
    setLinkedCalfLoading(true);
    setVerifiedCalf(null);
    setLinkedCalfError('');
    getCalf(linkedCalfId).then(calf => {
      if (!active) return;
      const current = treatmentFormContext();
      if (current.farmId !== context.farmId || current.userId !== context.userId ||
          current.planId !== context.planId || current.token !== context.token ||
          calf.calfNumber !== initialTargetNumber) {
        setLinkedCalfError('子牛台帳の対象を確認できません。子牛カルテから開き直してください。');
        return;
      }
      setVerifiedCalf({
        id: String(calf.id), number: calf.calfNumber,
        name: calf.name || '', birthday: calf.birthday || '',
      });
      setForm(prev => ({ ...prev, targetNumber: calf.calfNumber, targetName: calf.name || '' }));
      setTargetKind('calf');
    }).catch(() => {
      if (active) setLinkedCalfError('子牛台帳を確認できません。子牛カルテから開き直してください。');
    }).finally(() => { if (active) setLinkedCalfLoading(false); });
    return () => { active = false; };
  }, [mode, linkedCalfId, initialTargetNumber]);

  // Older recording links may carry a raw temporary number without calfId,
  // including ordinary treatment links. Resolve only by unique identity in this farm.
  // Never choose a calf by the ambiguous display number such as 仮-1111.
  useEffect(() => {
    if (mode !== 'create' || linkedCalfId ||
        !initialTargetNumber.startsWith('TEMP-')) return;
    let active = true;
    const context = treatmentFormContext();
    setLinkedCalfLoading(true);
    setLinkedCalfError('');
    setVerifiedCalf(null);
    getCalfList().then(calves => {
      if (!active) return;
      const current = treatmentFormContext();
      if (current.farmId !== context.farmId || current.userId !== context.userId ||
          current.planId !== context.planId || current.token !== context.token) {
        setLinkedCalfError('農場情報が変わりました。子牛カルテから開き直してください。');
        return;
      }
      const matches = calves.filter(calf => calf.calfNumber === initialTargetNumber && !calf.deletedAt);
      if (matches.length !== 1) {
        setLinkedCalfError('対象の子牛を一意に確認できません。子牛カルテから開き直してください。');
        return;
      }
      const calf = matches[0];
      setVerifiedCalf({ id: String(calf.id), number: calf.calfNumber,
        name: calf.name || '', birthday: calf.birthday || '' });
      setTargetKind('calf');
      setForm(prev => ({ ...prev, targetNumber: calf.calfNumber, targetName: calf.name || '' }));
    }).catch(() => {
      if (active) setLinkedCalfError('子牛台帳を確認できません。子牛カルテから開き直してください。');
    }).finally(() => {
      if (active) setLinkedCalfLoading(false);
    });
    return () => { active = false; };
  }, [mode, linkedCalfId, initialRecordType, initialTargetNumber]);

  const setValue = (key: keyof TreatmentInput, value: string) => {
    // Changing the type of care does not change the physical animal.
    // Only changing the selected animal invalidates its verified reference.
    if (key === 'targetNumber' || key === 'targetName') {
      setSelectedCalf(null);
      setSelectedCattleId(null);
    }
    if (key === 'progress') progressEditedRef.current = true;
    setForm((prev) => ({
      ...prev,
      [key]: value,
      ...(key === 'recordType' && value !== prev.recordType ? { procedureOutcome: isProcedureType(value) ? '未確認' : '', procedurePurpose: '', ...(isProcedureType(value) ? { progress: '' } : isProcedureType(prev.recordType) ? { progress: '治療中' } : {}) } : {}),
      ...(key === 'progress' && value === '回復' ? { nextScheduledDate: '' } : {}),
    }));
  };

  useEffect(() => {
    if (mode !== 'create' || plannedScheduleId || aiDraft.draft || isProcedureType(initialRecordType) || isProcedureType(form.recordType) || initialRecordType === '投薬' || isMedication || isObservation) {
      // An explicit AI candidate (e.g. hoof trimming) is a new record, not an
      // inferred continuation of an unrelated treatment for the same number.
      // Medication also records an administration independently of that course.
      setContinuationSource(null);
      return;
    }

    const targetNumber = String(form.targetNumber || '').trim();
    const targetName = String(form.targetName || '').trim();
    if (!targetNumber && !targetName) {
      setContinuationSource(null);
      return;
    }

    let cancelled = false;
    getTreatmentList()
      .then((rows) => {
        if (cancelled) return;
        const active = (rows as Treatment[])
          .filter((row) => ['治療中', '要再診', '経過観察', '様子見'].includes(String(row.progress || '')) && !isTreatmentRecovered(row, rows))
          .sort((a, b) => String(b.treatmentDate || '').localeCompare(String(a.treatmentDate || '')));

        const exactNumber = targetNumber
          ? active.find((row) => String(row.targetNumber || '').trim() === targetNumber)
          : undefined;

        const useSourceTreatment = Boolean(sourceTreatmentId)
          && targetNumber === initialTargetNumber.trim()
          && targetName === initialTargetName.trim();
        let matched = useSourceTreatment
          ? active.find((row) => String(row.id) === sourceTreatmentId)
          : exactNumber;
        if (!useSourceTreatment && !matched && targetName) {
          const sameName = active.filter((row) => String(row.targetName || '').trim() === targetName);
          const distinctNumbers = new Set(
            sameName.map((row) => String(row.targetNumber || '').trim()).filter(Boolean),
          );
          if (sameName.length > 0 && distinctNumbers.size <= 1) matched = sameName[0];
        }

        setContinuationSource(matched || null);
        if (!matched) return;

        setForm((prev) => ({
          ...prev,
          recordType: matched.recordType || prev.recordType || '治療',
          breedingTreatmentType: matched.breedingTreatmentType || prev.breedingTreatmentType || '',
          symptom: prev.symptom || matched.symptom || '',
          diagnosis: prev.diagnosis || matched.diagnosis || '',
          diseaseMasterId: prev.diseaseMasterId || matched.diseaseMasterId,
          treatmentProcedure: prev.treatmentProcedure || matched.treatmentProcedure || '',
          treatmentProcedureMasterId: prev.treatmentProcedureMasterId || matched.treatmentProcedureMasterId,
          veterinarian: prev.veterinarian || matched.veterinarian || '',
        }));
      })
      .catch(() => setContinuationSource(null));

    return () => {
      cancelled = true;
    };
  }, [mode, form.targetNumber, form.targetName, isMedication, sourceTreatmentId, initialTargetNumber, initialTargetName, initialRecordType, plannedScheduleId, form.recordType]);

  const applyMedicineWithdrawal = (medicine: MedicineOption | null, treatmentDate: string) => {
    if (!medicine || medicine.autoCalculateWithdrawal === false || medicine.meatWithdrawalDays === undefined || !treatmentDate) return '';
    return addCalendarDays(treatmentDate, medicine.meatWithdrawalDays);
  };

  const handleMedicineChange = (name: string, medicine?: MedicineOption | null) => {
    const selected = medicine || null;
    setSelectedMedicine(selected);
    setMedicineStockNotice('');
    setForm((prev) => {
      const automaticDate = applyMedicineWithdrawal(selected, prev.treatmentDate);
      return {
        ...prev,
        medicine: name,
        ...(name.trim() !== prev.medicine.trim() ? {
          medicineInventoryBatchKey: undefined, medicineInventoryQuantity: undefined,
        } : {}),
        withdrawalEndDate: automaticDate || (name ? prev.withdrawalEndDate : '')
      };
    });
  };

  const handleMedicineStockSelection = (batch: SupplyBatch | null) => {
    if (savingRef.current || medicineStockLoading || medicineStockError) return;
    try { assertSaveAttempt(saveAttempt.current); }
    catch {
      setMedicineStockError('ログイン中の農場または利用者が変わりました。画面を開き直してください。');
      return;
    }
    if (!batch) {
      setForm(prev => ({ ...prev, medicineInventoryBatchKey: undefined, medicineInventoryQuantity: undefined }));
      return;
    }
    const current = medicineBatches.find(item => item.key === batch.key);
    if (!current || (current.balance <= 0 && current.key !== form.medicineInventoryBatchKey)) {
      setMedicineStockError('選択した在庫を確認できません。在庫を再読み込みしてください。');
      return;
    }
    if (current.itemName.trim() !== form.medicine.trim()) {
      setSelectedMedicine(null);
      setMedicineStockNotice('在庫に登録された薬品名へ変更しました。投薬量・休薬終了日を確認してください。');
    }
    setForm(prev => ({
      ...prev, medicine: current.itemName.trim(), medicineSource: 'farm_stock',
      medicineInventoryBatchKey: current.key,
      medicineInventoryQuantity: current.key === prev.medicineInventoryBatchKey ? prev.medicineInventoryQuantity : undefined,
    }));
  };

  const handleTreatmentDateChange = (date: string) => {
    setForm((prev) => {
      const automaticDate = applyMedicineWithdrawal(selectedMedicine, date);
      return {
        ...prev,
        treatmentDate: date,
        withdrawalEndDate: automaticDate || prev.withdrawalEndDate
      };
    });
  };

  const validateForm = () => {
    if (aiDraft.draft && !targetKind) {
      alert('対象区分を選択するか、台帳から対象を選択してください。');
      return false;
    }
    const verifiedUnnamedCalf = ['投薬', '削蹄'].includes(form.recordType || '') && targetKind === 'calf' &&
      (verifiedCalf || selectedCalf) &&
      form.targetNumber === (verifiedCalf || selectedCalf)?.number &&
      form.targetName === (verifiedCalf || selectedCalf)?.name;
    // Keep an older, already-saved unnamed calf treatment editable when only
    // its date or other treatment details change. Never infer a new calf link
    // from a temporary number or permit changing the original target silently.
    const unchangedUnnamedTreatmentTarget = mode === 'edit' &&
      legacyLinkRecord?.recordType === '投薬' &&
      !legacyLinkRecord.targetName?.trim() &&
      !form.targetName?.trim() &&
      Boolean(legacyLinkRecord.targetNumber?.trim()) &&
      form.targetNumber.trim() === legacyLinkRecord.targetNumber.trim();
    if (!form.targetNumber || (!form.targetName && !verifiedUnnamedCalf && !unchangedUnnamedTreatmentTarget) || !form.treatmentDate) {
      alert(['投薬', '削蹄'].includes(form.recordType || '') && targetKind === 'calf'
        ? `対象の子牛を台帳から選択し、${form.recordType === '投薬' ? '投薬日' : '実施日'}を入力してください。名号未登録でも登録できます。`
        : `耳標番号、名号、${form.recordType === '投薬' ? '投薬日' : openedFromBreedingCheck ? '検診日' : form.recordType === '削蹄' ? '実施日' : '治療日'}は必須です`);
      return false;
    }

    if (form.recordType === '経過観察' && (form.medicine.trim() || form.dosage.trim() || form.medicineSource || form.medicineInventoryBatchKey || Number(form.medicineCost || 0) > 0 || Number(form.medicalFee || 0) > 0)) {
      alert('投薬内容が入力されています。経過・様子見だけの記録にする場合は、薬剤や在庫、医薬品費を確認して空欄にしてください。');
      return false;
    }
    if (form.recordType === '削蹄' && hasProcedureOutcome(form) && !hoofPurposes.some(p => p === form.procedurePurpose)) { alert('削蹄の目的を選択してください'); return false; }
    if (form.recordType === '投薬' && (!form.medicine.trim() || !form.dosage.trim())) {
      alert('薬剤名と投薬量を入力してください。');
      return false;
    }

    if (!continuationSource && ['治療', '繁殖治療'].includes(form.recordType || '治療') && !form.symptom.trim()) {
      alert(openedFromBreedingCheck ? '繁殖検診では所見を入力してください' : `${form.recordType || '治療'}記録では症状を入力してください`);
      return false;
    }

    if (!continuationSource && form.recordType === '繁殖治療' && !form.breedingTreatmentType && !openedFromBreedingCheck) {
      alert('繁殖処置区分を選択してください');
      return false;
    }

    for (const [label, rawValue] of [['医薬品費', form.medicineCost], ['診療費', form.medicalFee]] as const) {
      if (!rawValue?.trim()) continue;
      const amount = Number(rawValue);
      if (!Number.isFinite(amount) || amount < 0) {
        alert(`${label}は0以上の数字で入力してください`);
        return false;
      }
    }

    return true;
  };

  const assertSaveAttempt = (attempt: SaveAttempt) => {
    const current = treatmentFormContext();
    const expected = attempt.context;
    if (saveAttempt.current !== attempt || current.farmId !== expected.farmId || current.userId !== expected.userId ||
        current.token !== expected.token || current.planId !== expected.planId) {
      throw new Error('ログイン・農場または画面の情報が変わったため、治療記録の保存を中止しました。画面を開き直して内容を確認してください。');
    }
  };

  const saveTreatment = async (attempt: SaveAttempt, verifiedCattle?: TreatmentCattleIdentity, verifiedCourseId?: string, verifiedScheduleReference?: string, priorProcedureReference?: string): Promise<Treatment | undefined> => {
    assertSaveAttempt(attempt);
    if (mode === 'create') {
      const calfIdentity = verifiedCalf || selectedCalf;
      const input = {
      ...form,
      ...(verifiedCattle || {}),
      ...(priorProcedureReference ? { priorProcedureReference } : {}),
      ...(verifiedScheduleReference ? { sourceScheduleId: verifiedScheduleReference } : {}),
      ...(calfIdentity ? { targetCalfId: calfIdentity.id, targetCalfNumber: calfIdentity.number } : {}),
      // A new prevention record has no treatment course to track by default.
      // Keep explicit input, AI candidates and existing/continued records intact.
      progress: form.recordType === '経過観察' && !progressEditedRef.current && (!form.progress || form.progress === '治療中') ? '様子見' : form.recordType === '投薬' ? '' : form.recordType === '予防' && form.progress === initialForm.progress
        && !continuationSource && !progressEditedRef.current && !aiInitialValues.progress
        ? '' : form.progress,
      nextScheduledDate: form.recordType === '投薬' || form.progress === '回復' ? '' : form.nextScheduledDate,
      treatmentCourseId: verifiedCourseId || (form.recordType !== '投薬' && continuationSource ? treatmentCourseKey(continuationSource) : undefined),
      };
      // A failed cloud/expense step must reuse the source already stored on this
      // device. Keeping only the ID avoids replaying stale form content.
      const saved = attempt.localId !== null
        ? await updateTreatment(attempt.localId, input)
        : await createTreatment(input, { onLocalSaved: localId => {
          attempt.localId = localId;
          assertSaveAttempt(attempt);
        } });
      attempt.localId = saved.id;
      assertSaveAttempt(attempt);
      return saved;
    }
    if (id) return updateTreatment(id, {
      ...form,
      ...(isMedication && selectedCalf ? {
        targetCalfId: selectedCalf.id, targetCalfNumber: selectedCalf.number,
      } : {}),
    });
    return undefined;
  };

  const resolveExpenseAnimal = async () => {
    const targetNumber = form.targetNumber.trim();
    const [cattleList, calfList] = await Promise.all([
      getCattleList().catch(() => []),
      getCalfList().catch(() => []),
    ]);

    const cattle = targetKind !== 'calf'
      ? cattleList.find((item) => item.earTag.trim() === targetNumber) : undefined;
    if (cattle) {
      return {
        animalType: 'cattle' as const,
        animalId: String(cattle.id),
        animalEarTag: cattle.earTag,
        animalName: cattle.name,
      };
    }

    const calf = targetKind !== 'cattle' ? calfList.find((item) => {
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

  const syncTreatmentExpenses = async (treatment: Treatment, assertCurrent: () => void) => {
    assertCurrent();
    const sourceId = String(treatment.id);
    const animal = treatment.targetAnimalUid&&treatment.targetAnimalSyncId&&treatment.targetAnimalKind?{
      animalType:treatment.targetAnimalKind,animalUid:treatment.targetAnimalUid,animalSyncId:treatment.targetAnimalSyncId,animalEarTag:treatment.targetNumber,animalName:treatment.targetName,
    }:await resolveExpenseAnimal();
    assertCurrent();
    const common = {
      paymentDate: form.treatmentDate,
      expenseCategoryMasterId: undefined,
      vendor: form.recordType === '削蹄' && hasProcedureOutcome(form) ? (form.procedurePerformer ?? form.veterinarian ?? '') : form.veterinarian || '',
      vendorMasterId: undefined,
      paymentMethod: '',
      target: `${form.targetNumber} ${form.targetName}`.trim(),
      ...animal,
      sourceType: 'treatment' as const,
      sourceId,
      memo: `治療記録から自動作成（治療記録ID: ${sourceId}）`,
    };

    const medicineCost = Number(form.medicineCost || 0);
    if (medicineCost > 0) {
      await upsertExpenseBySource({
        ...common,
        category: '医薬品費',
        description: form.medicine ? `治療薬品：${form.medicine}` : '治療薬品費',
        amount: String(medicineCost),
      });
    } else {
      await deleteExpenseBySource('treatment', sourceId, '医薬品費');
    }
    assertCurrent();

    const medicalFee = Number(form.medicalFee || 0);
    if (medicalFee > 0) {
      await upsertExpenseBySource({
        ...common,
        category: '診療費',
        description: form.recordType === '削蹄' && hasProcedureOutcome(form) && form.procedurePurpose !== '治療的削蹄' ? '削蹄料' : isProcedureType(form.recordType) && hasProcedureOutcome(form) ? `${form.recordType}処置費` : form.diagnosis ? `診療：${form.diagnosis}` : '診療費',
        amount: String(medicalFee),
      });
    } else {
      await deleteExpenseBySource('treatment', sourceId, '診療費');
    }
    assertCurrent();
  };

  const completeSourceSchedule = async (assertCurrent: () => void) => {
    assertCurrent();
    if (!sourceScheduleId) return;
    const schedule = await getSchedule(sourceScheduleId);
    assertCurrent();
    await updateSchedule(sourceScheduleId, {
      scheduleType: schedule.scheduleType,
      title: schedule.title,
      targetNumber: schedule.targetNumber,
      targetName: schedule.targetName,
      dueDate: schedule.dueDate,
      status: '完了',
      note: schedule.note,
      synchronizationProgramId: schedule.synchronizationProgramId,
      synchronizationProgramName: schedule.synchronizationProgramName,
      synchronizationPurpose: schedule.synchronizationPurpose,
      synchronizationStartDate: schedule.synchronizationStartDate,
      synchronizationStep: schedule.synchronizationStep,
    });
    assertCurrent();
  };

  const handleLegacyLink = async () => {
    if (!id || !legacyLinkRecord || !legacyLinkCalf || legacyLinkBusy || savingRef.current) return;
    const original = legacyLinkRecord;
    if (form.targetNumber !== original.targetNumber || form.targetName !== original.targetName ||
        form.treatmentDate !== original.treatmentDate || form.medicine !== original.medicine ||
        form.dosage !== original.dosage) {
      setSaveError('投薬内容が編集中です。紐付け前に画面を開き直してください。');
      return;
    }
    if (!window.confirm(`既存の${original.treatmentDate}の投薬記録を、子牛台帳の${legacyLinkCalf.number}（${legacyLinkCalf.name || '名号未登録'}）に紐付けます。投薬内容・日付・費用・在庫は変更しません。続けますか？`)) return;
    const context = treatmentFormContext();
    setLegacyLinkBusy(true);
    setSaveError('');
    setLegacyLinkNotice('');
    try {
      const updated = await linkLegacyTreatmentToCalf(id, legacyLinkCalf.id, {
        targetNumber: original.targetNumber, targetName: original.targetName,
        treatmentDate: original.treatmentDate, medicine: original.medicine, dosage: original.dosage,
      });
      const current = treatmentFormContext();
      if (current.farmId !== context.farmId || current.userId !== context.userId ||
          current.planId !== context.planId || current.token !== context.token) {
        throw new Error('農場またはログイン状態が変わりました。画面を開き直して確認してください。');
      }
      setLegacyLinkRecord(updated);
      setLegacyLinkNotice('子牛台帳への紐付けが完了しました。既存の投薬内容は変更していません。');
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : '個体の紐付けを確認できませんでした。');
    } finally {
      setLegacyLinkBusy(false);
    }
  };

  const continueToSynchronization = openedFromBreedingCheck && String(form.breedingTreatmentType || '').includes('同期化');

  const checkLinkedTreatmentExpenses = async () => {
    if (mode !== 'edit' || !id || !legacyLinkRecord || expenseAuditBusy) return;
    const context = treatmentFormContext();
    setExpenseAuditBusy(true);
    setExpenseAuditMessage('');
    setExpenseRepairEligible(false);
    try {
      const records = await getExpensesList();
      if (JSON.stringify(treatmentFormContext()) !== JSON.stringify(context)) {
        throw new Error('農場またはログイン状態が変わりました。もう一度確認してください。');
      }
      const results = ([
        ['医薬品費', Number(legacyLinkRecord.medicineCost || 0)],
        ['診療費', Number(legacyLinkRecord.medicalFee || 0)],
      ] as const).filter(([, amount]) => amount > 0).map(([category, amount]) => {
        const related = records.filter(record => record.sourceType === 'treatment'
          && String(record.sourceId || '') === String(legacyLinkRecord.id)
          && record.category === category && !(record.sourceDetail?.trim() || ''));
        if (!related.length) return `${category} ${amount.toLocaleString('ja-JP')}円：紐付く経費記録なし`;
        if (related.length !== 1) return `${category}：紐付く経費が${related.length}件あります（重複の確認が必要）`;
        return Number(related[0].amount) === amount
          ? `${category} ${amount.toLocaleString('ja-JP')}円：経費への登録を確認`
          : `${category}：投薬記録${amount.toLocaleString('ja-JP')}円／経費記録${related[0].amount}円（金額不一致）`;
      });
      if (!results.length) {
        setExpenseAuditMessage('この投薬記録に、正の金額の医薬品費・診療費は登録されていません。');
        setExpenseAuditWarning(false);
        return;
      }
      setExpenseAuditMessage(results.join(' ／ '));
      setExpenseAuditWarning(results.some(result => !result.includes('経費への登録を確認')));
      // Only an unambiguous missing medicine expense may be explicitly repaired.
      const medicineAmount = Number(legacyLinkRecord.medicineCost || 0);
      const medicineMissing = results.some(result => result.startsWith('医薬品費 ') && result.includes('紐付く経費記録なし'));
      const suspectedDuplicate = records.some(record =>
        record.category === '医薬品費' && record.paymentDate === legacyLinkRecord.treatmentDate &&
        Number(record.amount) === medicineAmount && String(record.description || '').includes(legacyLinkRecord.medicine || '---') &&
        (record.target === `${legacyLinkRecord.targetNumber} ${legacyLinkRecord.targetName}`.trim() ||
          record.animalEarTag === legacyLinkRecord.targetNumber)
      );
      setExpenseRepairEligible(medicineAmount > 0 && medicineMissing &&
        legacyLinkRecord.medicineSource === 'veterinarian' && !suspectedDuplicate);
    } catch (error) {
      setExpenseAuditWarning(true);
      setExpenseAuditMessage(error instanceof Error ? error.message : '経費一覧の読み取りができませんでした。');
    } finally {
      setExpenseAuditBusy(false);
    }
  };

  const repairMissingMedicineExpense = async () => {
    if (mode !== 'edit' || !id || !legacyLinkRecord || !expenseRepairEligible || expenseRepairBusy || saving) return;
    const sourceId = String(legacyLinkRecord.id);
    const amount = Number(legacyLinkRecord.medicineCost || 0);
    if (!Number.isFinite(amount) || amount <= 0 || legacyLinkRecord.medicineSource !== 'veterinarian') return;
    if (!window.confirm(`投薬記録${sourceId}（${legacyLinkRecord.treatmentDate}・${legacyLinkRecord.medicine}）の医薬品費${amount.toLocaleString('ja-JP')}円を経費に登録します。別途登録した同じ経費がないことを確認しましたか？`)) return;
    const context = treatmentFormContext();
    setExpenseRepairBusy(true);
    setExpenseRepairEligible(false);
    setExpenseAuditMessage('');
    try {
      const [fresh, expenses] = await Promise.all([getTreatment(id), getExpensesList()]);
      const current = treatmentFormContext();
      if (JSON.stringify(current) !== JSON.stringify(context)) throw new Error('農場またはログイン状態が変わりました。登録していません。');
      const keys = ['id', 'medicineCost', 'medicineSource', 'treatmentDate', 'medicine', 'targetNumber', 'targetName'] as const;
      if (keys.some(key => String(fresh[key] ?? '') !== String(legacyLinkRecord[key] ?? ''))) {
        throw new Error('元の投薬記録が変更されています。再度経費を確認してください。');
      }
      if (expenses.some(record =>
        (record.sourceType === 'treatment' && String(record.sourceId) === sourceId && record.category === '医薬品費') ||
        (record.category === '医薬品費' && record.paymentDate === fresh.treatmentDate &&
          Number(record.amount) === amount && String(record.description || '').includes(fresh.medicine || '---') &&
          (record.target === `${fresh.targetNumber} ${fresh.targetName}`.trim() ||
            record.animalEarTag === fresh.targetNumber))
      )) throw new Error('関連する経費が存在する可能性があるため、登録を中止しました。');
      // Resolve the saved record's animal, not editable form fields. Refuse ambiguous
      // temporary numbers or missing ledger entries rather than misattribute costs.
      const [calves, cattle] = await Promise.all([getCalfList(), getCattleList()]);
      if (JSON.stringify(treatmentFormContext()) !== JSON.stringify(context)) {
        throw new Error('農場またはログイン状態が変わりました。登録していません。');
      }
      const calfMatches = calves.filter(calf => {
        const number = String(fresh.targetNumber || '').trim();
        const explicitId = String(fresh.targetCalfId || '').trim();
        const matchesId = explicitId && String(calf.id) === explicitId;
        const matchesNumber = [calf.calfNumber, calf.temporaryCalfNumber,
          formatTemporaryCalfNumber(calf.calfNumber, calf.birthday)]
          .some(value => String(value || '').trim() === number);
        return matchesId ? matchesNumber : (!explicitId && matchesNumber);
      });
      const cattleMatches = cattle.filter(cattle =>
        !fresh.targetCalfId && String(cattle.earTag || '').trim() === String(fresh.targetNumber || '').trim());
      if (calfMatches.length + cattleMatches.length !== 1) {
        throw new Error('対象牛を台帳で一意に確認できないため、経費を登録していません。');
      }
      const animal = calfMatches.length === 1 ? {
        animalType: 'calf' as const, animalId: String(calfMatches[0].id),
        animalEarTag: calfMatches[0].calfNumber, animalName: calfMatches[0].name || '',
      } : {
        animalType: 'cattle' as const, animalId: String(cattleMatches[0].id),
        animalEarTag: cattleMatches[0].earTag, animalName: cattleMatches[0].name || '',
      };
      // No treatment save: only the missing source-linked expense may be written.
      await upsertExpenseBySource({
        paymentDate: fresh.treatmentDate,
        category: '医薬品費',
        description: fresh.medicine ? `治療薬品：${fresh.medicine}` : '治療薬品費',
        amount: String(amount),
        vendor: fresh.veterinarian || '',
        paymentMethod: '',
        target: `${fresh.targetNumber} ${fresh.targetName}`.trim(),
        ...animal,
        sourceType: 'treatment',
        sourceId,
        memo: `治療記録から経費の登録漏れを確認後に追加（治療記録ID: ${sourceId}）`,
      });
      setExpenseAuditWarning(false);
      setExpenseAuditMessage(`医薬品費${amount.toLocaleString('ja-JP')}円を経費に登録しました。経費一覧で確認してください。`);
    } catch (error) {
      setExpenseAuditWarning(true);
      setExpenseAuditMessage(error instanceof Error ? error.message : '経費の登録状況を確認できませんでした。');
    } finally {
      setExpenseRepairBusy(false);
    }
  };

  const handleSubmit = async () => {
    if (savingRef.current) return;
    setSaveError('');
    setPartiallySavedTreatmentId(null);
    if ((linkedCalfId || initialTargetNumber.startsWith('TEMP-')) &&
        (linkedCalfLoading || linkedCalfError || !verifiedCalf)) {
      setSaveError(linkedCalfError || '子牛台帳との照合が完了していません。');
      return;
    }
    if (!validateForm()) return;
    if (form.medicine.trim() && !form.medicineSource && !(mode === 'edit' && id)) {
      alert('薬剤の使用元を選んでください。'); return;
    }
    if (form.medicineSource === 'farm_stock' && Number(form.medicineCost || 0) > 0) {
      alert('農場在庫から使用した医薬品は購入時に経費登録します。医薬品費を0円にして二重計上を防いでください。'); return;
    }
    if (form.medicineSource === 'farm_stock' && (!form.medicineInventoryBatchKey || !form.medicineInventoryQuantity || form.medicineInventoryQuantity <= 0)) {
      alert('使用する在庫と数量を選んでください。'); return;
    }

    savingRef.current = true;
    setSaving(true);
    const attempt = saveAttempt.current;
    const assertCurrent = () => assertSaveAttempt(attempt);
    let savedTreatmentId: string | null = null;
    try {
      aiDraft.assertCurrent();
      // A calf selected from the ledger may have no name. Re-check its ID and
      // identity at save time; never trust a temporary display number alone.
      if (selectedCalf && (mode === 'create' || isMedication || isObservation)) {
        const calf = await getCalf(selectedCalf.id);
        assertCurrent();
        const calves = await getCalfList();
        assertCurrent();
        if (calf.calfNumber !== selectedCalf.number ||
            (calf.name || '') !== selectedCalf.name ||
            (calf.birthday || '') !== selectedCalf.birthday) {
          throw new Error('選択した子牛の情報が変更されました。台帳から選び直してください。');
        }
        assertSafeLinkedCalfMedication(selectedCalf.id, calf, selectedCalf.number,
          form.targetNumber, form.targetName, calves);
      }
      if (linkedCalfId || initialTargetNumber.startsWith('TEMP-')) {
        // Re-read the source of truth immediately before writing: stale links,
        // changed records and ambiguous displayed temporary numbers must fail closed.
        if (!verifiedCalf) throw new Error('子牛台帳との照合が完了していません。');
        const calf = await getCalf(verifiedCalf.id);
        assertCurrent();
        const calves = await getCalfList();
        assertCurrent();
        if (!verifiedCalf || calf.calfNumber !== verifiedCalf.number ||
            (calf.name || '') !== verifiedCalf.name || (calf.birthday || '') !== verifiedCalf.birthday) {
          throw new Error('子牛台帳の内容が変更されました。誤記録を防ぐため保存していません。');
        }
        assertSafeLinkedCalfMedication(verifiedCalf.id, calf, initialTargetNumber,
          form.targetNumber, form.targetName, calves);
      }
      let verifiedCattle: TreatmentCattleIdentity | undefined;
      if (mode === 'create' && shouldVerifyTreatmentCattleAtSave(linkedCattleId, selectedCattleId, targetKind)) {
        const [cattleList, calfList] = await Promise.all([getCattleList(), getCalfList()]);
        assertCurrent();
        verifiedCattle = verifyTreatmentCattleAtSave(
          selectedCattleId || linkedCattleId || undefined, form.targetNumber, form.targetName,
          cattleList, calfList,
        );
      }
      let verifiedCourseId: string | undefined;
      // Link only an explicitly chosen source after rechecking the current ledgers.
      if (mode === 'create' && ['投薬', '経過観察'].includes(form.recordType || '') && initialRecordType === form.recordType && sourceTreatmentId) {
        const [source, cattle, calves, treatmentHistory] = await Promise.all([
          getTreatment(sourceTreatmentId), getCattleList(), getCalfList(), getTreatmentList(),
        ]);
        assertCurrent();
        verifiedCourseId = (form.recordType === '経過観察' ? verifiedObservationCourseLink : verifiedMedicationCourseLink)(source, {
          ...form, ...(verifiedCattle || {}),
          ...(verifiedCalf || selectedCalf
            ? { targetCalfId: (verifiedCalf || selectedCalf)?.id,
                targetCalfNumber: (verifiedCalf || selectedCalf)?.number }
            : {}),
        }, { cattle, calves }, treatmentHistory);
      }
      let verifiedScheduleReference: string | undefined;
      if (plannedScheduleId) {
        if (sourceScheduleId) throw new Error('予定の参照先が重複しています。予定を開き直してください。');
        const [schedule, cattle, calves] = await Promise.all([getSchedule(plannedScheduleId), getCattleList(), getCalfList()]);
        assertCurrent();
        const ledger = { cattle, calves };
        const target = resolveScheduleAnimal(schedule, ledger);
        const actual = resolveScheduleAnimal({ ...form, ...(verifiedCattle || {}),
          ...(verifiedCalf ? { targetAnimalKind: 'calf' } : {}) }, ledger);
        if (!isPendingSchedule(schedule) || schedule.synchronizationProgramId || !target || !actual ||
            target.animal !== actual.animal || target.kind !== actual.kind ||
            !treatmentScheduleAction(form.recordType) || treatmentScheduleAction(form.recordType) !== scheduleAction(schedule)) {
          throw new Error('予定の対象または作業内容が変わりました。予定を開き直してください。');
        }
        verifiedScheduleReference = scheduleReference(schedule);
      }
      let priorReference: string | undefined;
      if (priorProcedureId) {
        const [source, cattle, calves] = await Promise.all([getTreatment(priorProcedureId),getCattleList(),getCalfList()]);
        assertCurrent();
        const ledger = {cattle, calves};
        const oldTarget = resolveScheduleAnimal(source,ledger);
        const newTarget = resolveScheduleAnimal({...form,...(verifiedCattle || {}),...(verifiedCalf ? {targetAnimalKind:'calf'} : {})},ledger);
        if (!oldTarget || !newTarget || oldTarget.animal !== newTarget.animal || source.recordType !== '削蹄' || form.recordType !== '削蹄' || !source.nextProcedureDate || form.treatmentDate <= source.treatmentDate) throw new Error('次回削蹄の対象・実施日を確認してください。');
        priorReference = procedureReference(source);
      }
      const savedTreatment = await saveTreatment(attempt, verifiedCattle, verifiedCourseId, verifiedScheduleReference, priorReference);
      if (savedTreatment) savedTreatmentId = String(savedTreatment.id);
      assertCurrent();
      if (savedTreatment) {
        await syncTreatmentExpenses(savedTreatment, assertCurrent);
        // Treat expense verification as part of a successful save. A treatment may
        // be locally saved even when a separate expense write was interrupted.
        const expected = ([
          ['医薬品費', Number(form.medicineCost || 0)],
          ['診療費', Number(form.medicalFee || 0)],
        ] as const).filter(([, amount]) => amount > 0);
        if (expected.length) {
          const expenses = await getExpensesList();
          assertCurrent();
          for (const [category, amount] of expected) {
            const matches = expenses.filter(record => record.sourceType === 'treatment'
              && String(record.sourceId || '') === String(savedTreatment.id)
              && record.category === category && !(record.sourceDetail?.trim() || ''));
            if (matches.length !== 1 || Number(matches[0].amount) !== amount) {
              throw new Error(`${category}の経費反映を確認できませんでした。`);
            }
          }
        }
      }
      await completeSourceSchedule(assertCurrent);

      if (continueToSynchronization) {
        const query = new URLSearchParams({
          targetNumber: form.targetNumber,
          targetName: form.targetName,
          returnTo: returnTo || '/treatments'
        }).toString();
        navigate(`/schedules/synchronization/new?${query}`);
        return;
      }

      // Completing a breeding treatment is not a sale. Return to care history.
      navigate(returnTo || '/treatments');
    } catch (cause) {
      setPartiallySavedTreatmentId(savedTreatmentId);
      const explanation = cause instanceof Error ? cause.message : '治療記録の保存を確認できませんでした。入力内容と通信状態を確認してください。';
      setSaveError(savedTreatmentId
        ? `投薬・治療記録（ID: ${savedTreatmentId}）は保存された可能性がありますが、経費反映または後続処理を確認できませんでした。重複登録を防ぐため新規登録し直さず、元記録を開いて経費反映を確認してください。詳細：${explanation}`
        : explanation);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  if (loading) return <Typography>読み込み中...</Typography>;

  const recordType = form.recordType || '治療';
  const isBreedingTreatment = recordType === '繁殖治療';
  const isBreedingFinished = isBreedingTreatment && form.progress === '繁殖終了';
  const isPrevention = recordType === '予防';
  const needsDisease = recordType === '治療' || recordType === '繁殖治療';
  const isCastration = recordType === '去勢';
  const isHoof = recordType === '削蹄';
  const isProcedure = isProcedureType(recordType);
  const modernProcedure = isProcedure && hasProcedureOutcome(form);
  const compactHoof = isHoof && modernProcedure;
  // Existing clinical details must never be hidden when reopening a record.
  const showHoofClinical = compactHoof && (detailsOpen || form.procedurePurpose === '治療的削蹄' ||
    form.procedureOutcome === '異常あり' || Boolean(form.symptom || form.diagnosis || form.treatmentProcedure || form.medicine || form.dosage ||
      form.medicineCost || form.medicineSource || form.medicineInventoryBatchKey || form.withdrawalEndDate ||
      form.progress || form.nextScheduledDate));
  const showWithdrawalFields = Boolean(form.medicine?.trim());
  const withdrawal = judgeWithdrawal(form.withdrawalEndDate);
  const automaticWithdrawalAvailable = Boolean(selectedMedicine && selectedMedicine.autoCalculateWithdrawal !== false && selectedMedicine.meatWithdrawalDays !== undefined);
  const synchronizationCompact = openedFromSynchronizationSchedule && isBreedingTreatment;
  const pageTitle = isObservation
    ? mode === 'create' ? '経過・様子見を記録' : '経過・様子見を編集'
    : isMedication
    ? mode === 'create' ? '投薬を記録' : '投薬記録を編集'
    : isCastration ? mode === 'create' ? '去勢を記録' : '去勢記録を編集'
    : recordType === '除角' ? mode === 'create' ? '除角を記録' : '除角記録を編集'
    : isHoof ? mode === 'create' ? '削蹄を記録' : '削蹄記録を編集'
    : synchronizationCompact
    ? '同期化処置を実施'
    : openedFromBreedingCheck
      ? '繁殖検診・処置'
      : mode === 'create'
        ? continuationSource
          ? '継続治療を記録'
          : '治療記録を新規登録'
        : '治療記録を編集';

  const medicineStockFields = (
    <>
      {(isMedication || Boolean(form.medicine.trim())) && (
        <Stack spacing={1}>
          <TreatmentMedicineStockFields
            medicine={form.medicine} source={form.medicineSource || ''} batches={medicineBatches}
            selectedKey={form.medicineInventoryBatchKey} quantity={form.medicineInventoryQuantity}
            loading={medicineStockLoading} error={medicineStockError} syncWarning={medicineStockSyncWarning}
            disabled={saving} inventoryFirst={isMedication}
            beforeSource={isMedication ? <TextField label="投薬日" type="date" value={form.treatmentDate}
              onChange={event => handleTreatmentDateChange(event.target.value)}
              InputLabelProps={{ shrink: true }} required fullWidth /> : undefined}
            onSourceChange={source => {
              setForm(prev => ({ ...prev, medicineSource: source, medicineInventoryBatchKey: undefined, medicineInventoryQuantity: undefined }));
              if (isMedication && mode === 'edit' && source === 'farm_stock' && Number(form.medicineCost || 0) > 0) setDetailsOpen(true);
              if (source === 'farm_stock') setMedicineStockReload(value => value + 1);
            }}
            onReload={() => setMedicineStockReload(value => value + 1)}
            onSelectBatch={handleMedicineStockSelection}
            onQuantityChange={quantity => setForm(prev => ({ ...prev, medicineInventoryQuantity: quantity }))}
          />
          {medicineStockNotice && <Alert severity="info">{medicineStockNotice}</Alert>}
        </Stack>
      )}
    </>
  );

  const observationFields = (
    <Stack spacing={1.5}>
      <TextField label="観察日" type="date" value={form.treatmentDate}
        onChange={(event) => handleTreatmentDateChange(event.target.value)} InputLabelProps={{ shrink: true }} required fullWidth />
      <TextField label="観察した状態（任意）" value={form.symptom}
        onChange={(event) => setValue('symptom', event.target.value)} fullWidth />
      <TextField label="経過" select value={form.progress || '様子見'}
        onChange={(event) => setValue('progress', event.target.value)} fullWidth>
        {['治療中', '経過観察', '様子見', '回復', '要再診'].map(status => <MenuItem key={status} value={status}>{status}</MenuItem>)}
      </TextField>
      <TextField label="次回確認予定日（任意）" type="date" value={form.nextScheduledDate || ''}
        onChange={(event) => setValue('nextScheduledDate', event.target.value)} disabled={form.progress === '回復'}
        InputLabelProps={{ shrink: true }} fullWidth />
      <TextField label="メモ（任意）" value={form.note} onChange={(event) => setValue('note', event.target.value)} multiline minRows={2} fullWidth />
      {(form.medicine.trim() || form.dosage.trim() || form.medicineSource || form.medicineInventoryBatchKey || Number(form.medicineCost || 0) > 0 || Number(form.medicalFee || 0) > 0) && (
        <Alert severity="warning">
          切替前の投薬情報が残っています。経過・様子見だけを保存するには投薬内容を消してください。
          <Button color="inherit" size="small" onClick={() => {
            setSelectedMedicine(null);
            setForm(prev => ({ ...prev, medicine: '', dosage: '', medicineSource: '',
              medicineInventoryBatchKey: undefined, medicineInventoryQuantity: undefined,
              medicineCost: '', medicalFee: '', withdrawalEndDate: '' }));
          }}>投薬情報を消して経過だけ記録</Button>
        </Alert>
      )}
      <Typography color="text.secondary">薬を使用した場合は「投薬を記録」を選んでください。ここでは在庫や医薬品費を変更しません。</Typography>
    </Stack>
  );

  const medicationFields = (
    <Stack spacing={1.5}>
      {medicineStockFields}
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 2fr) minmax(0, 1fr)' }, gap: 1.5, alignItems: 'start' }}>
        <MedicineSearchField value={form.medicine} onChange={handleMedicineChange} required />
        <DosageInput value={form.dosage} onChange={value => setValue('dosage', value)} required />
      </Box>
      <Typography fontWeight={800}>費用</Typography>
      <Grid container spacing={1.25}>
        <Grid item xs={12} sm={6}>
          <TextField label="医薬品費（円）" type="number" value={form.medicineCost || ''}
            onChange={event => setValue('medicineCost', event.target.value)} inputProps={{ min: 0, step: 1 }}
            helperText={form.medicineSource === 'farm_stock'
              ? '農場在庫の購入費と重複しないよう、0円にしてください。'
              : '金額が未確定の場合は空欄で保存し、後から修正できます。'} fullWidth />
        </Grid>
        <Grid item xs={12} sm={6}>
          <TextField label="診療費（円）" type="number" value={form.medicalFee || ''}
            onChange={event => setValue('medicalFee', event.target.value)} inputProps={{ min: 0, step: 1 }}
            helperText="金額が未確定の場合は空欄で保存し、後から修正できます。" fullWidth />
        </Grid>
      </Grid>
      {mode === 'edit' && legacyLinkRecord?.recordType === '投薬' && (
        <Stack spacing={0.75}>
          <Button type="button" variant="outlined" disabled={expenseAuditBusy || saving}
            onClick={() => void checkLinkedTreatmentExpenses()}>
            {expenseAuditBusy ? '経費を確認中...' : 'この投薬記録の経費反映を確認'}
          </Button>
          {expenseAuditMessage && <Alert severity={expenseAuditWarning ? 'warning' : 'success'}>
            {expenseAuditMessage}
            {expenseAuditWarning && '　確認のみです。経費の追加・修正・削除はしていません。別経路の経費登録がないかも確認してください。'}
          </Alert>}
          {expenseRepairEligible && <Button type="button" variant="outlined" color="warning"
            disabled={expenseRepairBusy || saving} onClick={() => void repairMissingMedicineExpense()}>
            {expenseRepairBusy ? '経費登録を確認中...' : '不足している医薬品費だけを経費に登録'}
          </Button>}
        </Stack>
      )}
      {selectedMedicine && <Alert severity={automaticWithdrawalAvailable ? 'info' : 'warning'}>
        {automaticWithdrawalAvailable
          ? `薬品マスターの肉・出荷 ${selectedMedicine.meatWithdrawalDays}日を基に休薬終了日の目安を入力します。製品表示・獣医師の指示を確認してください。`
          : '薬品マスターに休薬期間が登録されていません。製品表示・獣医師の指示を確認してください。'}
        {selectedMedicine.milkWithdrawalHours !== undefined ? ` 乳の制限期間：${selectedMedicine.milkWithdrawalHours}時間。` : ''}
        {selectedMedicine.withdrawalNote ? ` ${selectedMedicine.withdrawalNote}` : ''}
      </Alert>}
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 1fr) minmax(0, 2fr)' }, gap: 1.5, alignItems: 'start' }}>
        <Stack spacing={1}>
          <TextField label="休薬期間終了日" type="date" value={form.withdrawalEndDate}
            onChange={event => setValue('withdrawalEndDate', event.target.value)} InputLabelProps={{ shrink: true }}
            helperText="休薬期間がある場合は、製品表示・獣医師の指示に沿って入力してください。" fullWidth />
          {form.withdrawalEndDate && <Typography color="text.secondary">
            休薬判定：{withdrawal} / あと{daysUntil(form.withdrawalEndDate)}日
          </Typography>}
        </Stack>
        <TextField label="メモ" value={form.note} onChange={event => setValue('note', event.target.value)} multiline minRows={2} fullWidth />
      </Box>

    </Stack>
  );

  const continuationFields = continuationSource ? (
    <Stack spacing={1.5}>
      <Alert severity="info">
        前回の治療を引き継いで記録します。
        {continuationSource.treatmentDate ? ` 前回：${continuationSource.treatmentDate}` : ''}
        {continuationSource.symptom ? ` / 症状：${continuationSource.symptom}` : ''}
      </Alert>

      <Grid container spacing={1.25}>
        <Grid item xs={12} sm={isPrevention ? 12 : 6}>
          <TextField
            label="治療日"
            type="date"
            value={form.treatmentDate}
            onChange={(e) => handleTreatmentDateChange(e.target.value)}
            InputLabelProps={{ shrink: true }}
            required
            fullWidth
          />
        </Grid>
        {!isPrevention && <Grid item xs={12} sm={6}>
          <TextField label="経過" select value={form.progress} onChange={(e) => setValue('progress', e.target.value)} fullWidth>
            {modernProcedure && <MenuItem value="">治療経過なし</MenuItem>}
            <MenuItem value="治療中">治療中</MenuItem>
            <MenuItem value="経過観察">経過観察</MenuItem>
            <MenuItem value="様子見">様子見</MenuItem>
            <MenuItem value="回復">回復</MenuItem>
            <MenuItem value="要再診">要再診</MenuItem>
          </TextField>
        </Grid>}
      </Grid>

      <Grid container spacing={1.25}>
        <Grid item xs={12} sm={6}><MedicineSearchField value={form.medicine} onChange={handleMedicineChange} /></Grid>
        <Grid item xs={12} sm={6}><DosageInput value={form.dosage} onChange={value => setValue('dosage', value)} /></Grid>
      </Grid>
      {medicineStockFields}

      {form.progress === '回復' && (
        <Alert severity="success">保存すると治療を終了します。次回治療予定は表示されなくなり、治療履歴と残っている休薬期間は保持します。</Alert>
      )}
      <TextField
        label="次回予定日（任意）"
        type="date"
        value={form.nextScheduledDate || ''}
        onChange={(e) => setValue('nextScheduledDate', e.target.value)}
        InputLabelProps={{ shrink: true }}
        disabled={form.progress === '回復'}
        fullWidth
      />

      {showWithdrawalFields && (
        <Stack spacing={1}>
          {selectedMedicine && (
            <Alert severity={automaticWithdrawalAvailable ? 'info' : 'warning'}>
              {automaticWithdrawalAvailable
                ? `薬品マスターの肉・出荷 ${selectedMedicine.meatWithdrawalDays}日を基に休薬終了日の目安を自動入力しました。`
                : 'この薬品には肉・出荷の制限期間が登録されていません。必要なら休薬終了日を入力してください。'}
            </Alert>
          )}
          <TextField
            label="休薬期間終了日"
            type="date"
            value={form.withdrawalEndDate}
            onChange={(e) => setValue('withdrawalEndDate', e.target.value)}
            InputLabelProps={{ shrink: true }}
            fullWidth
          />
        </Stack>
      )}

      <TextField label="メモ" value={form.note} onChange={(e) => setValue('note', e.target.value)} multiline minRows={2} fullWidth />

      <Button variant="outlined" onClick={() => setDetailsOpen((open) => !open)} fullWidth>
        {detailsOpen ? '前回情報・費用を閉じる' : '前回情報・費用を確認・修正'}
      </Button>

      {detailsOpen && (
        <Stack spacing={1.5}>
          {!isPrevention && <TextField
            label="症状"
            value={form.symptom}
            onChange={(e) => setValue('symptom', e.target.value)}
            fullWidth
          />}
          <Grid container spacing={1.25}>
            {!isPrevention && <Grid item xs={12} sm={6}>
              <DiseaseSearchField
                label="疾病名（診断名）"
                value={form.diagnosis}
                masterId={form.diseaseMasterId}
                onChange={(value, masterId) => { setValue('diagnosis', value); setForm((prev) => ({ ...prev, diseaseMasterId: masterId })); }}
              />
            </Grid>}
            <Grid item xs={12} sm={isPrevention ? 12 : 6}>
              <TreatmentProcedureSearchField
                value={form.treatmentProcedure || ''}
                masterId={form.treatmentProcedureMasterId}
                onChange={(value, masterId) => setForm((prev) => ({ ...prev, treatmentProcedure: value, treatmentProcedureMasterId: masterId }))}
              />
            </Grid>
          </Grid>
          <Grid container spacing={1.25}>
            <Grid item xs={12} sm={4}><TextField label="医薬品費（円）" type="number" value={form.medicineCost || ''} onChange={(e) => setValue('medicineCost', e.target.value)} inputProps={{ min: 0, step: 1 }} fullWidth /></Grid>
            <Grid item xs={12} sm={4}><TextField label="診療費（円）" type="number" value={form.medicalFee || ''} onChange={(e) => setValue('medicalFee', e.target.value)} inputProps={{ min: 0, step: 1 }} fullWidth /></Grid>
            <Grid item xs={12} sm={4}>{modernProcedure ? <TextField label="実施者（削蹄師・獣医師など）" value={form.procedurePerformer ?? form.veterinarian ?? ''} onChange={e => setValue('procedurePerformer',e.target.value)} fullWidth /> : <StaffSearchField label="獣医師名" value={form.veterinarian} onChange={(value) => setValue('veterinarian', value)} />}</Grid>
          </Grid>
        </Stack>
      )}
    </Stack>
  ) : null;

  const hoofFields = (
    <Stack spacing={1.5}>
      <TextField label="削蹄の目的" select required value={form.procedurePurpose || ''} onChange={e => setValue('procedurePurpose', e.target.value)} fullWidth>
        <MenuItem value="">選択してください</MenuItem>
        {hoofPurposes.map(p => <MenuItem key={p} value={p}>{p}</MenuItem>)}
      </TextField>
      <TextField label="実施後の状態" select value={form.procedureOutcome} onChange={e => setForm(prev => ({ ...prev, procedureOutcome: e.target.value, hoofAbnormality: e.target.value === '未確認' ? '未記録' : e.target.value }))} fullWidth>
        {procedureOutcomes.map(outcome => <MenuItem key={outcome} value={outcome}>{outcome}</MenuItem>)}
      </TextField>
      <Grid container spacing={1.25}>
        <Grid item xs={12} sm={6}><TextField label="実施者（任意）" value={form.procedurePerformer ?? form.veterinarian ?? ''} onChange={e => setValue('procedurePerformer',e.target.value)} fullWidth /></Grid>
        <Grid item xs={12} sm={6}><TextField label={form.procedurePurpose === '治療的削蹄' ? '診療・処置費（円）' : '削蹄料（円）'} type="number" value={form.medicalFee || ''} onChange={e => setValue('medicalFee',e.target.value)} inputProps={{min:0,step:1}} fullWidth /></Grid>
        <Grid item xs={12}><TextField label="次回削蹄日（任意）" type="date" value={form.nextProcedureDate || ''} onChange={e => setValue('nextProcedureDate',e.target.value)} InputLabelProps={{shrink:true}} fullWidth /></Grid>
      </Grid>
      <TextField label="メモ" value={form.note} onChange={e => setValue('note',e.target.value)} multiline minRows={2} fullWidth />
      {!showHoofClinical && <Button variant="outlined" onClick={() => setDetailsOpen(true)}>治療・投薬や経過の詳細を入力</Button>}
      {showHoofClinical && <Stack spacing={1.25}>
        <Typography fontWeight={800}>治療・投薬・経過（必要な場合）</Typography>
        <TextField label="症状・蹄の所見（任意）" value={form.symptom} onChange={e => setValue('symptom',e.target.value)} fullWidth />
        <DiseaseSearchField label="疾病名（任意）" value={form.diagnosis} masterId={form.diseaseMasterId} onChange={(value,masterId) => setForm(prev => ({...prev, diagnosis:value, diseaseMasterId:masterId}))} />
        <TreatmentProcedureSearchField value={form.treatmentProcedure || ''} masterId={form.treatmentProcedureMasterId} onChange={(value,masterId) => setForm(prev => ({...prev,treatmentProcedure:value,treatmentProcedureMasterId:masterId}))} />
        <Grid container spacing={1.25}>
          <Grid item xs={12} sm={6}><MedicineSearchField value={form.medicine} onChange={handleMedicineChange} /></Grid>
          <Grid item xs={12} sm={6}><DosageInput value={form.dosage} onChange={value => setValue('dosage',value)} /></Grid>
          <Grid item xs={12} sm={6}><TextField label="医薬品費（円）" type="number" value={form.medicineCost || ''} onChange={e => setValue('medicineCost',e.target.value)} inputProps={{min:0,step:1}} fullWidth /></Grid>
        </Grid>
        {medicineStockFields}
        {(showWithdrawalFields || form.withdrawalEndDate) && <>
          {selectedMedicine && <Alert severity={automaticWithdrawalAvailable ? 'info' : 'warning'}>製品表示・獣医師の指示を優先し、休薬終了日を確認してください。</Alert>}
          <TextField label="休薬期間終了日" type="date" value={form.withdrawalEndDate} onChange={e => setValue('withdrawalEndDate',e.target.value)} InputLabelProps={{shrink:true}} fullWidth />
          <Typography color="text.secondary">休薬判定：{withdrawal}</Typography>
        </>}
        <Grid container spacing={1.25}>
          <Grid item xs={12} sm={6}><TextField label="治療経過（任意）" select value={form.progress || ''} onChange={e => setValue('progress',e.target.value)} fullWidth>
            <MenuItem value="">治療経過なし</MenuItem>
            {['治療中','経過観察','様子見','回復','要再診'].map(p => <MenuItem key={p} value={p}>{p}</MenuItem>)}
          </TextField></Grid>
          <Grid item xs={12} sm={6}><TextField label="次回経過確認日（任意）" type="date" value={form.nextScheduledDate || ''} onChange={e => setValue('nextScheduledDate',e.target.value)} InputLabelProps={{shrink:true}} fullWidth /></Grid>
        </Grid>
      </Stack>}
    </Stack>
  );

  const detailFields = (
    <Stack spacing={1.5}>
      <Grid container spacing={1.25}>
        {!isPrevention && <Grid item xs={12} sm={6}>
          <DiseaseSearchField
            label={isBreedingTreatment ? '繁殖診断名' : isProcedure ? '疾病名（任意）' : '疾病名（診断名）'}
            value={form.diagnosis}
            masterId={form.diseaseMasterId}
            onChange={(value, masterId) => { setValue('diagnosis', value); setForm((prev) => ({ ...prev, diseaseMasterId: masterId })); }}
            required={synchronizationCompact || openedFromBreedingCheck ? false : needsDisease}
          />
        </Grid>}
        <Grid item xs={12} sm={isPrevention ? 12 : 6}>
          <TreatmentProcedureSearchField value={form.treatmentProcedure || ''} masterId={form.treatmentProcedureMasterId} onChange={(value, masterId) => setForm((prev) => ({ ...prev, treatmentProcedure: value, treatmentProcedureMasterId: masterId }))} required={isProcedure} />
        </Grid>
      </Grid>

      {isProcedure && (
        <Stack spacing={1.25}>
          {!modernProcedure && <Button variant="outlined" onClick={() => setForm(prev => ({ ...prev, procedureOutcome: prev.hoofAbnormality === '異常なし' ? '異常なし' : prev.hoofAbnormality === '異常あり' ? '異常あり' : '未確認' }))}>実施後の状態を区別して記録する</Button>}
          {modernProcedure && <>
            {isHoof && <TextField label="削蹄の目的" select required value={form.procedurePurpose || ''} onChange={e => setValue('procedurePurpose', e.target.value)} fullWidth>
              <MenuItem value="">選択してください</MenuItem>
              {hoofPurposes.map(p => <MenuItem key={p} value={p}>{p}</MenuItem>)}
            </TextField>}
            <TextField label="実施後の状態" select value={form.procedureOutcome} onChange={e => setForm(prev => ({ ...prev, procedureOutcome: e.target.value, ...(isHoof ? { hoofAbnormality: e.target.value === '未確認' ? '未記録' : e.target.value } : {}) }))} fullWidth>
              {procedureOutcomes.map(outcome => <MenuItem key={outcome} value={outcome}>{outcome}</MenuItem>)}
            </TextField>
          </>}
        </Stack>
      )}
      {isHoof && !modernProcedure && (
        <TextField label="異常の有無" select value={form.hoofAbnormality || '未記録'} onChange={(e) => setValue('hoofAbnormality', e.target.value)} fullWidth>
          {hoofAbnormalityOptions.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}
        </TextField>
      )}

      <Grid container spacing={1.25}>
        <Grid item xs={12} sm={6}><MedicineSearchField value={form.medicine} onChange={handleMedicineChange} /></Grid>
        <Grid item xs={12} sm={6}><DosageInput value={form.dosage} onChange={value => setValue('dosage', value)} /></Grid>
      </Grid>
      {medicineStockFields}

      <Grid container spacing={1.25}>
        <Grid item xs={12} sm={6}>
          <TextField
            label="医薬品費（円）"
            type="number"
            value={form.medicineCost || ''}
            onChange={(e) => setValue('medicineCost', e.target.value)}
            inputProps={{ min: 0, step: 1 }}
            fullWidth
          />
        </Grid>
        <Grid item xs={12} sm={6}>
          <TextField
            label={modernProcedure && isHoof && form.procedurePurpose !== '治療的削蹄' ? "削蹄料（円）" : modernProcedure ? "診療・処置費（円）" : "診療費（円）"}
            type="number"
            value={form.medicalFee || ''}
            onChange={(e) => setValue('medicalFee', e.target.value)}
            inputProps={{ min: 0, step: 1 }}
            fullWidth
          />
        </Grid>
      </Grid>

      {showWithdrawalFields ? (
        <Stack spacing={1}>
          {selectedMedicine && (
            <Alert severity={automaticWithdrawalAvailable ? 'info' : 'warning'}>
              {automaticWithdrawalAvailable
                ? `薬品マスターの肉・出荷 ${selectedMedicine.meatWithdrawalDays}日を基に休薬終了日の目安を自動入力しました。製品表示・獣医師の指示を優先し、必要なら日付を修正してください。`
                : 'この薬品には肉・出荷の制限期間が登録されていません。製品表示・獣医師の指示を確認して休薬終了日を入力してください。'}
              {selectedMedicine.milkWithdrawalHours !== undefined ? ` 乳の制限期間：${selectedMedicine.milkWithdrawalHours}時間。` : ''}
              {selectedMedicine.withdrawalNote ? ` ${selectedMedicine.withdrawalNote}` : ''}
            </Alert>
          )}
          <Grid container spacing={1.25} alignItems="center">
            <Grid item xs={12} sm={6}><TextField label="休薬期間終了日" type="date" value={form.withdrawalEndDate} onChange={(e) => setValue('withdrawalEndDate', e.target.value)} InputLabelProps={{ shrink: true }} fullWidth /></Grid>
            <Grid item xs={12} sm={6}><Typography color="text.secondary">休薬判定：{withdrawal}{form.withdrawalEndDate ? ` / あと${daysUntil(form.withdrawalEndDate)}日` : ''}</Typography></Grid>
          </Grid>
        </Stack>
      ) : (
        <Typography color="text.secondary">薬剤を使用した場合のみ、休薬情報を入力してください。</Typography>
      )}

      <Grid container spacing={1.25}>
        <Grid item xs={12} sm={isPrevention ? 6 : 4}>{modernProcedure ? <TextField label="実施者（削蹄師・獣医師など）" value={form.procedurePerformer ?? form.veterinarian ?? ''} onChange={e => setValue('procedurePerformer',e.target.value)} fullWidth /> : <StaffSearchField label="獣医師名" value={form.veterinarian} onChange={(value) => setValue('veterinarian', value)} />}</Grid>
        {!isPrevention && <Grid item xs={12} sm={4}>
          <TextField label={modernProcedure ? "治療経過（必要な場合）" : "経過"} select value={form.progress} onChange={(e) => setValue('progress', e.target.value)} fullWidth>
            {modernProcedure && <MenuItem value="">治療経過なし</MenuItem>}
            <MenuItem value="治療中">治療中</MenuItem>
            <MenuItem value="経過観察">経過観察</MenuItem>
            <MenuItem value="様子見">様子見</MenuItem>
            {isBreedingTreatment ? (
              [
                <MenuItem key="繁殖継続" value="繁殖継続">繁殖継続</MenuItem>,
                <MenuItem key="繁殖終了" value="繁殖終了">繁殖終了</MenuItem>,
                <MenuItem key="要再診" value="要再診">要再診</MenuItem>
              ]
            ) : (
              [
                <MenuItem key="回復" value="回復">回復</MenuItem>,
                <MenuItem key="要再診" value="要再診">要再診</MenuItem>
              ]
            )}
          </TextField>
        </Grid>}
        <Grid item xs={12} sm={isPrevention ? 6 : 4}>
          <TextField
            label={isBreedingTreatment ? '次回予定日（再診・発情確認・授精）' : modernProcedure ? '次回経過確認日（任意）' : '次回予定日（任意）'}
            type="date"
            value={form.nextScheduledDate || ''}
            onChange={(e) => setValue('nextScheduledDate', e.target.value)}
            InputLabelProps={{ shrink: true }}
            fullWidth
          />
        </Grid>
      </Grid>

      {modernProcedure && isHoof && <TextField label="次回削蹄日（任意）" type="date" value={form.nextProcedureDate || ''} onChange={e => setValue('nextProcedureDate', e.target.value)} InputLabelProps={{shrink:true}} fullWidth />}
      <TextField label="メモ" value={form.note} onChange={(e) => setValue('note', e.target.value)} multiline minRows={2} fullWidth />
    </Stack>
  );

  return (
    <Stack spacing={1.25} sx={isMedication ? { width: '100%', maxWidth: 1100, mx: 'auto', minWidth: 0 } : undefined}>
      <Typography variant="h5" fontWeight={800}>{pageTitle}</Typography>
      <AiRecordDraftNotice draft={aiDraft.draft} />
      {mode === 'create' && (form.recordType === '治療' || form.recordType === '投薬' || form.recordType === '経過観察') && !openedFromSynchronizationSchedule && !openedFromBreedingCheck && !continuationSource && (
        <TextField label="記録する内容" select value={isMedication ? '投薬' : isObservation ? '経過観察' : '治療'}
          onChange={(event) => setForm(prev => ({ ...prev, recordType: event.target.value }))}
          helperText="治療・処置の内容、または薬を投与した実績を選んでください。入力済みの内容は切替時も保持します。"
          fullWidth>
          <MenuItem value="治療">治療・処置を記録</MenuItem>
          <MenuItem value="投薬">投薬を記録</MenuItem>
          <MenuItem value="経過観察">経過・様子見だけを記録</MenuItem>
        </TextField>
      )}
      {saveError && <Alert severity="error">{saveError}{partiallySavedTreatmentId && <Button component={RouterLink} to={`/treatments/${encodeURIComponent(partiallySavedTreatmentId)}/edit`} size="small" variant="outlined" sx={{ ml: 1 }}>保存済み記録を確認</Button>}</Alert>}
      {linkedCalfError && <Alert severity="error">{linkedCalfError}</Alert>}
      {linkedCalfLoading && <Alert severity="info">子牛台帳の対象を確認しています。</Alert>}
      {mode === 'create' && isMedication && initialRecordType === '投薬' && sourceTreatmentId && (
        <Alert severity="info">選択した治療に追加投薬として記録します。保存前に元の治療と同じ個体か確認し、一致しなければ保存を中止します。</Alert>
      )}
      {mode === 'create' && isObservation && initialRecordType === '経過観察' && sourceTreatmentId && (
        <Alert severity="info">選択した治療の経過・様子見を記録します。回復を選ぶとこの治療は終了扱いになります。対象牛と元治療を保存前に再確認します。</Alert>
      )}
      {isMedication && <Typography color="text.secondary">
        使った薬と量を記録します。農場在庫は保存時に使用数量分を減らします。
      </Typography>}
      {mode === 'create' && isBreedingTreatment && !openedFromSynchronizationSchedule && !openedFromBreedingCheck && (
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          <Button component={RouterLink} to="/schedules/synchronization/new" variant="contained">同期化を開始</Button>
          <Button component={RouterLink} to="/schedules/synchronization/progress" variant="outlined">同期化進捗</Button>
        </Stack>
      )}
      {openedFromSynchronizationSchedule && (
        <Alert severity="info">同期化プログラムの予定から開いています。保存すると、この予定を完了にします。</Alert>
      )}
      {openedFromBreedingCheck && (
        <Alert severity="info">繁殖検診の所見を記録し、必要な場合だけ治療・処置を選びます。</Alert>
      )}
      <Card>
        <CardContent sx={{ p: { xs: 1.5, sm: 2 }, '&:last-child': { pb: { xs: 1.5, sm: 2 } } }}>
          <Stack spacing={1.5}>
            {openedFromAnimal && isMedication ? (
              <Stack direction="row" spacing={1.5} alignItems="center" useFlexGap flexWrap="wrap"
                sx={{ p: 1.5, bgcolor: 'action.hover', borderRadius: 1, overflowWrap: 'anywhere' }}>
                <Typography variant="body2" color="text.secondary">対象個体</Typography>
                <Typography fontWeight={800}>耳標番号：{verifiedCalf ? formatTemporaryCalfNumber(verifiedCalf.number, verifiedCalf.birthday) : formatTemporaryCalfNumber(form.targetNumber)}</Typography>
                <Typography fontWeight={800}>{form.targetName || (verifiedCalf ? '名号未登録' : '')}</Typography>
              </Stack>
            ) : openedFromAnimal ? (
              <Card variant="outlined">
                <CardContent sx={{ py: 1.25, px: 1.5, '&:last-child': { pb: 1.25 } }}>
                  <Grid container spacing={1} alignItems="center">
                    <Grid item xs={12} sm={3}><Typography fontWeight={900}>対象個体</Typography></Grid>
                    <Grid item xs={12} sm={9}>
                      <Stack spacing={0.5} sx={{ minWidth: 0 }}>
                        <Typography variant="body1" fontWeight={800}>{form.targetName || (verifiedCalf ? '名号未登録' : '')}</Typography>
                        <Typography color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                          耳標番号：{verifiedCalf ? formatTemporaryCalfNumber(verifiedCalf.number, verifiedCalf.birthday) : formatTemporaryCalfNumber(form.targetNumber)}
                        </Typography>
                        {verifiedCalf && verifiedCalf.number.startsWith('TEMP-') && !/^\d{4}-\d{2}-\d{2}/.test(verifiedCalf.birthday) && (
                          <Typography variant="caption" color="text.secondary">子牛台帳に生年月日の記録がないため、仮番号の日付を表示できません。</Typography>
                        )}
                      </Stack>
                    </Grid>
                  </Grid>
                </CardContent>
              </Card>
            ) : (
              <Grid container spacing={1.25}>
                {aiDraft.draft && <Grid item xs={12}>
                  <TextField label="対象区分" select value={targetKind}
                    onChange={(event) => { setTargetKind(event.target.value as typeof targetKind); setSelectedCalf(null); }} fullWidth>
                    <MenuItem value="">台帳から選択して確認</MenuItem>
                    <MenuItem value="cattle">成牛</MenuItem>
                    <MenuItem value="calf">子牛</MenuItem>
                  </TextField>
                </Grid>}
                <Grid item xs={12} sm={6}>
                  <CattlePicker label={compactHoof ? '登録済み牛から選択' : '登録済み繁殖牛から選択'} onSelect={(cattle) => {
                    setTargetKind('cattle');
                    setSelectedCalf(null);
                    setSelectedCattleId(String(cattle.id));
                    setForm((prev) => ({ ...prev, targetNumber: cattle.earTag, targetName: cattle.name }));
                  }} />
                </Grid>
                <Grid item xs={12} sm={6}>
                  <CalfPicker label="登録済み子牛から選択" onSelect={(calf) => {
                    setTargetKind('calf');
                    setSelectedCattleId(null);
                    setSelectedCalf({ id: String(calf.id), number: calf.calfNumber,
                      name: calf.name || '', birthday: calf.birthday || '' });
                    setForm((prev) => ({ ...prev, targetNumber: calf.calfNumber, targetName: calf.name || '' }));
                  }} />
                </Grid>
                <Grid item xs={12} sm={6}><TextField label="耳標番号" value={form.targetNumber} onChange={(e) => setValue('targetNumber', e.target.value)} required fullWidth /></Grid>
                <Grid item xs={12} sm={6}><TextField label={(isMedication || compactHoof) && targetKind === 'calf' ? '名号（未登録でも可）' : '名号'} value={form.targetName} onChange={(e) => setValue('targetName', e.target.value)} required={!((isMedication || compactHoof) && targetKind === 'calf')} fullWidth /></Grid>
              </Grid>
            )}

            {isMedication || isObservation ? null : synchronizationCompact ? (
              <>
                <Alert severity="info">予定：{form.symptom || '同期化処置'}</Alert>
                <TextField label="実施日" type="date" value={form.treatmentDate} onChange={(e) => handleTreatmentDateChange(e.target.value)} InputLabelProps={{ shrink: true }} required fullWidth />
              </>
            ) : openedFromBreedingCheck ? (
              <Grid container spacing={1.25}>
                <Grid item xs={12} sm={8}>
                  <TextField
                    label="検診所見"
                    value={form.symptom}
                    onChange={(e) => setValue('symptom', e.target.value)}
                    required
                    placeholder="例：無発情、発情微弱、卵巣所見、長期不受胎"
                    fullWidth
                  />
                </Grid>
                <Grid item xs={12} sm={4}><TextField label="検診日" type="date" value={form.treatmentDate} onChange={(e) => handleTreatmentDateChange(e.target.value)} InputLabelProps={{ shrink: true }} required fullWidth /></Grid>
              </Grid>
            ) : continuationSource ? null : compactHoof ? (
              <TextField label="実施日" type="date" value={form.treatmentDate} onChange={e => handleTreatmentDateChange(e.target.value)} InputLabelProps={{shrink:true}} required fullWidth />
            ) : (
              <Grid container spacing={1.25}>
                <Grid item xs={12} sm={isPrevention ? 6 : 4}>
                  <TextField label="治療区分" select value={recordType} onChange={(e) => setValue('recordType', e.target.value)} fullWidth>
                    {recordTypeOptions.map((item) => <MenuItem key={item.value} value={item.value}>{item.label}</MenuItem>)}
                  </TextField>
                </Grid>
                {!isPrevention && <Grid item xs={12} sm={5}>
                  <TextField
                    label={needsDisease ? '症状' : '症状（任意）'}
                    value={form.symptom}
                    onChange={(e) => setValue('symptom', e.target.value)}
                    required={needsDisease}
                    placeholder={isBreedingTreatment ? '例：無発情、発情微弱、再発情、長期不受胎' : undefined}
                    fullWidth
                  />
                </Grid>}
                <Grid item xs={12} sm={isPrevention ? 6 : 3}><TextField label={modernProcedure ? "実施日" : "治療日"} type="date" value={form.treatmentDate} onChange={(e) => handleTreatmentDateChange(e.target.value)} InputLabelProps={{ shrink: true }} required fullWidth /></Grid>
              </Grid>
            )}

            {isBreedingTreatment && (
              <>
                {!synchronizationCompact && !openedFromBreedingCheck && (
                  <Alert severity="info">
                    繁殖に関する診断・処置を記録し、次回予定には再診、発情確認、授精予定などの日付を入力します。
                  </Alert>
                )}
                <TextField
                  label={openedFromBreedingCheck ? '治療・処置（必要な場合）' : '繁殖処置区分'}
                  select
                  value={form.breedingTreatmentType || ''}
                  onChange={(e) => setValue('breedingTreatmentType', e.target.value)}
                  required={!openedFromBreedingCheck}
                  fullWidth
                >
                  <MenuItem value="">{openedFromBreedingCheck ? '処置なし' : '選択してください'}</MenuItem>
                  {breedingTreatmentTypeOptions.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}
                </TextField>
              </>
            )}

            {isObservation ? observationFields : isMedication ? medicationFields : continuationSource ? continuationFields : synchronizationCompact || openedFromBreedingCheck ? (
              <>
                <Button variant="outlined" onClick={() => setDetailsOpen((open) => !open)} fullWidth>
                  {detailsOpen ? '詳細を閉じる' : '詳細を入力'}
                </Button>
                {detailsOpen && detailFields}
              </>
            ) : compactHoof ? hoofFields : detailFields}

            {mode === 'edit' && legacyLinkRecord?.recordType === '投薬' &&
              !legacyLinkRecord.targetCalfId && !legacyLinkRecord.targetCalfNumber &&
              !legacyLinkRecord.cloudSyncPending &&
              /^仮-\d{4}$/.test(legacyLinkRecord.targetNumber) && (
              <Stack spacing={1.25} sx={{ mt: 1.5, p: 2, border: '1px solid', borderColor: 'divider', borderRadius: 2 }}>
                <Typography fontWeight={800}>過去の投薬記録を子牛台帳に紐付ける</Typography>
                <Alert severity="info">
                  元の記録「{legacyLinkRecord.targetNumber} {legacyLinkRecord.targetName || '名号未登録'}」を残したまま、
                  対象の子牛を台帳から選んでください。選択しただけでは保存されません。
                </Alert>
                <CalfPicker label="紐付け先の子牛を選択" onSelect={calf => {
                  setLegacyLinkCalf({ id: String(calf.id), number: calf.calfNumber,
                    name: calf.name || '', birthday: calf.birthday || '' });
                  setLegacyLinkNotice('');
                }} />
                {legacyLinkCalf && <Typography variant="body2">
                  選択：{formatTemporaryCalfNumber(legacyLinkCalf.number, legacyLinkCalf.birthday)} /
                  {legacyLinkCalf.name || '名号未登録'} （生年月日：{legacyLinkCalf.birthday || '未登録'}）
                </Typography>}
                <Button variant="outlined" onClick={handleLegacyLink}
                  disabled={saving || legacyLinkBusy || !legacyLinkCalf ||
                    formatTemporaryCalfNumber(legacyLinkCalf.number, legacyLinkCalf.birthday) !== legacyLinkRecord.targetNumber}>
                  {legacyLinkBusy ? '照合中...' : '選択した子牛にこの記録を紐付ける'}
                </Button>
                {legacyLinkCalf && formatTemporaryCalfNumber(legacyLinkCalf.number, legacyLinkCalf.birthday) !== legacyLinkRecord.targetNumber &&
                  <Alert severity="warning">元の仮番号と選択した子牛が一致しません。他の子牛を選択してください。</Alert>}
              </Stack>
            )}
            {mode === 'edit' && legacyLinkRecord?.recordType === '投薬' && medicationIdentityCheck && (
              <Alert severity={medicationIdentityCheck.status === 'matched' ? 'success' : medicationIdentityCheck.status === 'loading' ? 'info' : 'warning'}>
                {medicationIdentityCheck.status === 'loading' ? '投薬記録と個体台帳の照合を確認中です。'
                  : medicationIdentityCheck.status === 'matched' ? `保存済みの投薬記録は${medicationIdentityCheck.detail}に一致しています。個体ストーリーに表示されない場合は画面を開き直してください。`
                  : medicationIdentityCheck.status === 'error' ? '個体照合を確認できませんでした。元の記録は変更していません。'
                  : `この投薬記録は個体台帳と一意に照合できません。記録上の耳標番号：${legacyLinkRecord.targetNumber || '未登録'}、名号：${legacyLinkRecord.targetName || '未登録'}。元の記録は保持されています。番号だけで個体へ自動紐付けしません。理由：${medicationIdentityCheck.reason || '識別情報を確認してください。'}`}
              </Alert>
            )}
            {legacyLinkNotice && <Alert severity="success">{legacyLinkNotice}</Alert>}

            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} justifyContent={isMedication ? 'flex-end' : undefined}>
              <Button variant="contained" size="large" onClick={handleSubmit} disabled={saving || Boolean((linkedCalfId || initialTargetNumber.startsWith('TEMP-')) &&
                (linkedCalfLoading || linkedCalfError || !verifiedCalf))} fullWidth
                sx={isMedication ? { width: { xs: '100%', sm: 200 }, minHeight: 48 } : undefined}>
                {saving
                  ? '保存中...'
                  : isBreedingFinished
                    ? '保存して次へ'
                    : synchronizationCompact
                      ? '実施を保存'
                      : continueToSynchronization
                        ? '検診を保存して同期化へ'
                        : openedFromBreedingCheck
                          ? '検診を保存'
                          : '保存'}
              </Button>
              <Button component={RouterLink} to={returnTo || '/treatments'} variant="outlined" size="large" fullWidth
                sx={isMedication ? { width: { xs: '100%', sm: 140 }, minHeight: 48 } : undefined}>戻る</Button>
            </Stack>
          </Stack>
        </CardContent>
      </Card>
    </Stack>
  );
}
