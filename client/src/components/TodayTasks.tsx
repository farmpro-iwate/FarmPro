import { useEffect, useState, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Alert, Button, Stack } from '@mui/material';
import { completedScheduleIds, isPendingSchedule } from '../../../server/src/shared/scheduleCompletion';
import { hasProcedureOutcome } from '../../../server/src/shared/procedureCare';
import { procedureCareDestination } from '../utils/procedureCareDestination';
import { projectMarketPreparation, projectProcedureCare } from '../../../server/src/shared/alertRules';
import { marketPreparationDestination } from '../utils/marketPreparationDestination';
import { scheduleDestination } from '../utils/scheduleDestination';
import { getScheduleCalvingEvidence } from '../services/scheduleCalvingEvidence';
import { getBreedingList } from '../services/breedingApi';
import { getScheduleList } from '../services/scheduleApi';
import { getVaccineList } from '../services/vaccineApi';
import { getBlvTestList } from '../services/blvApi';
import { getTreatmentList } from '../services/treatmentApi';
import { getSalesList } from '../services/salesApi';
import { findSupersededShippingPlans } from '../utils/saleSupersededPlans';
import { getCalfList } from '../services/calfApi';
import { getCattleList } from '../services/api';
import { formatTemporaryCalfNumber } from '../utils/temporaryCalfNumber';
import { isTreatmentRecovered } from '../utils/treatmentRecovery';
import { resolveMarketTaskTarget } from '../utils/marketTaskTarget';
import type { HomeTaskItem } from './HomeTaskSections';
import { HomeTaskCard } from './HomeTaskCard';
import { homeTaskStatus } from '../utils/homeTaskWindow';
import { isBreedingLifecycleSchedule, isLifecycleAlertSuppressed, type LifecycleAnimalKind } from '../utils/animalLifecycleAlerts';

type Row = Record<string, any>;
type Task = {
  id: string;
  label: string;
  target: string;
  status: string;
  link: string;
  targetNumber?: string;
  targetName?: string;
  plannedDate?: string;
  dateRole?: 'due' | 'reference';
};

function localDateText(now = new Date()) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function dateStatus(value?: string, title = '') {
  return value ? homeTaskStatus(String(value).slice(0, 10), localDateText(), title) || '' : '';
}

function taskColor(status: string) {
  if (status === '要対応' || status === '期限超過') return 'error';
  if (status === '今日') return 'warning';
  if (status.startsWith('市場まで')) return 'info';
  return 'warning';
}

function sameTreatmentTarget(a: Row, b: Row) {
  const aNumber = String(a.targetNumber || a.cowEarTag || '').trim();
  const bNumber = String(b.targetNumber || b.cowEarTag || '').trim();
  if (aNumber && bNumber) return aNumber === bNumber;

  const aName = String(a.targetName || a.cowName || '').trim();
  const bName = String(b.targetName || b.cowName || '').trim();
  return Boolean(aName && bName && aName === bName);
}

function followUpAlreadyCompleted(row: Row, treatments: Row[]) {
  const plannedDate = String(row.nextScheduledDate || '').slice(0, 10);
  if (!plannedDate) return false;

  return treatments.some((candidate) => {
    if (candidate.id === row.id) return false;
    if (!sameTreatmentTarget(row, candidate)) return false;
    const treatmentDate = String(candidate.treatmentDate || '').slice(0, 10);
    return Boolean(treatmentDate && treatmentDate >= plannedDate);
  });
}

const EMPTY_SUPPRESSED_KEYS: string[] = [];

type TodayTasksProps = {
  breedingEvidence?: { breedings: readonly Row[]; calvings: readonly Row[] } | null;
  suppressedScheduleKeys?: string[];
  renderItems?: (items: HomeTaskItem[], loading: boolean, issues: string[]) => ReactNode;
};

export function TodayTasks({ suppressedScheduleKeys = EMPTY_SUPPRESSED_KEYS, breedingEvidence, renderItems }: TodayTasksProps) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  const [issues, setIssues] = useState<string[]>([]);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      const unavailable: string[] = [];
      const unavailableAnimals: LifecycleAnimalKind[] = [];
      const failed = (label: string) => () => {
        unavailable.push(`${label}を読み込めませんでした。表示されていない対応がある可能性があります。`);
        return [];
      };
      const [schedules, vaccines, blv, treatments, sales, calves, cattle, breedings, calvings] = await Promise.all([
        getScheduleList().catch(failed('作業予定')),
        getVaccineList().catch(failed('ワクチン')),
        getBlvTestList().catch(failed('BLV検査')),
        getTreatmentList().catch(failed('治療記録')),
        getSalesList().catch(failed('出荷予定')),
        getCalfList().catch(() => { unavailableAnimals.push('calf'); return failed('子牛情報')(); }),
        getCattleList().catch(() => { unavailableAnimals.push('cattle'); return failed('牛台帳')(); }),
        breedingEvidence === undefined ? getBreedingList().catch(failed('繁殖記録')) : Promise.resolve(breedingEvidence?.breedings || []),
        breedingEvidence === undefined ? getScheduleCalvingEvidence().catch(failed('分娩記録')) : Promise.resolve(breedingEvidence?.calvings || []),
      ]);
      const result: Task[] = [];
      const ledger = { cattle, calves, unavailable: unavailableAnimals };
      const asOf = localDateText();
      const completed = completedScheduleIds(schedules, ledger, { treatments, vaccines, breedings, calvings, sales }, asOf);
      const suppressed = new Set(suppressedScheduleKeys);
      (schedules as Row[]).forEach((row) => {
        if (isLifecycleAlertSuppressed(row, ledger, { breeding: isBreedingLifecycleSchedule(row), asOf })) return;
        const status = !isPendingSchedule(row) || completed.has(String(row.id)) ? '' : dateStatus(row.dueDate, String(row.title || ''));
        const targetNumber = String(row.targetNumber || row.cowEarTag || '').trim();
        const targetName = String(row.targetName || row.cowName || '').trim();
        const title = String(row.title || '作業予定').trim();
        const scheduleKey = targetNumber && title ? `${targetNumber}::${title}` : '';
        if (scheduleKey && suppressed.has(scheduleKey)) return;
        if (status) result.push({
          id: `s-${row.id}`,
          label: title,
          target: targetName || targetNumber || '農場全体',
          status,
          link: scheduleDestination(row, ledger, '/'),
          targetNumber,
          targetName,
          plannedDate: String(row.dueDate || '').slice(0, 10),
        });
      });
      (vaccines as Row[]).forEach((row) => {
        if (isLifecycleAlertSuppressed(row, ledger, { asOf })) return;
        for (const alert of projectProcedureCare(row, ledger, {treatments, vaccines}, asOf, true)) {
          const status = alert.kind === 'health' ? (alert.days !== null ? dateStatus(alert.date) || '注意' : '注意') : dateStatus(alert.date);
          if (status) result.push({id:'v-care-'+row.id+'-'+alert.kind,label:alert.title,target:row.targetName || row.targetNumber || '-',status,
            link:procedureCareDestination(row,ledger,alert.kind,true,'/'),targetNumber:row.targetNumber,targetName:row.targetName,plannedDate:alert.kind === 'next' || alert.days !== null && dateStatus(alert.date) ? alert.date : ''});
        }
        const status = row.status === '接種済み' ? '' : dateStatus(row.nextDueDate);
        const targetNumber = String(row.targetNumber || '').trim();
        const targetName = String(row.targetName || '').trim();
        if (status) result.push({
          id: `v-${row.id}`,
          label: row.vaccineName || 'ワクチン',
          target: targetName || targetNumber || '-',
          status,
          link: '/vaccines',
          targetNumber,
          targetName,
          plannedDate: String(row.nextDueDate || '').slice(0, 10),
        });
      });
      (blv as Row[]).forEach((row) => {
        if (isLifecycleAlertSuppressed(row, ledger, { kind: 'cattle', asOf })) return;
        const status = dateStatus(row.nextTestDate);
        if (status) result.push({
          id: `b-${row.id}`, label: 'BLV次回検査', target: row.cowName || row.cowEarTag || '-',
          status, link: '/blv', plannedDate: String(row.nextTestDate || '').slice(0, 10),
        });
      });
      const treatmentRows = treatments as Row[];
      treatmentRows.forEach((row) => {
        if (isLifecycleAlertSuppressed(row, ledger, { asOf })) return;
        const targetNumber = String(row.targetNumber || row.cowEarTag || '').trim();
        const targetName = String(row.targetName || row.cowName || '').trim();
        const calfList = calves as Row[];
        const calfByNumber = calfList.find((calf) => {
          if (!targetNumber) return false;
          const numbers = [
            String(calf.calfNumber || '').trim(),
            String(calf.temporaryCalfNumber || '').trim(),
            formatTemporaryCalfNumber(calf.calfNumber, calf.birthday).trim(),
          ].filter(Boolean);
          return numbers.includes(targetNumber);
        });
        const sameNameCalves = !calfByNumber && targetName
          ? calfList.filter((calf) => String(calf.name || '').trim() === targetName)
          : [];
        const calfMatch = calfByNumber || (sameNameCalves.length === 1 ? sameNameCalves[0] : undefined);
        const treatmentParams = new URLSearchParams({
          targetNumber: String(calfMatch?.calfNumber || targetNumber),
          targetName: String(calfMatch?.name || targetName),
          sourceTreatmentId: String(row.id),
          returnTo: '/',
        });
        const treatmentLink = `/treatments/new?${treatmentParams.toString()}`;

        const followUpCompleted = followUpAlreadyCompleted(row, treatmentRows);
        const treatmentStatus = dateStatus(row.nextScheduledDate || row.treatmentDate);

        for (const alert of projectProcedureCare(row, ledger, {treatments, vaccines}, asOf)) {
          const status = alert.kind === 'health' ? (alert.days !== null ? dateStatus(alert.date) || '注意' : '注意') : dateStatus(alert.date);
          if (status) result.push({id:'t-care-'+row.id+'-'+alert.kind,label:alert.title,target:targetName || targetNumber || '-',status,
            link:procedureCareDestination(row,ledger,alert.kind,false,'/'),targetNumber,targetName,plannedDate:alert.kind === 'next' || alert.days !== null && dateStatus(alert.date) ? alert.date : ''});
        }
        if (!hasProcedureOutcome(row) && (row.progress === '治療中' || row.progress === '要再診') && !followUpCompleted && !isTreatmentRecovered(row, treatmentRows) && treatmentStatus) result.push({
          id: `t-${row.id}`,
          label: row.progress,
          target: targetName || targetNumber || '-',
          status: row.nextScheduledDate ? treatmentStatus : '注意',
          link: treatmentLink,
          targetNumber,
          targetName,
          plannedDate: String(row.nextScheduledDate || '').slice(0, 10),
        });
        if (row.withdrawalEndDate && String(row.withdrawalEndDate).slice(0, 10) >= localDateText()) result.push({ id: `w-${row.id}`, label: '休薬期間中', target: targetName || targetNumber || '-', status: '注意', link: '/treatments' });
      });
      // A historical shipping plan must not keep alerting after its matching sale.
      const completedPlanIds = new Set(findSupersededShippingPlans(sales).map(row => row.id));
      (sales as Row[]).forEach((row) => {
        if (completedPlanIds.has(String(row.id))) return;
        if (row.status !== '出荷予定') return;
        if (isLifecycleAlertSuppressed(row, ledger, { asOf })) return;
        const preparation = projectMarketPreparation(row, ledger, { treatments: treatmentRows }, asOf);
        if (!preparation) return;
        const { targetNumber, targetName } = resolveMarketTaskTarget(row, calves);
        const numberAndName = [targetNumber, targetName].filter(Boolean).join(' ');
        const market = row.marketName || '市場名未登録';
        const date = String(row.shippingPlanDate || '').slice(0, 10);
        result.push({
          id: `market-${row.id}`,
          label: preparation.title,
          target: `${numberAndName || '対象未登録'}　${market}`,
          status: preparation.days > 0 ? `市場まで${preparation.days}日` : preparation.days === 0 ? '今日' : '要対応',
          link: marketPreparationDestination(preparation),
          targetNumber,
          targetName,
          plannedDate: date,
          dateRole: 'reference',
        });
      });
      if (!active) return;
      setTasks(result);
      setIssues(unavailable);
      setLoading(false);
    }
    load().catch(() => {
      if (!active) return;
      setIssues(['対応予定を確認できませんでした。画面を開き直して確認してください。']);
      setLoading(false);
    });
    return () => { active = false; };
  }, [suppressedScheduleKeys, breedingEvidence]);

  const items: HomeTaskItem[] = tasks.map((task) => ({
    id: task.id,
    status: task.status,
    plannedDate: task.plannedDate,
    dateRole: task.dateRole,
    content: (
      <HomeTaskCard
        key={task.id}
        to={task.link}
        status={task.status}
        statusColor={taskColor(task.status)}
        date={task.plannedDate}
        dateLabel={task.dateRole === 'reference' ? '市場日' : undefined}
        title={task.label}
        detail={task.target}
      />
    ),
  }));

  if (!renderItems && !tasks.length && !loading && !issues.length) {
    return <Alert severity="success">追加の注意事項はありません。</Alert>;
  }

  return (
    <Stack spacing={1}>
      <Button
        component={RouterLink}
        to="/alerts"
        size="small"
        variant="text"
        sx={{ alignSelf: 'flex-end' }}
      >
        アラート一覧
      </Button>
      {renderItems ? renderItems(items, loading, issues) : (
        <>
          {loading && <Alert severity="info">対応予定を確認しています...</Alert>}
          {issues.map((issue) => <Alert key={issue} severity="warning">{issue}</Alert>)}
          {items.map((item) => item.content)}
        </>
      )}
    </Stack>
  );
}
