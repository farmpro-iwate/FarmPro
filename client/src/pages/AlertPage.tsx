import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Divider,
  Grid,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography
} from '@mui/material';
import { Link as RouterLink, useSearchParams } from 'react-router-dom';
import { getScheduleList } from '../services/scheduleApi';
import { getBreedingList } from '../services/breedingApi';
import { getVaccineList } from '../services/vaccineApi';
import { getTreatmentList } from '../services/treatmentApi';
import { getSalesList } from '../services/salesApi';
import { findSupersededShippingPlans } from '../utils/saleSupersededPlans';
import { getCalfList } from '../services/calfApi';
import { getAlertSettings } from '../services/alertSettings';
import { formatTemporaryCalfNumber } from '../utils/temporaryCalfNumber';
import { isTreatmentRecovered } from '../utils/treatmentRecovery';

import { getCattleList } from '../services/api';
import { getCattlePlanSnapshot } from '../services/cattlePlanSnapshot';
import { cattlePlanDestination, localCattlePlanToday } from '../utils/cattleBreedingPlans';
import { breedingPlanDaysUntil, projectBreedingPlans } from '../utils/breedingPlans';
import { addDays } from '../utils/breeding';
import { getFarmSettingsForPageOpen } from '../services/settingsApi';
import { homeCattleBreedingPlans, homeBreedingAttentionCount } from '../utils/homeBreedingAttention';
import { isBreedingLifecycleSchedule, isLifecycleAlertSuppressed, type LifecycleAnimalKind } from '../utils/animalLifecycleAlerts';

type AnyRow = Record<string, any>;

type FarmAlert = {
  id: string;
  category: '予定' | '繁殖' | '分娩' | 'ワクチン' | '治療' | '休薬' | '出荷';
  level: 'danger' | 'warning' | 'info';
  date?: string;
  title: string;
  target?: string;
  note?: string;
  link?: string;
  days?: number | null;
};

function daysUntil(dateString?: string) {
  if (!dateString) return null;
  const target = new Date(dateString);
  if (Number.isNaN(target.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  target.setHours(0, 0, 0, 0);
  return Math.floor((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

function daysLabel(days: number | null | undefined) {
  if (days === null || days === undefined) return '';
  if (days === 0) return '今日';
  if (days < 0) return `${Math.abs(days)}日超過`;
  return `あと${days}日`;
}

function isDate(value: unknown) {
  if (!value) return false;
  return !Number.isNaN(new Date(String(value)).getTime());
}

function severity(level: FarmAlert['level']) {
  if (level === 'danger') return 'error';
  if (level === 'warning') return 'warning';
  return 'info';
}

function levelLabel(level: FarmAlert['level']) {
  if (level === 'danger') return '要対応';
  if (level === 'warning') return '注意';
  return '確認';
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

function addBreedingAlert(
  result: FarmAlert[],
  row: AnyRow,
  title: string,
  dateValue: unknown,
  windowDays: number,
  category: '繁殖' | '分娩' = '繁殖',
  link?: string,
) {
  if (!isDate(dateValue)) return;
  const date = String(dateValue);
  const days = daysUntil(date);
  if (days === null || !isDatedAlertVisible(days, windowDays)) return;
  const relatedLink = link || (title === '妊娠鑑定' || title === '再鑑定'
    ? `/pregnancy-checks/${row.id}/edit`
    : `/breedings/${row.id}/edit`);
  result.push({
    id: `breeding-${row.id}-${title}`,
    category,
    level: days < 0 ? 'danger' : days <= 3 ? 'warning' : 'info',
    date,
    title,
    target: row.cowName || row.cowEarTag || '',
    note: row.pregnancyResult || row.breedingStatus || '',
    link: relatedLink,
    days
  });
}

function addFeedIncreaseAlert(result: FarmAlert[], row: AnyRow) {
  if (!isDate(row.expectedCalvingDate)) return;
  // The review is due 60 days before calving, not on the calving date.
  // Show only one week before and one week after that review date.
  const date = addDays(String(row.expectedCalvingDate).slice(0, 10), -60);
  const days = daysUntil(date);
  if (days === null || !isDatedAlertVisible(days, 7)) return;
  result.push({
    id: `breeding-${row.id}-増し飼い検討`,
    category: '分娩',
    level: days < 0 ? 'danger' : days <= 3 ? 'warning' : 'info',
    date,
    title: '増し飼い検討',
    target: row.cowName || row.cowEarTag || '',
    note: `分娩予定日：${String(row.expectedCalvingDate).slice(0, 10)}。増し飼いの開始日や給与量は母牛の体況・飼料内容・獣医師や飼料設計に応じて検討してください。`,
    link: `/breedings/${row.id}/edit`,
    days
  });
}

export function AlertPage() {
  const [searchParams] = useSearchParams();
  const breedingScope = searchParams.get('scope') === 'breeding';
  const [alerts, setAlerts] = useState<FarmAlert[]>([]);
  const [loading, setLoading] = useState(true);
  const [issues, setIssues] = useState<string[]>([]);
  const [attentionCount, setAttentionCount] = useState(0);

  useEffect(() => {
    async function load() {
      setLoading(true);
      setIssues([]);
      if (breedingScope) {
        try {
          const [animals, snapshot] = await Promise.all([getCattleList(), getCattlePlanSnapshot()]);
          const today = localCattlePlanToday();
          const groups = homeCattleBreedingPlans(animals, snapshot, today);
          const result: FarmAlert[] = [];
          const warnings = new Set<string>(snapshot.unavailable.length
            ? [`繁殖予定の情報を読み込めませんでした（${snapshot.unavailable.join('・')}）。画面を開き直してください。`] : []);
          groups.forEach(({ animal, plans, issues: animalIssues }) => {
            animalIssues.forEach((issue) => warnings.add(`耳標 ${animal.earTag || '-'}　${animal.name || '-'}：${issue}`));
            plans.forEach((plan) => {
              const days = plan.date ? breedingPlanDaysUntil(plan.date, today) : null;
              result.push({
                id: `${animal.id || animal.earTag}-${plan.sourceRecordId || 'post-calving'}-${plan.kind}-${plan.date || ''}`,
                category: ['calving', 'feed-review'].includes(plan.kind) ? '分娩' : '繁殖',
                level: days !== null && days < 0 ? 'danger' : days === null || days <= 3 ? 'warning' : 'info',
                date: plan.date || undefined,
                days,
                title: plan.title,
                target: [animal.earTag, animal.name].filter(Boolean).join(' '),
                note: plan.kind === 'feed-review' && plan.relatedDate
                  ? `${plan.note || ''} 分娩予定日：${plan.relatedDate}`.trim() : plan.note,
                link: cattlePlanDestination(plan, animal, '/alerts?scope=breeding').to,
              });
            });
          });
          result.sort((left, right) => {
            const order = { danger: 0, warning: 1, info: 2 };
            return order[left.level] - order[right.level] || (left.date || '').localeCompare(right.date || '');
          });
          setAlerts(result);
          setAttentionCount(homeBreedingAttentionCount(groups));
          setIssues([...warnings]);
        } catch {
          setAlerts([]);
          setAttentionCount(0);
          setIssues(['繁殖予定を読み込めませんでした。画面を開き直して確認してください。']);
        }
        setLoading(false);
        return;
      }

      const unavailableAnimals: LifecycleAnimalKind[] = [];
      const [scheduleData, breedingData, vaccineData, treatmentData, salesData, calfData, cattleData, alertSettings, farmSettings] = await Promise.all([
        getScheduleList().catch(() => []),
        getBreedingList().catch(() => []),
        getVaccineList().catch(() => []),
        getTreatmentList().catch(() => []),
        getSalesList().catch(() => []),
        getCalfList().catch(() => { unavailableAnimals.push('calf'); return []; }),
        getCattleList().catch(() => { unavailableAnimals.push('cattle'); return []; }),
        getAlertSettings(),
        getFarmSettingsForPageOpen().catch(() => null),
      ]);

      const result: FarmAlert[] = [];
      const ledger = { cattle: cattleData, calves: calfData, unavailable: unavailableAnimals };
      const asOf = localCattlePlanToday();

      for (const row of scheduleData as AnyRow[]) {
        if (row.status === '完了' || !isDate(row.dueDate)) continue;
        if (isLifecycleAlertSuppressed(row, ledger, { breeding: isBreedingLifecycleSchedule(row), asOf })) continue;
        const days = daysUntil(row.dueDate);
        if (days !== null && isDatedAlertVisible(days, alertSettings.scheduleDays)) {
          result.push({
            id: `schedule-${row.id}`,
            category: '予定',
            level: days < 0 ? 'danger' : days <= 3 ? 'warning' : 'info',
            date: row.dueDate,
            title: row.title || row.scheduleType || '予定',
            target: row.targetName || row.targetNumber || '',
            note: row.scheduleType || '',
            link: '/schedules',
            days
          });
        }
      }

      for (const row of breedingData as AnyRow[]) {
        if (isLifecycleAlertSuppressed(row, ledger, { kind: 'cattle', breeding: true, asOf })) continue;
        const pregnancyResult = String(row.pregnancyResult || '未鑑定');
        const breedingStatus = String(row.breedingStatus || '');
        const isCalved = breedingStatus === '分娩済み';
        const isPregnant = ['受胎', '妊娠'].includes(pregnancyResult);
        const isEmpty = ['空胎', '不受胎'].includes(pregnancyResult);
        const needsRecheck = pregnancyResult === '再鑑定予定';
        const hasPregnancyCheck = Boolean(row.pregnancyCheckDate || row.pregnancyDiagnosisDate);

        if (isCalved) continue;

        if (row.breedingMethod === '受精卵移植' && !row.transferDate && row.transferPlannedDate) {
          addBreedingAlert(
            result,
            row,
            '移植予定',
            row.transferPlannedDate,
            7,
            '繁殖',
            `/breedings/${row.id}/transfer?returnTo=/breedings`,
          );
        }

        if (!isPregnant && !needsRecheck && !hasPregnancyCheck && breedingStatus !== '移植予定') {
          // Use the same breeding projection as Home, including the computed
          // diagnosis date when older records have no stored expected date.
          const projected = projectBreedingPlans({ ...row, id: row.id ?? '' }, {
            today: asOf,
            cycleDays: farmSettings?.estrousCycleDays ?? 21,
          }).plans.find((plan) => plan.kind === 'pregnancy-check');
          if (projected?.date) {
            addBreedingAlert(result, row, '妊娠鑑定', projected.date, alertSettings.pregnancyCheckDays);
          }
        }
        const isHeatOnly = breedingStatus === '発情確認' &&
          row.breedingMethod === '未選択' && Boolean(row.heatDate) &&
          !row.inseminationDate && !row.transferDate && !hasPregnancyCheck &&
          pregnancyResult === '未鑑定';
        if (isEmpty || isHeatOnly) {
          addBreedingAlert(result, row, '次回発情確認', row.nextHeatExpectedDate, alertSettings.nextHeatDays);
        }
        if (needsRecheck) {
          addBreedingAlert(result, row, '再鑑定', row.recheckExpectedDate, alertSettings.recheckDays);
        }
        if (isPregnant) {
          addBreedingAlert(result, row, '分娩予定', row.expectedCalvingDate, alertSettings.calvingDays, '分娩');
          addFeedIncreaseAlert(result, row);
        }
      }

      for (const row of vaccineData as AnyRow[]) {
        if (row.status === '接種済み' || !isDate(row.nextDueDate)) continue;
        if (isLifecycleAlertSuppressed(row, ledger, { asOf })) continue;
        const days = daysUntil(row.nextDueDate);
        if (days !== null && isDatedAlertVisible(days, alertSettings.vaccineDays)) {
          result.push({
            id: `vaccine-${row.id}`,
            category: 'ワクチン',
            level: days < 0 ? 'danger' : days <= 7 ? 'warning' : 'info',
            date: row.nextDueDate,
            title: row.vaccineName || 'ワクチン予定',
            target: row.targetName || row.targetNumber || '',
            note: row.status || '',
            link: '/vaccines',
            days
          });
        }
      }

      for (const row of treatmentData as AnyRow[]) {
        if (isLifecycleAlertSuppressed(row, ledger, { asOf })) continue;
        const targetNumber = String(row.targetNumber || '').trim();
        const targetName = String(row.targetName || '').trim();
        const calves = calfData as AnyRow[];

        const calfByNumber = calves.find((calf) => {
          if (!targetNumber) return false;
          const numbers = [
            String(calf.calfNumber || '').trim(),
            String(calf.temporaryCalfNumber || '').trim(),
            formatTemporaryCalfNumber(calf.calfNumber, calf.birthday).trim(),
          ].filter(Boolean);
          return numbers.includes(targetNumber);
        });

        const sameNameCalves = !calfByNumber && targetName
          ? calves.filter((calf) => String(calf.name || '').trim() === targetName)
          : [];
        const calfMatch = calfByNumber || (sameNameCalves.length === 1 ? sameNameCalves[0] : undefined);
        const treatmentLink = calfMatch?.id ? `/calves/${calfMatch.id}` : '/treatments';

        if ((row.progress === '治療中' || row.progress === '要再診') && !isTreatmentRecovered(row, treatmentData)) {
          result.push({
            id: `treatment-${row.id}`,
            category: '治療',
            level: row.progress === '要再診' ? 'danger' : 'warning',
            date: row.treatmentDate,
            title: row.progress || '治療中',
            target: row.targetName || row.targetNumber || '',
            note: row.symptom || row.medicine || '',
            link: treatmentLink,
            days: row.treatmentDate ? daysUntil(row.treatmentDate) : null
          });
        }

        if (isDate(row.withdrawalEndDate)) {
          const days = daysUntil(row.withdrawalEndDate);
          if (days !== null && days >= 0) {
            result.push({
              id: `withdrawal-${row.id}`,
              category: '休薬',
              level: days <= 3 ? 'warning' : 'info',
              date: row.withdrawalEndDate,
              title: '休薬期間中',
              target: row.targetName || row.targetNumber || '',
              note: row.medicine || '',
              link: '/treatments',
              days
            });
          }
        }
      }

      // Reuse the exact conservative 1:1 completed-sale classification as the sales list.
      const completedPlanIds = new Set(findSupersededShippingPlans(salesData).map(row => row.id));
      for (const row of salesData as AnyRow[]) {
        if (completedPlanIds.has(String(row.id))) continue;
        if (row.status !== '出荷予定' || !isDate(row.shippingPlanDate)) continue;
        if (isLifecycleAlertSuppressed(row, ledger, { asOf })) continue;
        const days = daysUntil(row.shippingPlanDate);
        if (days === null) continue;
        const preparation = marketPreparation(days);
        if (!preparation) continue;

        const targetNumber = String(row.targetNumber || '').trim();
        const targetName = String(row.targetName || '').trim();
        const target = [targetNumber, targetName].filter(Boolean).join(' ') || '対象未登録';
        const market = String(row.marketName || '市場名未登録').trim();

        result.push({
          id: `market-${row.id}`,
          category: '出荷',
          level: preparation.level,
          date: String(row.shippingPlanDate).slice(0, 10),
          title: preparation.title,
          target,
          note: market,
          link: '/market-shipping-plan',
          days
        });
      }

      result.sort((a, b) => {
        const levelOrder = { danger: 0, warning: 1, info: 2 };
        const levelDiff = levelOrder[a.level] - levelOrder[b.level];
        if (levelDiff !== 0) return levelDiff;
        return String(a.date || '').localeCompare(String(b.date || ''));
      });

      setAlerts(result);
      setIssues(unavailableAnimals.length ? ['牛の在籍情報を読み込めませんでした。死亡・廃用による予定の停止を一部確認できていません。'] : []);
      setLoading(false);
    }

    load();
  }, [breedingScope]);

  const visibleAlerts = useMemo(
    () => breedingScope
      ? alerts.filter((item) => item.category === '繁殖' || item.category === '分娩')
      : alerts,
    [alerts, breedingScope],
  );

  const counts = useMemo(() => {
    return {
      all: visibleAlerts.length,
      danger: visibleAlerts.filter((item) => item.level === 'danger').length,
      warning: visibleAlerts.filter((item) => item.level === 'warning').length,
      info: visibleAlerts.filter((item) => item.level === 'info').length
    };
  }, [visibleAlerts]);

  const sections = [
    { title: '要対応', level: 'danger' as const, empty: '期限切れ・要対応のアラートはありません。' },
    { title: '注意', level: 'warning' as const, empty: '注意が必要なアラートはありません。' },
    { title: '確認', level: 'info' as const, empty: '確認アラートはありません。' }
  ];

  return (
    <Stack spacing={2}>
      <Stack direction="row" justifyContent="space-between" alignItems="center" className="no-print">
        <Typography variant="h5" fontWeight={800}>{breedingScope ? '繁殖要対応アラート' : 'アラート'}</Typography>
        <Button variant="contained" onClick={() => window.print()}>印刷する</Button>
      </Stack>

      {loading && <Alert severity="info">アラートを読み込み中です...</Alert>}
      {issues.map((issue) => <Alert key={issue} severity="warning">{issue}</Alert>)}
      {breedingScope && !loading && !issues.length && (
        <Typography color="text.secondary">対象牛：{attentionCount}頭 ／ 対応予定：{counts.all}件。予定日前後7日間と日付未定の継続対応を表示します。</Typography>
      )}

      <Grid container spacing={2}>
        <Grid item xs={6} sm={3}>
          <Card><CardContent sx={{ py: { xs: 2, md: 1.25 }, '&:last-child': { pb: { xs: 2, md: 1.25 } } }}><Typography color="text.secondary">全体</Typography><Typography variant="h5" fontWeight={800}>{counts.all}件</Typography></CardContent></Card>
        </Grid>
        <Grid item xs={6} sm={3}>
          <Card><CardContent sx={{ py: { xs: 2, md: 1.25 }, '&:last-child': { pb: { xs: 2, md: 1.25 } } }}><Typography color="text.secondary">要対応</Typography><Typography variant="h5" fontWeight={800}>{counts.danger}件</Typography></CardContent></Card>
        </Grid>
        <Grid item xs={6} sm={3}>
          <Card><CardContent sx={{ py: { xs: 2, md: 1.25 }, '&:last-child': { pb: { xs: 2, md: 1.25 } } }}><Typography color="text.secondary">注意</Typography><Typography variant="h5" fontWeight={800}>{counts.warning}件</Typography></CardContent></Card>
        </Grid>
        <Grid item xs={6} sm={3}>
          <Card><CardContent sx={{ py: { xs: 2, md: 1.25 }, '&:last-child': { pb: { xs: 2, md: 1.25 } } }}><Typography color="text.secondary">確認</Typography><Typography variant="h5" fontWeight={800}>{counts.info}件</Typography></CardContent></Card>
        </Grid>
      </Grid>

      <Card className="print-card">
        <CardContent>
          <Stack spacing={2}>
            <Typography variant="h6" fontWeight={800}>期限・作業アラート一覧</Typography>
            <Typography color="text.secondary" sx={{ display: { xs: 'block', md: 'none' } }}>
              未完了予定、移植予定、妊娠鑑定、次回発情確認、再鑑定、分娩予定、増し飼い検討、ワクチン予定、治療中、休薬期間中をまとめて表示します。
            </Typography>

            {counts.all === 0 && !loading && !issues.length && (
              <Alert severity="success">現在、注意が必要なアラートはありません。</Alert>
            )}

            <Box sx={{ display: { xs: 'none', md: 'block' } }}>
              {counts.all > 0 && (
                <TableContainer sx={{ overflowX: 'hidden' }}>
                  <Table size="small" sx={{ tableLayout: 'fixed', width: '100%' }}>
                    <TableHead>
                      <TableRow>
                        <TableCell sx={{ width: 92 }}>重要度</TableCell>
                        <TableCell sx={{ width: 112 }}>期限</TableCell>
                        <TableCell sx={{ width: 88 }}>経過</TableCell>
                        <TableCell sx={{ width: '22%' }}>対象・作業</TableCell>
                        <TableCell sx={{ width: 86 }}>区分</TableCell>
                        <TableCell>内容</TableCell>
                        <TableCell align="center" sx={{ width: 88 }}>関連画面</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {visibleAlerts.map((item) => (
                        <TableRow key={item.id} hover>
                          <TableCell>
                            <Chip size="small" label={levelLabel(item.level)} color={severity(item.level) as any} />
                          </TableCell>
                          <TableCell>{item.date || '-'}</TableCell>
                          <TableCell>
                            <Typography fontWeight={item.level === 'danger' ? 800 : 500} color={item.level === 'danger' ? 'error.main' : 'text.primary'}>
                              {daysLabel(item.days) || '-'}
                            </Typography>
                          </TableCell>
                          <TableCell>
                            <Typography fontWeight={800}>{item.target || '-'}</Typography>
                            <Typography variant="body2">{item.title}</Typography>
                          </TableCell>
                          <TableCell><Chip size="small" label={item.category} variant="outlined" /></TableCell>
                          <TableCell sx={{ overflow: 'hidden' }}>
                            <Typography
                              variant="body2"
                              color="text.secondary"
                              sx={{
                                display: '-webkit-box',
                                WebkitBoxOrient: 'vertical',
                                WebkitLineClamp: 3,
                                overflow: 'hidden',
                                whiteSpace: 'normal',
                                overflowWrap: 'anywhere',
                              }}
                            >
                              {item.note || '-'}
                            </Typography>
                          </TableCell>
                          <TableCell align="center">
                            {item.link ? (
                              <Button component={RouterLink} to={item.link} variant="outlined" size="small" className="no-print">開く</Button>
                            ) : '-'}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TableContainer>
              )}
            </Box>

            <Box sx={{ display: { xs: 'block', md: 'none' } }}>
            {sections.map((section) => {
              const sectionAlerts = visibleAlerts.filter((item) => item.level === section.level);

              return (
                <Stack spacing={1} key={section.level}>
                  <Divider />
                  <Typography variant="h6" fontWeight={800}>{section.title}</Typography>

                  {sectionAlerts.length === 0 ? (
                    <Typography color="text.secondary">{section.empty}</Typography>
                  ) : (
                    sectionAlerts.map((item) => (
                      <Alert key={item.id} severity={severity(item.level) as any}>
                        <Stack spacing={0.5}>
                          <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap">
                            <Chip size="small" label={item.category} />
                            <Chip size="small" label={levelLabel(item.level)} />
                            {item.date && <Chip size="small" label={item.date} />}
                            {item.days !== null && item.days !== undefined && <Chip size="small" label={daysLabel(item.days)} />}
                          </Stack>

                          <Typography fontWeight={800}>
                            {item.target ? `${item.target} / ` : ''}{item.title}
                          </Typography>

                          {item.note && (
                            <Typography variant="body2">{item.note}</Typography>
                          )}

                          {item.link && (
                            <Button component={RouterLink} to={item.link} variant="outlined" size="small" className="no-print">
                              関連画面を開く
                            </Button>
                          )}
                        </Stack>
                      </Alert>
                    ))
                  )}
                </Stack>
              );
            })}
            </Box>
          </Stack>
        </CardContent>
      </Card>
    </Stack>
  );
}
