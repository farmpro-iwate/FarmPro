import fs from 'node:fs/promises';
import { atomicWrite, lifecycleLock, runtimeRoot, strictRead } from './accountLifecycle';
import { runWithFarm } from './farmContext';
import { listSchedules } from './scheduleStore';
import { listBreedings } from './breedingStore';
import { listVaccines } from './vaccineStore';
import { listTreatments } from './treatmentStore';
import { getAlertSettingsFromCloud } from './alertSettingsStore';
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

function daysUntil(dateString?: string) {
  if (!dateString) return null;
  const target = new Date(`${dateString}T00:00:00+09:00`);
  if (Number.isNaN(target.getTime())) return null;
  const todayString = jstPushDate().date;
  const today = new Date(`${todayString}T00:00:00+09:00`);
  return Math.floor((target.getTime() - today.getTime()) / 86400000);
}

function validDate(value: unknown): value is string {
  if (!value) return false;
  return !Number.isNaN(new Date(String(value)).getTime());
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

// A missing optional record file means no records yet. A damaged or
// inaccessible file is not an empty list and must not mark the day delivered.
async function emptyIfMissing<T>(read: () => Promise<T[]>): Promise<T[]> {
  try { return await read(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function pushIfInWindow(result: AlertItem[], input: AlertItem & { date?: string; windowDays: number }) {
  if (!validDate(input.date)) return;
  const days = daysUntil(input.date);
  if (days === null || days < -7 || days > input.windowDays) return;
  result.push({ ...input, days, level: days < 0 ? 'danger' : days <= 3 ? 'warning' : 'info' });
}

export async function collectFarmAlerts(): Promise<AlertItem[]> {
  const [schedules, breedings, vaccines, treatments, settings, ledger] = await Promise.all([
    emptyIfMissing(listSchedules),
    emptyIfMissing(listBreedings),
    emptyIfMissing(listVaccines),
    emptyIfMissing(listTreatments),
    getAlertSettingsFromCloud(),
    readLifecycleAlertLedger(),
  ]);

  const result: AlertItem[] = [];
  const asOf = jstPushDate().date;

  for (const row of schedules) {
    if (row.status === '完了' || !validDate(row.dueDate)) continue;
    if (isLifecycleAlertSuppressed(row, ledger, { breeding: isBreedingLifecycleSchedule(row), asOf })) continue;
    const days = daysUntil(row.dueDate);
    if (days !== null && days >= -7 && days <= settings.scheduleDays) {
      result.push({
        id: `schedule-${row.id}`,
        title: row.title || row.scheduleType || '予定',
        target: row.targetName || row.targetNumber || '',
        days,
        level: days < 0 ? 'danger' : days <= 3 ? 'warning' : 'info',
      });
    }
  }

  for (const row of breedings) {
    if (isLifecycleAlertSuppressed(row, ledger, { kind: 'cattle', breeding: true, asOf })) continue;
    const pregnancyResult = String(row.pregnancyResult || '未鑑定');
    const breedingStatus = String(row.breedingStatus || '');
    const isCalved = breedingStatus === '分娩済み';
    const isPregnant = ['受胎', '妊娠'].includes(pregnancyResult);
    const isEmpty = ['空胎', '不受胎'].includes(pregnancyResult);
    const needsRecheck = pregnancyResult === '再鑑定予定';
    const hasPregnancyCheck = Boolean(row.pregnancyCheckDate);

    if (isCalved) continue;

    if (row.breedingMethod === '受精卵移植' && !row.transferDate && row.transferPlannedDate) {
      pushIfInWindow(result, {
        id: `breeding-${row.id}-移植予定`,
        title: '移植予定',
        target: row.cowName || row.cowEarTag || '',
        level: 'info',
        date: row.transferPlannedDate,
        windowDays: 7,
      });
    }

    if (!isPregnant && !needsRecheck && !hasPregnancyCheck && breedingStatus !== '移植予定') {
      pushIfInWindow(result, {
        id: `breeding-${row.id}-妊娠鑑定`,
        title: '妊娠鑑定',
        target: row.cowName || row.cowEarTag || '',
        level: 'info',
        date: row.pregnancyCheckExpectedDate,
        windowDays: settings.pregnancyCheckDays,
      });
    }

    if (isEmpty) {
      pushIfInWindow(result, {
        id: `breeding-${row.id}-次回発情確認`,
        title: '次回発情確認',
        target: row.cowName || row.cowEarTag || '',
        level: 'info',
        date: row.nextHeatExpectedDate,
        windowDays: settings.nextHeatDays,
      });
    }

    if (needsRecheck) {
      pushIfInWindow(result, {
        id: `breeding-${row.id}-再鑑定`,
        title: '再鑑定',
        target: row.cowName || row.cowEarTag || '',
        level: 'info',
        date: row.recheckExpectedDate,
        windowDays: settings.recheckDays,
      });
    }

    if (isPregnant) {
      pushIfInWindow(result, {
        id: `breeding-${row.id}-分娩予定`,
        title: '分娩予定',
        target: row.cowName || row.cowEarTag || '',
        level: 'info',
        date: row.expectedCalvingDate,
        windowDays: settings.calvingDays,
      });

      // Review date is 60 days before expected calving; do not send daily
      // notices for the whole 60-day period leading up to calving.
      const calvingDate = row.expectedCalvingDate ? new Date(`${String(row.expectedCalvingDate).slice(0, 10)}T00:00:00+09:00`) : null;
      if (calvingDate && !Number.isNaN(calvingDate.getTime())) {
        calvingDate.setTime(calvingDate.getTime() - 60 * 86400000);
        const reviewDate = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(calvingDate);
        pushIfInWindow(result, {
          id: `breeding-${row.id}-増し飼い検討`,
          title: '増し飼い検討',
          target: row.cowName || row.cowEarTag || '',
          level: 'info',
          date: reviewDate,
          windowDays: 7,
        });
      }
    }
  }

  for (const row of vaccines) {
    if (row.status === '接種済み' || !validDate(row.nextDueDate)) continue;
    if (isLifecycleAlertSuppressed(row, ledger, { asOf })) continue;
    const days = daysUntil(row.nextDueDate);
    if (days !== null && days >= -7 && days <= settings.vaccineDays) {
      result.push({
        id: `vaccine-${row.id}`,
        title: row.vaccineName || 'ワクチン予定',
        target: row.targetName || row.targetNumber || '',
        days,
        level: days < 0 ? 'danger' : days <= 7 ? 'warning' : 'info',
      });
    }
  }

  for (const row of treatments) {
    if (isLifecycleAlertSuppressed(row, ledger, { asOf })) continue;
    if (row.progress === '治療中' || row.progress === '要再診') {
      result.push({
        id: `treatment-${row.id}`,
        title: row.progress || '治療中',
        target: row.targetName || row.targetNumber || '',
        days: row.treatmentDate ? daysUntil(row.treatmentDate) : null,
        level: row.progress === '要再診' ? 'danger' : 'warning',
      });
    }

    if (validDate(row.withdrawalEndDate)) {
      const days = daysUntil(row.withdrawalEndDate);
      if (days !== null && days >= 0) {
        result.push({
          id: `withdrawal-${row.id}`,
          title: '休薬期間中',
          target: row.targetName || row.targetNumber || '',
          days,
          level: days <= 3 ? 'warning' : 'info',
        });
      }
    }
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
        const alerts = await runWithFarm(farmId, () => collectFarmAlerts());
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
