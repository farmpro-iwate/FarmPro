import { hasTreatmentAnimalLink, resolveTreatmentAnimalLink } from '../services/treatmentAnimalLink';
import { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Alert, Box, Button, Chip, Stack, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';
import { findLifecycleAlertAnimal, type LifecycleAnimalLedger } from '../utils/animalLifecycleAlerts';
import { formatTemporaryCalfNumber } from '../utils/temporaryCalfNumber';
import { treatmentCourseKey } from '../utils/treatmentRecovery';
import { SafeTreatmentDeleteButton } from './SafeTreatmentDeleteButton';

type Row = Readonly<Record<string, any>>;
const text = (value: unknown) => String(value ?? '').trim();

/**
 * Historical read-only bridge: when a calf was promoted to an existing cattle
 * card, their separate ledger rows may share the same number. Only the
 * explicit sourceCalfId (or the same unique official identification number) plus matching name, birth date and ear tag allow
 * that known pair to represent one physical animal for medication display.
 * Never rewrite the saved medication's identity or infer linkage by name alone.
 */
function linkedPromotedCattle(row: Row, ledger: LifecycleAnimalLedger): Row | null {
  if (ledger.unavailable?.length) return null;
  // Records with saved identity bindings must be checked against those exact
  // bindings, never overridden by the number-only historical bridge.
  const fixedIdentity = [
    'cattleId', 'targetCattleId', 'calfId', 'targetCalfId', 'animalId',
    'animalSyncId', 'targetSyncId', 'targetSyncRecordId',
    'targetIdentificationNumber', 'animalIdentificationNumber', 'identificationNumber',
    'targetBirthday', 'animalBirthday', 'birthday',
  ];
  if (fixedIdentity.some(key => text(row[key]))) return null;
  const targetType = text(row.targetType || row.animalKind);
  if (targetType && !['成牛', '繁殖牛', '育成牛', 'cattle'].includes(targetType)) return null;
  const number = text(row.targetNumber || row.cowEarTag);
  const name = text(row.targetName || row.cowName);
  if (!number || !name || /^TEMP-|^仮-/.test(number)) return null;
  if ([row.targetNumber, row.cowEarTag, row.earTag, row.animalEarTag]
    .some(value => text(value) && text(value) !== number)) return null;
  const cattleCandidates = ledger.cattle.filter(c => !c.deletedAt && text(c.earTag) === number);
  const calfCandidates = ledger.calves.filter(c => !c.deletedAt &&
    [c.calfNumber, c.earTag].some(value => text(value) === number));
  // This bridge is only for one existing cow linked to exactly one
  // retained calf record. Other matches are genuinely ambiguous.
  if (cattleCandidates.length !== 1 || calfCandidates.length !== 1) return null;
  const cow = cattleCandidates[0];
  const calf = calfCandidates[0];
  if (text(cow.name) !== name || text(calf.name) !== name) return null;
  if (!text(cow.birthday) || !text(calf.birthday) ||
      text(cow.birthday).slice(0, 10) !== text(calf.birthday).slice(0, 10)) return null;
  const cowNationalId = text(cow.identificationNumber);
  const calfNationalId = text(calf.identificationNumber);
  if (cowNationalId && calfNationalId && cowNationalId !== calfNationalId) return null;
  if (text(cow.sourceCalfId)) {
    // A recorded local parent-child link is authoritative. Never bypass a
    // contradictory link with an otherwise matching public identification.
    if (text(cow.sourceCalfId) !== text(calf.id)) return null;
  } else {
    // Historical records could have been independently entered in both ledgers.
    // Their same national cattle ID is a stronger cross-device identity than a
    // local numeric calf ID, but all immutable facts must agree. Read-only only.
    if (!/^\d{10}$/.test(cowNationalId) || cowNationalId !== calfNationalId ||
        cow.acquisitionMethod !== 'retained') return null;
    if (ledger.cattle.some(other => other !== cow && !other.deletedAt &&
        text(other.identificationNumber) === cowNationalId)) return null;
    if (ledger.calves.some(other => other !== calf && !other.deletedAt &&
        text(other.identificationNumber) === cowNationalId)) return null;
  }
  return cow;
}

/** A treatment target is an ear/temporary/public number, not a device-local ID. */
export function resolveTreatmentAnimal(row: Row, ledger: LifecycleAnimalLedger): { kind: 'cattle' | 'calf'; animal: Row } | null {
  if (row.deletedAt || row.treatmentSyncDeletePending) return null;
  if (hasTreatmentAnimalLink(row)) return resolveTreatmentAnimalLink(row,ledger);
  // Exact calf identity captured after verifying the calf card. Never infer
  // an unnamed temporary calf from a shared display number or birthday.
  if (text(row.targetCalfId) && text(row.targetCalfNumber)) {
    const matches = ledger.calves.filter(calf => !calf.deletedAt &&
      text(calf.id) === text(row.targetCalfId) &&
      [calf.calfNumber, calf.temporaryCalfNumber].some(number => text(number) === text(row.targetCalfNumber)) &&
      formatTemporaryCalfNumber(text(row.targetCalfNumber), text(calf.birthday)) === text(row.targetNumber));
    return matches.length === 1 ? { kind: 'calf', animal: matches[0] } : null;
  }
  let animal = findLifecycleAlertAnimal(row, ledger);
  // Older saves replaced TEMP-* with a display number. A shared birthday alone
  // cannot identify a calf; require its recorded name and a unique ledger match.
  if (!animal && /^仮-\d{4}$/.test(text(row.targetNumber)) && text(row.targetName)) {
    const matches = ledger.calves.filter(calf => !calf.deletedAt && text(calf.name) === text(row.targetName) &&
      [calf.calfNumber, calf.temporaryCalfNumber].some(number => text(number).startsWith('TEMP-') &&
        formatTemporaryCalfNumber(text(number), text(calf.birthday)) === text(row.targetNumber)));
    if (matches.length === 1) {
      const calf = matches[0];
      const originalNumber = [calf.calfNumber, calf.temporaryCalfNumber].find(number => text(number).startsWith('TEMP-'));
      const resolved = findLifecycleAlertAnimal({ ...row, targetNumber: text(originalNumber) }, ledger);
      if (resolved === calf) animal = resolved;
    }
  }
  if (!animal) {
    const promoted = linkedPromotedCattle(row, ledger);
    return promoted ? { kind: 'cattle', animal: promoted } : null;
  }
  return { kind: ledger.calves.includes(animal) ? 'calf' : 'cattle', animal };
}

export function medicationHistoryDetail(row: Row): string {
  return [
    `薬品：${text(row.medicine) || '未登録'}`,
    `投薬量：${text(row.dosage) || '未登録'}`,
    `休薬終了日：${text(row.withdrawalEndDate).slice(0, 10) || '未設定'}`,
  ].join('　');
}

/** The farm feed must not imply an unmatched medication is linked to a cattle card. */
export function medicationFarmStoryDetail(row: Row, animalMatched: boolean): string {
  const summary = medicationHistoryDetail(row);
  return animalMatched ? summary : summary + '　※個体台帳と照合できません。元の投薬記録を確認してください。';
}

export function treatmentHistoryEditPath(row: Row, returnTo: string): string {
  return `/treatments/${encodeURIComponent(text(row.id))}/edit?${new URLSearchParams({ returnTo })}`;
}

/** Existing deletion preflight protects settled expenses and farm ownership.
 * Until it is safely moved into the animal card, focus that protected flow
 * on the exact record rather than deleting from a read-only history table.
 */
export function treatmentHistoryDeleteReviewPath(row: Row): string {
  return `/treatments?${new URLSearchParams({ recordId: text(row.id) })}`;
}

/** Only explicitly recorded course IDs are connected. Names/dates never imply a link. */
export function treatmentCourseDisplay(row: Row, rows: readonly Row[]): string {
  const courseId = text(row.treatmentCourseId);
  if (!courseId) {
    const hasChildren = rows.some(item => item !== row && text(item.treatmentCourseId) === treatmentCourseKey(row));
    return hasChildren ? 'この治療の開始記録' : '';
  }
  const source = rows.find(item => item !== row &&
    (text(item.syncRecordId) === courseId || `treatment:${text(item.id)}` === courseId) &&
    !item.deletedAt && !item.treatmentSyncDeletePending);
  if (!source) return '元の治療記録は未確認';
  if (row.recordType === '投薬') return '同じ治療への追加投薬';
  if (row.recordType === '経過観察') return '同じ治療の経過確認';
  if (row.progress === '回復') return '同じ治療の回復記録';
  return '同じ治療の継続記録';
}

/** Display only: saving and inventory changes remain in the existing treatment form. */
export function TreatmentHistory({ rows, returnTo, initialLimit, canEdit = true, canDeleteRecord, onRecordDeleted, historyKind = 'treatment', courseRows = rows }: {
  rows: readonly Row[]; returnTo: string; initialLimit?: number; canEdit?: boolean;
  canDeleteRecord?: (row: Row) => boolean;
  historyKind?: 'treatment' | 'hoof'; courseRows?: readonly Row[];
  onRecordDeleted?: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [deletedIds, setDeletedIds] = useState<string[]>([]);
  const records = rows.filter(row => !row.deletedAt && !row.treatmentSyncDeletePending && !deletedIds.includes(text(row.id)))
    .sort((a, b) => text(b.treatmentDate).localeCompare(text(a.treatmentDate)));
  const activeCourseRows = courseRows.filter(row => !row.deletedAt && !row.treatmentSyncDeletePending && !deletedIds.includes(text(row.id)));
  const visible = !expanded && initialLimit ? records.slice(0, initialLimit) : records;
  if (!records.length) return <Typography color="text.secondary">この個体の{historyKind === 'hoof' ? '削蹄' : '治療・投薬'}記録はまだありません。</Typography>;
  return <Stack spacing={1}>
    <Box sx={{ overflowX: 'auto' }}>
      <Table size="small" aria-label={historyKind === 'hoof' ? '削蹄の履歴' : '治療・投薬の履歴'}>
        <TableHead><TableRow>
          <TableCell>実施日</TableCell><TableCell>区分</TableCell><TableCell>内容</TableCell>
          <TableCell>休薬終了日</TableCell>{canEdit && <TableCell className="no-print">操作</TableCell>}
        </TableRow></TableHead>
        <TableBody>{visible.map(row => {
          const medication = row.recordType === '投薬';
          return <TableRow key={text(row.id)}>
            <TableCell sx={{ whiteSpace: 'nowrap' }}>{text(row.treatmentDate).slice(0, 10) || '-'}</TableCell>
            <TableCell><Chip size="small" label={text(row.recordType) || '治療'} /></TableCell>
            <TableCell sx={{ minWidth: 180 }}>
              {!medication && text(row.symptom || row.diagnosis) && <Typography variant="body2">{text(row.symptom || row.diagnosis)}</Typography>}
              {text(row.medicine) && <Typography variant="body2">薬品：{text(row.medicine)}</Typography>}
              {text(row.dosage) && <Typography variant="body2">投薬量：{text(row.dosage)}</Typography>}
              {historyKind === 'hoof' && text(row.treatmentProcedure) && <Typography variant="body2">{text(row.treatmentProcedure)}</Typography>}
              {historyKind === 'hoof' && text(row.procedurePerformer || row.veterinarian) && <Typography variant="body2">実施者：{text(row.procedurePerformer || row.veterinarian)}</Typography>}
              {historyKind === 'hoof' && text(row.nextProcedureDate) && <Typography variant="body2">次回削蹄日：{text(row.nextProcedureDate).slice(0,10)}</Typography>}
              {text(row.procedurePurpose) && <Typography variant="body2">{text(row.procedurePurpose)}</Typography>}
              {historyKind === 'hoof' && !text(row.procedureOutcome) && text(row.hoofAbnormality) && <Typography variant="body2">異常の有無：{text(row.hoofAbnormality)}</Typography>}
              {text(row.procedureOutcome) && <Typography variant="body2">実施後：{text(row.procedureOutcome)}</Typography>}
              {!medication && text(row.progress) && <Typography variant="body2" color="text.secondary">{text(row.progress)}</Typography>}
              {treatmentCourseDisplay(row, activeCourseRows) && <Typography variant="caption" color="text.secondary">{treatmentCourseDisplay(row, activeCourseRows)}</Typography>}
            </TableCell>
            <TableCell sx={{ whiteSpace: 'nowrap' }}>{text(row.withdrawalEndDate).slice(0, 10) || '未設定'}</TableCell>
            {canEdit && <TableCell className="no-print"><Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
              <Button component={RouterLink} to={treatmentHistoryEditPath(row, returnTo)}
                variant="outlined" size="small" sx={{ whiteSpace: 'nowrap', minHeight: 44 }}>確認・編集</Button>
              {(!canDeleteRecord || canDeleteRecord(row)) ? <SafeTreatmentDeleteButton row={row} onDeleted={id => {
                setDeletedIds(current => [...current, id]);
                onRecordDeleted?.(id);
              }} /> : <Typography variant="caption" color="text.secondary">個体未照合のため削除不可</Typography>}
            </Stack></TableCell>}
          </TableRow>;
        })}</TableBody>
      </Table>
    </Box>
    {initialLimit && records.length > initialLimit && <Button onClick={() => setExpanded(value => !value)} size="small" sx={{ alignSelf: 'flex-start', minHeight: 44 }}>
      {expanded ? '最近の記録だけ表示' : `すべて表示（${records.length}件）`}
    </Button>}
  </Stack>;
}

/** Same entry and history presentation for cattle and calf charts. */
export function TreatmentHistoryPanel({ rows, returnTo, createPath, hoofCreatePath, loadError, canEdit = true, canDeleteRecord, onRecordDeleted }: {
  rows: readonly Row[]; returnTo: string; createPath?: string; hoofCreatePath?: string; loadError?: string;
  canEdit?: boolean; canDeleteRecord?: (row: Row) => boolean; onRecordDeleted?: (id: string) => void;
}) {
  return <Stack spacing={2}>
  <Stack spacing={1} component="section" aria-label="治療・投薬">
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={0.75} alignItems={{ sm: 'center' }}>
      <Typography variant="h6" fontWeight={800} sx={{ flexGrow: 1 }}>治療・投薬の履歴</Typography>
      {createPath && <Button component={RouterLink} to={createPath} variant="contained"
        className="no-print" sx={{ minHeight: 44 }}>治療・投薬を記録</Button>}
    </Stack>
    {loadError ? <Alert severity="warning">{loadError}</Alert>
      : <TreatmentHistory rows={rows.filter(row => row.recordType !== '削蹄')} courseRows={rows} returnTo={returnTo} initialLimit={5} canEdit={canEdit} canDeleteRecord={canDeleteRecord} onRecordDeleted={onRecordDeleted} />}
  </Stack>
  {(hoofCreatePath || rows.some(row => row.recordType === '削蹄')) && <Stack spacing={1} component="section" aria-label="削蹄">
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={0.75} alignItems={{ sm: 'center' }}>
      <Typography variant="h6" fontWeight={800} sx={{flexGrow:1}}>削蹄の履歴</Typography>
      {hoofCreatePath && <Button component={RouterLink} to={hoofCreatePath} variant="outlined" className="no-print" sx={{minHeight:44}}>削蹄を記録</Button>}
    </Stack>
    {loadError ? <Alert severity="warning">削蹄記録も読み込めませんでした。画面を開き直してください。</Alert>
      : <TreatmentHistory rows={rows.filter(row => row.recordType === '削蹄')} courseRows={rows} historyKind="hoof" returnTo={returnTo} initialLimit={5} canEdit={canEdit} canDeleteRecord={canDeleteRecord} onRecordDeleted={onRecordDeleted} />}
  </Stack>}
  </Stack>;
}
