import { isTreatmentRecovered } from './treatmentRecovery';

type CareRow = {
  id?: string | number;
  syncRecordId?: string;
  treatmentCourseId?: string;
  recordType?: string;
  targetNumber?: string;
  targetName?: string;
  treatmentDate?: string;
  nextScheduledDate?: string;
  progress?: string;
  deletedAt?: string;
  treatmentSyncDeletePending?: boolean;
};

export type RecoveryReview = {
  source: CareRow;
  latestDate: string;
  reviewDate: string;
  automaticDate: string;
  state: '確認待ち' | '自動回復扱い（未確認）';
};

export const CARE_REVIEW_AFTER_DAYS = 7;
export const CARE_AUTO_AFTER_ADDITIONAL_DAYS = 3;
/** Keep unconfirmed automatic statuses visible briefly; not indefinitely. */
export const CARE_AUTO_HOME_DISPLAY_DAYS = 7;

function day(value: unknown): string {
  const date = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
  const parsed = Date.parse(date + 'T00:00:00Z');
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === date ? date : '';
}

function plusDays(value: string, days: number) {
  return new Date(Date.parse(value + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
}

function activeCare(row: CareRow) {
  return !row.deletedAt && !row.treatmentSyncDeletePending;
}

/**
 * Derived display status only: never writes, edits, merges or closes source care records.
 * A quiet period is not a verified medical recovery; the UI must retain that distinction.
 * Ambiguous same-animal activity postpones review rather than guessing links.
 */
export function treatmentRecoveryReviews(rows: readonly CareRow[], today: string): RecoveryReview[] {
  const current = day(today);
  if (!current) return [];
  const active = rows.filter(activeCare);
  return active.flatMap((source): RecoveryReview[] => {
    // Breeding procedures have a separate completion lifecycle. No passage
    // of days can establish that a reproductive treatment has ended.
    if ((source.recordType || '治療') !== '治療') return [];
    if (!['治療中', '経過観察', '様子見', '要再診'].includes(source.progress || '')) return [];
    if (!source.id || !source.targetNumber || !source.targetName || /^(TEMP-|仮-)/.test(source.targetNumber)) return [];
    const start = day(source.treatmentDate);
    if (!start || start > current || isTreatmentRecovered(source, active)) return [];
    // The separately developed observation workflow can close a treatment with
    // a different recordType. Honor an explicit stable course reference here too.
    const stableCourse = String(source.treatmentCourseId || source.syncRecordId || `treatment:${source.id}`);
    if (active.some(row => row.recordType === '経過観察' && row.progress === '回復' &&
      row.treatmentCourseId === stableCourse && day(row.treatmentDate) >= start &&
      day(row.treatmentDate) <= current)) return [];

    // Different cows are never combined. A separate dated record of the same cow
    // postpones automatic status to avoid declaring recovery despite later care.
    const related = active.filter(row =>
      row.targetNumber === source.targetNumber &&
      row.targetName === source.targetName &&
      day(row.treatmentDate) >= start &&
      day(row.treatmentDate) <= current
    );
    if (!related.length) return [];
    // Any scheduled follow-up means lack of new records does not indicate recovery.
    if (related.some(row => {
      const planned = day(row.nextScheduledDate);
      return planned && planned >= current;
    })) return [];
    const latestDate = related.map(row => day(row.treatmentDate)).sort().at(-1)!;
    const reviewDate = plusDays(latestDate, CARE_REVIEW_AFTER_DAYS);
    if (current < reviewDate) return [];
    const automaticDate = plusDays(reviewDate, CARE_AUTO_AFTER_ADDITIONAL_DAYS);
    // After a short notice window, historical auto-recovered treatments leave
    // the home dashboard. Their underlying record, medicines and withdrawal
    // history remain untouched and are still available in treatment history.
    if (current >= plusDays(automaticDate, CARE_AUTO_HOME_DISPLAY_DAYS)) return [];
    return [{ source, latestDate, reviewDate, automaticDate,
      state: current >= automaticDate ? '自動回復扱い（未確認）' : '確認待ち' }];
  });
}
