import { getSchedule } from './scheduleApi';
import { getCattleList } from './api';
import { getCalfList } from './calfApi';
import { isPendingSchedule, resolveScheduleAnimal, scheduleAction, scheduleReference } from '../../../server/src/shared/scheduleCompletion';

export function plannedExecutionReturnTo(requested: string, fallback: string): string {
  return ['/', '/alerts', '/calendar', '/schedules'].includes(requested) || /^\/cattle\/[^/]+$/.test(requested)
    ? requested : fallback;
}

export async function verifyPlannedCattleExecution(id: string, action: 'heat' | 'calving', cattleId: string, number: string, name: string) {
  const [schedule, cattle, calves] = await Promise.all([getSchedule(id), getCattleList(), getCalfList()]);
  const target = resolveScheduleAnimal(schedule, { cattle, calves });
  if (!isPendingSchedule(schedule) || schedule.synchronizationProgramId || scheduleAction(schedule) !== action ||
      target?.kind !== 'cattle' || String(target.animal.id) !== cattleId ||
      target.animal.earTag !== number || target.animal.name !== name) {
    throw new Error('予定と実施対象が一致しません。予定を開き直してください。');
  }
  return scheduleReference(schedule);
}
