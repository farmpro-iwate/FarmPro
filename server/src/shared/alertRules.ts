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

export function marketPreparation(days: number) {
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
