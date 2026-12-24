import fs from 'node:fs/promises';
import { atomicWrite, lifecycleLock, runtimeRoot, strictRead } from './accountLifecycle';
import { runWithFarm } from './farmContext';
import { completedScheduleIds, isPendingSchedule } from './shared/scheduleCompletion';
import { readFarmAlertInputs } from './alertInputs';
import { datedAlertDays, isDatedAlertVisible, projectMarketPreparation, projectDatedBreedingAlerts, projectProcedureCare } from './shared/alertRules';
import { hasProcedureOutcome } from './shared/procedureCare';
import { isTreatmentRecovered } from './shared/treatmentRecovery';
import { findSupersededShippingPlans } from './shared/saleAlertIdentity';
import { getSubscribedFarmIds, sendPushToFarm } from './routes/pushNotifications';
import { isBreedingLifecycleSchedule, isLifecycleAlertSuppressed, readLifecycleAlertLedger } from './animalLifecycleAlerts';

type DeliveryState = Record<string, string>;

type AlertItem = {
  id: string;
  title: string;
  target?: string;
  days?: number | null;
  level: 'danger' | 'warning' | 'info';
};

const deliveryFile = 'push-alert-delivery.json';

export function jstPushDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);

  const value = (type: string) => parts.find((part) => part.type === type)?.value || '';
  return {
    date: `${value('year')}-${value('month')}-${value('day')}`,
    hour: Number(value('hour')),
  };
}

async function readDeliveryState(root = runtimeRoot()): Promise<DeliveryState> {
  const value = await strictRead(root, deliveryFile, true);
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    !Object.values(value).every(date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date))) {
    throw new Error('PUSH_DELIVERY_STORE_INVALID');
  }
  return value;
}

async function markFarmChecked(farmId: string, date: string) {
  await lifecycleLock(async root => {
    const delivery = await readDeliveryState(root);
    await fs.mkdir(root, { recursive: true });
    await atomicWrite(root, deliveryFile, { ...delivery, [farmId]: date });
  });
}

/** Read-only projection of the farm's server-known records. Unsynced device
 * records cannot be sent as automatic push notifications. */
export async function collectFarmAlerts(asOf = jstPushDate().date): Promise<AlertItem[]> {
  const [inputs, ledger] = await Promise.all([readFarmAlertInputs(), readLifecycleAlertLedger()]);
  const { schedules, breedings, vaccines, treatments, sales, settings, cycleDays, calvings } = inputs;
  const result: AlertItem[] = [];

  const completed = completedScheduleIds(schedules, ledger, { treatments, vaccines, breedings, calvings, sales }, asOf);
  for (const row of schedules) {
    if (!isPendingSchedule(row) || completed.has(String(row.id))) continue;
    if (isLifecycleAlertSuppressed(row, ledger, { breeding: isBreedingLifecycleSchedule(row), asOf })) continue;
    const days = datedAlertDays(row.dueDate, asOf);
    if (days !== null && isDatedAlertVisible(days, settings.scheduleDays)) {
      result.push({ id: `schedule-${row.id}`, title: row.title || row.scheduleType || '予定',
        target: row.targetName || row.targetNumber || '', days, level: days < 0 ? 'danger' : days <= 3 ? 'warning' : 'info' });
    }
  }

  for (const row of breedings) {
    if (isLifecycleAlertSuppressed(row, ledger, { kind: 'cattle', breeding: true, asOf })) continue;
    for (const alert of projectDatedBreedingAlerts(row, asOf, cycleDays, settings)) {
      result.push({ id: alert.id, title: alert.title, days: alert.days, level: alert.level,
        target: row.cowName || row.cowEarTag || '' });
    }
  }

  for (const row of vaccines) {
    if (!isLifecycleAlertSuppressed(row,ledger,{asOf})) for (const alert of projectProcedureCare(row,ledger,{treatments,vaccines},asOf,true)) {
      if (alert.kind === 'health' || isDatedAlertVisible(alert.days,settings.vaccineDays)) result.push({...alert,id:'v-care-'+row.id+'-'+alert.kind,target:row.targetName || row.targetNumber || ''});
    }
    if (row.status === '接種済み') continue;
    if (isLifecycleAlertSuppressed(row, ledger, { asOf })) continue;
    const days = datedAlertDays(row.nextDueDate, asOf);
    if (days !== null && isDatedAlertVisible(days, settings.vaccineDays)) {
      result.push({ id: `vaccine-${row.id}`, title: row.vaccineName || 'ワクチン予定',
        target: row.targetName || row.targetNumber || '', days, level: days < 0 ? 'danger' : days <= 7 ? 'warning' : 'info' });
    }
  }

  for (const row of treatments) {
    if (isLifecycleAlertSuppressed(row, ledger, { asOf })) continue;
    for (const alert of projectProcedureCare(row,ledger,{treatments,vaccines},asOf)) {
      if (alert.kind === 'health' || isDatedAlertVisible(alert.days,settings.scheduleDays)) result.push({...alert,id:'t-care-'+row.id+'-'+alert.kind,target:row.targetName || row.targetNumber || ''});
    }
    if (!hasProcedureOutcome(row) && (row.progress === '治療中' || row.progress === '要再診') && !isTreatmentRecovered(row, treatments)) {
      result.push({ id: `treatment-${row.id}`, title: row.progress || '治療中',
        target: row.targetName || row.targetNumber || '', days: datedAlertDays(row.treatmentDate, asOf),
        level: row.progress === '要再診' ? 'danger' : 'warning' });
    }
    const days = datedAlertDays(row.withdrawalEndDate, asOf);
    if (days !== null && days >= 0) {
      result.push({ id: `withdrawal-${row.id}`, title: '休薬期間中',
        target: row.targetName || row.targetNumber || '', days, level: days <= 3 ? 'warning' : 'info' });
    }
  }

  const completedPlanIds = new Set(findSupersededShippingPlans(sales).map(row => row.id));
  for (const row of sales) {
    if (row.status !== '出荷予定' || completedPlanIds.has(row.id) || isLifecycleAlertSuppressed(row, ledger, { asOf })) continue;
    const preparation = projectMarketPreparation(row, ledger, { treatments }, asOf);
    if (preparation) result.push({ id: `market-${row.id}`, title: preparation.title,
      target: [row.targetNumber, row.targetName].filter(Boolean).join(' '), days: preparation.days, level: preparation.level });
  }

  const order = { danger: 0, warning: 1, info: 2 };
  result.sort((a, b) => order[a.level] - order[b.level] || (a.days ?? 9999) - (b.days ?? 9999));
  return result;
}

// Device notifications may appear on a locked or shared screen. Full
// individual details are available only after opening the authenticated app.
function summaryBody(alerts: AlertItem[]) {
  const urgent = alerts.filter(item => item.level === 'danger').length;
  return urgent > 0
    ? `注意が必要な予定が${urgent}件あります。FarmProで詳細を確認してください。`
    : 'FarmProを開いて予定・アラートを確認してください。';
}

let running = false;
export async function runAutomaticPushAlertCheck(force = false, clock = new Date(), transport?: NonNullable<Parameters<typeof sendPushToFarm>[2]>['transport']) {
  const now = jstPushDate(clock);
  if (!force && now.hour < 6) return { skipped: 'before-6-jst' };
  // Startup and interval runs must not overlap. The persistent per-device
  // reservation also covers restarts before a whole-farm receipt is saved.
  if (running) return { skipped: 'already-running' };
  running = true;
  try {
    const farmIds = await getSubscribedFarmIds();
    if (farmIds.length === 0) return { skipped: 'no-subscribers' };
    const delivery = await readDeliveryState();
    let notifiedFarms = 0;
    for (const farmId of farmIds) {
      // Even a forced check must not resend an already handled day's alert.
      if (delivery[farmId] === now.date) continue;
      try {
        const alerts = await runWithFarm(farmId, () => collectFarmAlerts(now.date));
        if (alerts.length === 0) {
          await markFarmChecked(farmId, now.date);
          continue;
        }
        const result = await sendPushToFarm(farmId, {
          title: `FarmPro アラート ${alerts.length}件`,
          body: summaryBody(alerts), url: '/alerts',
          tag: `farmpro-daily-alert-${now.date}`,
        }, { deliveryDate: now.date, transport });
        if (result.sent > 0) notifiedFarms += 1;
        if (!result.pending) await markFarmChecked(farmId, now.date);
      } catch {
        // A broken farm file or delivery store must not stop other farms.
        // Do not mark this farm checked; the next interval can retry.
        console.error('FarmPro push: automatic check failed for one farm');
      }
    }
    return { notifiedFarms };
  } finally { running = false; }
}
