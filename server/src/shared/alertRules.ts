import { hasProcedureOutcome, procedureHealthTitle, isProcedureType, procedureReference } from './procedureCare';
import { animalExecutionEvidence, resolveScheduleAnimal, treatmentScheduleAction, type ScheduleLedger, type ScheduleEvidence } from './scheduleCompletion';
import { breedingPlanDate, breedingPlanDaysUntil, projectBreedingPlans, type BreedingPlanRecord, type BreedingPlanKind } from './breedingPlans';

export type DatedAlertSettings = {
  scheduleDays: number; pregnancyCheckDays: number; nextHeatDays: number;
  recheckDays: number; calvingDays: number; vaccineDays: number;
};
export type DatedBreedingAlert = {
  id: string; kind: BreedingPlanKind; title: string; date: string;
  days: number; level: 'danger' | 'warning' | 'info'; relatedDate?: string;
};
export function datedAlertDays(value: unknown, today: string): number | null {
  const date = breedingPlanDate(value);
  return date ? breedingPlanDaysUntil(date, today) : null;
}
/** Ordinary scheduled notices expire after 7 overdue calendar days; records are never deleted. */
export function isDatedAlertVisible(days: number | null, leadDays: number): boolean {
  return days !== null && days >= -7 && days <= leadDays;
}

function marketPreparation(days: number) {
  if (!isDatedAlertVisible(days, 30)) return null;
  if (days >= 29) return { title: '出荷候補確認', level: 'info' as const };
  if (days >= 22) return { title: '削蹄確認', level: 'info' as const };
  if (days >= 15) return { title: 'ワクチン・治療歴確認', level: 'info' as const };
  if (days >= 8) return { title: '体重確認', level: 'info' as const };
  if (days >= 4) return { title: '耳標・個体識別番号確認', level: 'info' as const };
  if (days >= 1) return { title: '搬出準備', level: 'warning' as const };
  if (days === 0) return { title: '市場出荷', level: 'warning' as const };
  return { title: '市場出荷状況を確認', level: 'danger' as const };
}


/** Market checkpoints share one projection across home, alerts and push.
 * A completed operation can satisfy its checkpoint only in this market's
 * existing 30-day preparation window. No stored plan/record is changed.
 * Other review checkpoints need their own explicit confirmation evidence. */
export function projectMarketPreparation(row: Readonly<Record<string, any>>, ledger: ScheduleLedger, evidence: ScheduleEvidence, today: string) {
  if (row.deletedAt || row.status !== '出荷予定') return null;
  const marketDate = breedingPlanDate(row.shippingPlanDate);
  const days = datedAlertDays(marketDate, today);
  if (!marketDate || days === null) return null;
  const stage = marketPreparation(days);
  if (!stage) return null;
  const target = resolveScheduleAnimal(row, ledger);
  if (stage.title === '削蹄確認' && target) {
    const valid = animalExecutionEvidence(row, 'hoof', ledger, evidence, today)
      .filter(entry => {
        const date = breedingPlanDate(entry.row.treatmentDate);
        const distance = date ? breedingPlanDaysUntil(marketDate, date) : null;
        return distance !== null && distance >= 0 && distance <= 30;
      });
    const latest = valid.reduce((date, entry) => entry.date > date ? entry.date : date, '');
    const last = valid.filter(entry => entry.date === latest);
    // Do not hide a checkpoint when evidence is incomplete or when the
    // latest hoof record contains an open issue (including same-day conflict).
    if (last.length && last.some(({row}) => hasProcedureOutcome(row))) {
      // New records prove execution even if post-procedure health is not yet confirmed.
      // The independent health alert remains visible; never imply shipping fitness.
      if (last.every(({row}) => hasProcedureOutcome(row))) {
        if (last.some(({row}) => procedureHealthTitle(row))) return { ...stage, title: '蹄の経過確認', days, target };
        if (last.some(({row}) => row.procedureOutcome === '未確認')) return { ...stage, title: '蹄の状態確認', days, target };
        return null;
      }
    }
    if (last.length && last.every(({ row: actual }) =>
      actual.hoofAbnormality !== '異常あり' &&
      (actual.progress === '回復' || (!actual.progress && actual.hoofAbnormality === '異常なし')) &&
      !actual.nextScheduledDate)) return null;
  }
  return { ...stage, days, target };
}

/** One identified cycle; no record writes, no inference from a name. The
 * general alert list and the daily worker use exactly the same dated items.
 * Undated guidance stays in the breeding review UI, not a dated push. */
export function projectDatedBreedingAlerts(row: BreedingPlanRecord, today: string, cycleDays: number, settings: DatedAlertSettings): DatedBreedingAlert[] {
  const { plans } = projectBreedingPlans(row, { today, cycleDays });
  const windows: Partial<Record<BreedingPlanKind, number>> = {
    transfer: 7, 'next-heat': settings.nextHeatDays,
    'pregnancy-check': settings.pregnancyCheckDays, recheck: settings.recheckDays, calving: settings.calvingDays,
  };
  const result: DatedBreedingAlert[] = [];
  const add = (kind: BreedingPlanKind, title: string, date: string, windowDays: number, relatedDate?: string) => {
    const days = datedAlertDays(date, today);
    if (days === null || !isDatedAlertVisible(days, windowDays)) return;
    result.push({
      id: `breeding-${row.id}-${title}`, kind, title, date, days,
      level: days < 0 ? 'danger' : days <= 3 ? 'warning' : 'info',
      ...(relatedDate ? { relatedDate } : {}),
    });
  };
  for (const plan of plans) {
    const window = windows[plan.kind];
    if (plan.date && window !== undefined) {
      add(plan.kind, plan.kind === 'transfer' ? '移植予定' : plan.title, plan.date, window);
    }
    // Feed review is a dated checkpoint 60 days before the projected calving
    // date, even if an older stored ET estimate used the wrong base.
    if (plan.kind === 'calving' && plan.date) {
      const date = new Date(Date.parse(plan.date + 'T12:00:00Z') - 60 * 86400000).toISOString().slice(0, 10);
      add('feed-review', '増し飼い検討', date, 7, plan.date);
    }
  }
  return result;
}

export function projectProcedureCare(row: Readonly<Record<string, any>>, ledger: ScheduleLedger, evidence: ScheduleEvidence, today: string, vaccine = false) {
  if (row.deletedAt || !hasProcedureOutcome(row) || (!vaccine && !isProcedureType(row.recordType))) return [];
  const actualDate = breedingPlanDate(vaccine ? row.vaccinationDate : row.treatmentDate);
  if (!actualDate || actualDate > today || (vaccine && row.status !== '接種済み')) return [];
  const result: {kind: 'health' | 'next'; title: string; date: string; days: number | null; level: 'warning' | 'danger' | 'info'}[] = [];
  const title = procedureHealthTitle(row, vaccine);
  const due = breedingPlanDate(vaccine ? row.nextDueDate : row.nextProcedureDate);
  if (title) {
    const requested = breedingPlanDate(row.nextScheduledDate);
    const followup = requested && requested > actualDate ? requested : '';
    result.push({kind:'health', title, date:followup || actualDate, days:followup ? datedAlertDays(followup,today) : null, level:row.progress === '要再診' ? 'danger' : 'warning'});
  }
  const action = vaccine ? 'vaccine' : treatmentScheduleAction(row.recordType);
  // Only repeatable work is projected as another execution; clinical dates
  // for one-time operations remain part of their original health follow-up.
  if (!due || due <= actualDate || !action || (!vaccine && action !== 'hoof')) return result;
  const matches = animalExecutionEvidence(row, action, ledger, evidence, today).filter(entry =>
    (entry.row.priorProcedureReference === procedureReference(row,vaccine) && entry.date > actualDate || !entry.row.priorProcedureReference && entry.date === due) && (!vaccine || entry.row.vaccineName === row.vaccineName));
  if (!matches.length) result.push({kind:'next', title: vaccine ? (row.vaccineName || 'ワクチン') + ' 次回接種' : '次回削蹄', date:due, days:datedAlertDays(due,today), level:'info'});
  return result;
}
