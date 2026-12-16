import { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Box, Button, Chip, Stack, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';
import { findLifecycleAlertAnimal, type LifecycleAnimalLedger } from '../utils/animalLifecycleAlerts';
import { formatTemporaryCalfNumber } from '../utils/temporaryCalfNumber';
import { treatmentCourseKey } from '../utils/treatmentRecovery';

type Row = Readonly<Record<string, any>>;
const text = (value: unknown) => String(value ?? '').trim();

/** A treatment target is an ear/temporary/public number, not a device-local ID. */
export function resolveTreatmentAnimal(row: Row, ledger: LifecycleAnimalLedger): { kind: 'cattle' | 'calf'; animal: Row } | null {
  if (row.deletedAt || row.treatmentSyncDeletePending) return null;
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
  if (!animal) return null;
  return { kind: ledger.calves.includes(animal) ? 'calf' : 'cattle', animal };
}

/**
 * Read-only hint for an unmatched saved medication. The current ledger is the
 * source of truth; never auto-select or rewrite a record from this hint.
 */
export function explainUnmatchedMedication(row: Row, ledger: LifecycleAnimalLedger): string {
  const tag = text(row.targetNumber || row.cowEarTag);
  if (!tag) return '保存済みの対象番号がありません。元記録の対象欄を確認してください。';
  if (/^仮-\d{4}$/.test(tag)) return '表示用の仮番号だけでは個体を確定できません。子牛台帳の元番号と名号を確認してください。';
  const matches = [
    ...ledger.cattle.map(animal => ({ kind: 'cattle', animal })),
    ...ledger.calves.map(animal => ({ kind: 'calf', animal })),
  ].filter(({ animal }) => !animal.deletedAt &&
    [animal.earTag, animal.calfNumber, animal.temporaryCalfNumber, animal.identificationNumber]
      .some(value => text(value) === tag));
  if (!matches.length) return 'この番号と一致する牛・子牛が台帳に見つかりません。耳標番号・公的識別番号を確認してください。';
  if (matches.length > 1) return '同じ番号に該当する個体が複数あります。牛・子牛台帳の番号を確認してください。';
  const { kind, animal } = matches[0];
  const targetType = text(row.targetType || row.animalKind);
  if ((['成牛', '繁殖牛', '育成牛', 'cattle'].includes(targetType) && kind !== 'cattle') ||
      (['子牛', 'calf'].includes(targetType) && kind !== 'calf')) {
    return '元記録の対象区分（牛・子牛）が台帳と一致しません。';
  }
  const birthday = text(row.targetBirthday || row.animalBirthday || row.birthday).slice(0, 10);
  if (birthday && birthday !== text(animal.birthday).slice(0, 10)) {
    return '元記録の生年月日が台帳と一致しません。';
  }
  const publicId = text(row.targetIdentificationNumber || row.identificationNumber || row.animalIdentificationNumber);
  if (publicId && publicId !== text(animal.identificationNumber)) {
    return '元記録の公的個体識別番号が台帳と一致しません。';
  }
  const recordedName = text(row.targetName || row.cowName);
  const ledgerName = text(animal.name);
  if (recordedName && ledgerName && recordedName !== ledgerName) {
    return '元記録の名号と台帳の名号が異なります。耳標番号と名号を両方確認してください。';
  }
  const animalId = text(row.targetCattleId || row.cattleId || row.targetCalfId || row.calfId);
  if (animalId && animalId !== text(animal.id)) {
    return '元記録に保存された個体参照と台帳の個体が一致しません。元の記録を確認してください。';
  }
  return '番号以外の保存済み識別情報が一致していない可能性があります。元記録の対象情報を確認してください。';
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
  return source ? '同じ治療の継続記録' : '元の治療記録は未確認';
}

/** Display only: saving and inventory changes remain in the existing treatment form. */
export function TreatmentHistory({ rows, returnTo, initialLimit, canEdit = true }: {
  rows: readonly Row[]; returnTo: string; initialLimit?: number; canEdit?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const records = rows.filter(row => !row.deletedAt && !row.treatmentSyncDeletePending)
    .sort((a, b) => text(b.treatmentDate).localeCompare(text(a.treatmentDate)));
  const visible = !expanded && initialLimit ? records.slice(0, initialLimit) : records;
  if (!records.length) return <Typography color="text.secondary">この個体の治療・投薬記録はまだありません。</Typography>;
  return <Stack spacing={1}>
    <Box sx={{ overflowX: 'auto' }}>
      <Table size="small" aria-label="治療・投薬の履歴">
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
              {!medication && text(row.progress) && <Typography variant="body2" color="text.secondary">{text(row.progress)}</Typography>}
              {treatmentCourseDisplay(row, records) && <Typography variant="caption" color="text.secondary">{treatmentCourseDisplay(row, records)}</Typography>}
            </TableCell>
            <TableCell sx={{ whiteSpace: 'nowrap' }}>{text(row.withdrawalEndDate).slice(0, 10) || '未設定'}</TableCell>
            {canEdit && <TableCell className="no-print"><Button component={RouterLink} to={treatmentHistoryEditPath(row, returnTo)}
              variant="outlined" size="small" sx={{ whiteSpace: 'nowrap', minHeight: 44 }}>確認・編集</Button></TableCell>}
          </TableRow>;
        })}</TableBody>
      </Table>
    </Box>
    {initialLimit && records.length > initialLimit && <Button onClick={() => setExpanded(value => !value)} size="small" sx={{ alignSelf: 'flex-start', minHeight: 44 }}>
      {expanded ? '最近の記録だけ表示' : `すべて表示（${records.length}件）`}
    </Button>}
  </Stack>;
}
