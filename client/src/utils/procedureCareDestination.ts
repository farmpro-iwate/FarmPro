import { resolveScheduleAnimal, type ScheduleLedger } from '../../../server/src/shared/scheduleCompletion';
export function procedureCareDestination(row: Record<string, any>, ledger: ScheduleLedger, kind: 'health' | 'next', vaccine: boolean, returnTo: string) {
  const base = vaccine ? '/vaccines' : '/treatments';
  if (kind === 'health') return base + '/' + encodeURIComponent(row.id) + '/edit?returnTo=' + encodeURIComponent(returnTo);
  const target = resolveScheduleAnimal(row, ledger);
  if (!target) return base + '/' + encodeURIComponent(row.id) + '/edit?returnTo=' + encodeURIComponent(returnTo);
  const number = String(target.kind === 'calf' ? target.animal.calfNumber || '' : target.animal.earTag || '');
  const query = new URLSearchParams({targetNumber:number, targetName:String(target.animal.name || ''),returnTo, priorProcedureId:String(row.id),
    ...(vaccine ? {targetType: target.kind === 'calf' ? '子牛' : '成牛', vaccineName: String(row.vaccineName || '')} : {recordType:'削蹄', [target.kind === 'calf' ? 'calfId' : 'cattleId']:String(target.animal.id)})});
  return (vaccine ? base : '/hoof-care') + '/new?' + query;
}
