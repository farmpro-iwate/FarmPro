import { canRegisterPregnancyRecheck, pregnancyHistory } from '../../../server/src/shared/pregnancyCheckHistory';
import { getSchedule } from './scheduleApi';
import { getCattleList } from './api';
import { getCalfList } from './calfApi';
import { completedScheduleIds, isPendingSchedule, resolveScheduleAnimal, scheduleAction, scheduleReference } from '../../../server/src/shared/scheduleCompletion';

export function plannedExecutionReturnTo(requested: string, fallback: string): string {
  return ['/', '/alerts', '/calendar', '/schedules','/breedings','/pregnancy-checks'].includes(requested) || /^\/(?:cattle|calves)\/[^/]+$/.test(requested)
    ? requested : fallback;
}

type Row = Readonly<Record<string, any>>;
export type PlannedAction = 'heat' | 'calving' | 'ai' | 'et' | 'pregnancy' | 'shipping';
export type BreedingAction = 'ai' | 'et' | 'pregnancy';

export async function loadPlannedExecution(id: string, action?: PlannedAction) {
  const [schedule, cattle, calves] = await Promise.all([getSchedule(id), getCattleList(), getCalfList()]);
  const target = resolveScheduleAnimal(schedule, { cattle, calves });
  if (!isPendingSchedule(schedule) || schedule.synchronizationProgramId || !target ||
      (action && scheduleAction(schedule) !== action)) {
    throw new Error('予定と実施対象が一致しません。予定を開き直してください。');
  }
  return { schedule, target, ledger: { cattle, calves }, reference: scheduleReference(schedule) };
}

export async function verifyPlannedCattleExecution(id: string, action: Exclude<PlannedAction, 'shipping'>, cattleId: string, number: string, name: string) {
  const { target, reference } = await loadPlannedExecution(id, action);
  if (target.kind !== 'cattle' || String(target.animal.id) !== cattleId ||
      target.animal.earTag !== number || target.animal.name !== name) {
    throw new Error('予定と実施対象が一致しません。予定を開き直してください。');
  }
  return reference;
}

export type PlannedContext = Awaited<ReturnType<typeof loadPlannedExecution>>;

export function matchesPlannedRecord(context: PlannedContext, row: Row): boolean {
  const found = resolveScheduleAnimal(row, context.ledger);
  return found?.kind === context.target.kind && found.animal === context.target.animal;
}

/** Never replace an unrelated operation or a previously linked plan. */
export function breedingExecutionCandidate(context: PlannedContext, action: BreedingAction, row: Row): boolean {
  if (context.target.kind !== 'cattle' || !matchesPlannedRecord(context,row) || row.deletedAt ||
      ['中止','分娩済み'].includes(row.breedingStatus) || row.synchronizationProgramId) return false;
  if(action==='pregnancy' && canRegisterPregnancyRecheck(row)) {
    // A recheck is a new examination, not an edit of the previous result.
    return context.schedule.dueDate>row.pregnancyCheckDate &&
      (!row.pregnancyScheduleId || scheduleReference({id:row.pregnancyScheduleId})!==context.reference) &&
      !pregnancyHistory(row).some(e=>e.scheduleId && scheduleReference({id:e.scheduleId})===context.reference);
  }
  const ref = action === 'ai' ? row.inseminationScheduleId : action === 'et' ? row.transferScheduleId : row.pregnancyScheduleId;
  if (ref && scheduleReference({id:ref}) !== context.reference) return false;
  if (action === 'ai') return Boolean(row.heatDate && !row.inseminationDate && !row.transferDate &&
      !row.transferPlannedDate && row.breedingMethod !== '受精卵移植' && !row.pregnancyCheckDate);
  if (action === 'et') return Boolean(row.heatDate && !row.inseminationDate && !row.transferDate && !row.pregnancyCheckDate &&
      !row.transferCancelReason && (row.breedingMethod !== '種付') &&
      (row.breedingMethod === '受精卵移植' || !row.transferPlannedDate));
  return Boolean((row.inseminationDate || row.transferDate) &&
    (!row.pregnancyResult || row.pregnancyResult==='未鑑定') && !row.pregnancyCheckDate);
}

export async function verifyPlannedBreedingRecord(id: string, action: BreedingAction, row: Row, originalUpdatedAt?: string) {
  const context = await loadPlannedExecution(id,action);
  if (!breedingExecutionCandidate(context,action,row) || (originalUpdatedAt && row.updatedAt !== originalUpdatedAt)) {
    throw new Error('対象の繁殖記録が変更されたか、別の予定に連携されています。予定から開き直してください。');
  }
  return context.reference;
}

export function saleExecutionCandidate(context: PlannedContext, row: Row): boolean {
  return matchesPlannedRecord(context,row) && row.status === '出荷予定' && !row.deletedAt &&
    (!row.sourceScheduleId || scheduleReference({id:row.sourceScheduleId}) === context.reference);
}

// Even an uncertain number/UID collision blocks a new sale. Do not guess
// whether it is a duplicate or another animal; let the user inspect history.
export function possibleSaleConflict(context: PlannedContext, row: Row): boolean {
  if (row.deletedAt || row.status === '取消') return false;
  const animal = context.target.animal;
  const kind = context.target.kind === 'calf' ? '子牛' : '成牛';
  if (row.targetType && row.targetType !== kind) return false;
  return matchesPlannedRecord(context,row) ||
    Boolean(animal.animalUid && row.targetAnimalUid === animal.animalUid) ||
    Boolean(row.targetNumber && [animal.earTag,animal.calfNumber,animal.temporaryCalfNumber,animal.identificationNumber].includes(row.targetNumber));
}


export function plannedBreedingAlreadyExecuted(context: PlannedContext, rows: readonly Row[], now=new Date()): boolean {
  const today = [now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');
  return completedScheduleIds([context.schedule],context.ledger,{breedings:rows},today).has(String(context.schedule.id));
}
