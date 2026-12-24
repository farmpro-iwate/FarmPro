import { resolveScheduleAnimal, scheduleAction, type ScheduleLedger } from '../../../server/src/shared/scheduleCompletion';

type Row = Record<string, any>;
/** Never send an ambiguous target to a guessed animal. Open the exact saved
 * schedule instead; the user can inspect/correct its target. */
export function scheduleDestination(row: Row, ledger: ScheduleLedger, returnTo: string): string {
  const fallback = `/schedules/${encodeURIComponent(String(row.id))}/edit?returnTo=${encodeURIComponent(returnTo)}`;
  if (row.synchronizationProgramId || !scheduleAction(row)) return fallback;
  const target = resolveScheduleAnimal(row, ledger);
  if (!target || target.animal.id == null) return fallback;
  const id = encodeURIComponent(String(target.animal.id));
  const card = target.kind === 'calf' ? `/calves/${id}` : `/cattle/${id}`;
  const action = scheduleAction(row);
  if (action && ['castration', 'hoof', 'dehorn', 'treatment', 'medication'].includes(action)) {
    const recordType = { castration: '去勢', hoof: '削蹄', dehorn: '除角', treatment: '治療', medication: '投薬' }[action as 'castration' | 'hoof' | 'dehorn' | 'treatment' | 'medication'];
    const number = String(target.kind === 'calf' ? target.animal.calfNumber || '' : target.animal.earTag || '');
    if (number) return `${action === 'hoof' ? '/hoof-care' : '/treatments'}/new?${new URLSearchParams({
      [target.kind === 'calf' ? 'calfId' : 'cattleId']: String(target.animal.id),
      plannedScheduleId: String(row.id), targetNumber: number, targetName: String(target.animal.name || ''), recordType, returnTo,
    })}`;
  }
  if (action === 'vaccine') {
    const number = String(target.kind === 'calf' ? target.animal.calfNumber || '' : target.animal.earTag || '');
    if (number) return `/vaccines/new?${new URLSearchParams({ targetType: target.kind === 'calf' ? '子牛' : '成牛',
      plannedScheduleId: String(row.id), targetNumber: number, targetName: String(target.animal.name || ''), returnTo })}`;
  }
  if (target.kind === 'cattle' && target.animal.earTag && target.animal.name && (action === 'heat' || action === 'calving')) {
    const path = action === 'heat' ? '/breedings/new' : '/calvings/new';
    return path + '?' + new URLSearchParams({ cattleId: String(target.animal.id), plannedScheduleId: String(row.id),
      targetNumber: String(target.animal.earTag), targetName: String(target.animal.name), returnTo });
  }
  if (action === 'shipping' || (target.kind === 'cattle' && ['ai','et','pregnancy'].includes(action || ''))) {
    return `/schedules/${encodeURIComponent(String(row.id))}/execute?returnTo=${encodeURIComponent(returnTo)}`;
  }
  if (action === 'weaning' && target.kind === 'calf') return `/calf-feeding-weaning/${id}/edit`;
  // Use the normal verified individual-card workflow, not a guessed
  // treatment form with a pre-filled stale number or completion flag.
  return card;
}
