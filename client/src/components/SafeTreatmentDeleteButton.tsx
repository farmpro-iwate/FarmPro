import { useRef, useState } from 'react';
import { Alert, Button, Stack, Typography } from '@mui/material';
import { assertTreatmentSyncContext, getTreatment, getTreatmentSyncContext } from '../services/treatmentApi';
import { checkRelatedExpenseDeletion, deleteRelatedExpenses, deleteTreatmentSafely, EXPENSE_CLEANUP_ERROR,
  type DeletionContext } from '../utils/safeTreatmentDeletion';

type TreatmentIdentity = {
  id?: string | number;
  syncRecordId?: string;
  targetNumber?: string;
  targetName?: string;
  treatmentDate?: string;
};
const str = (value: unknown): string => String(value ?? '').trim();

export function SafeTreatmentDeleteButton({ row, onDeleted }: {
  row: TreatmentIdentity; onDeleted: (id: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<{ sourceId: string; context: DeletionContext } | null>(null);
  const locked = useRef(false);
  const id = Number(row.id);

  const handleDelete = async () => {
    if (locked.current || !Number.isSafeInteger(id) || id <= 0) return;
    const context = getTreatmentSyncContext();
    if (!window.confirm(`${str(row.targetName)}（${str(row.targetNumber)}）の${str(row.treatmentDate)}の治療・投薬記録を削除しますか？`)) return;
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      // Re-read the exact record before deleting. The displayed animal and
      // saved target must still agree; never delete on a stale card reference.
      const stored = await getTreatment(id);
      assertTreatmentSyncContext(context);
      if (str(stored.targetNumber) !== str(row.targetNumber) ||
          str(stored.targetName) !== str(row.targetName) ||
          str(stored.treatmentDate) !== str(row.treatmentDate) ||
          (row.syncRecordId && str(stored.syncRecordId) !== str(row.syncRecordId))) {
        throw new Error('個体または治療記録の内容が変わりました。削除せず、カルテを開き直してください。');
      }
      const result = await deleteTreatmentSafely(id, context);
      if (result.deleted) {
        if (result.cleanupPending) {
          // Keep this card entry mounted so the operator can retry expense
          // cleanup without repeating the treatment delete.
          setPending({ sourceId: String(id), context });
          setError(EXPENSE_CLEANUP_ERROR);
        } else {
          onDeleted(String(id));
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '削除できませんでした。記録を確認してください。');
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };

  const retryCleanup = async () => {
    if (!pending || locked.current) return;
    locked.current = true;
    setBusy(true);
    const current = getTreatmentSyncContext();
    try {
      assertTreatmentSyncContext(pending.context);
      // Never delete the treatment a second time. Cleanup only.
      await checkRelatedExpenseDeletion(pending.sourceId, current);
      await deleteRelatedExpenses(pending.sourceId, current);
      setPending(null);
      setError('');
      onDeleted(pending.sourceId);
    } catch {
      setError(EXPENSE_CLEANUP_ERROR + ' 削除を開始した農場・利用者と関連経費を確認してください。');
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };

  return <Stack spacing={0.5} alignItems="flex-start">
    <Button variant="outlined" size="small" color="error" sx={{ whiteSpace: 'nowrap', minHeight: 44 }}
      disabled={busy || !!pending || !Number.isSafeInteger(id) || id <= 0}
      onClick={() => void handleDelete()}>{busy ? '処理中…' : '削除の確認'}</Button>
    {error && <Alert severity="error" sx={{ maxWidth: 420 }}>
      <Typography variant="body2">{error}</Typography>
      {pending && <Button size="small" onClick={() => void retryCleanup()} disabled={busy}>関連経費の削除を再確認</Button>}
    </Alert>}
  </Stack>;
}
