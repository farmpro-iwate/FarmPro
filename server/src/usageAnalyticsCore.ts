/** Issue #1232. Pure analytics logic: no account, farm, billing, or storage access.
 * All callers must authenticate, verify eligibility and obtain server-side consent.
 * Days are integer JST calendar days; the caller supplies a trusted clock.
 */
export const CONSENT_VERSION = 1;
export const RETENTION_DAYS = 90;
type Snapshot = { day: number; hasCattle: boolean; atLimit: boolean };
type View = { day: number; id: string };
export type UsageState = {
  consent: { version: number; generation: string; day: number };
  snapshot?: Snapshot;
  recordDay?: number;
  conversionDays?: number[];
  views: View[];
};
type UsageEvent =
  | { kind: 'snapshot'; hasCattle: boolean; atLimit: boolean }
  | { kind: 'record' }
  | { kind: 'standard-view'; id: string };
export type Metric = { status: 'unmeasured'; value: null } | { status: 'measured'; value: number };
const unmeasured = (): Metric => ({status: 'unmeasured', value: null});
const measured = (value: number): Metric => ({status: 'measured', value});
const validDay = (day: number) => Number.isSafeInteger(day) && day >= 0;
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
function exact(value: object, keys: string[]) {
  return Object.keys(value).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(value, k));
}
export function parseUsageEvent(input: unknown): UsageEvent | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const v = input as Record<string, unknown>;
  if (v.kind === 'record' && exact(v, ['kind'])) return { kind: 'record' };
  if (v.kind === 'snapshot' && exact(v, ['kind', 'hasCattle', 'atLimit']) &&
      typeof v.hasCattle === 'boolean' && typeof v.atLimit === 'boolean' &&
      (!v.atLimit || v.hasCattle)) return {kind: 'snapshot', hasCattle: v.hasCattle, atLimit: v.atLimit};
  if (v.kind === 'standard-view' && exact(v, ['kind', 'id']) && validId(v.id))
    return {kind: 'standard-view', id: v.id};
  return null;
}
export function grantUsageConsent(day: number, generation: string): UsageState {
  if (!validDay(day) || !validId(generation)) throw new Error('INVALID_CONSENT');
  return {consent: {version: CONSENT_VERSION, generation, day}, views: []};
}
// Revocation deletes all identifiable observations; the persistence adapter must
// also reject in-flight events for the old generation and persist OFF atomically.
export function revokeUsageConsent(): null { return null; }
function current(state: UsageState | null, day: number): state is UsageState {
  return !!state && validDay(day) && state.consent.version === CONSENT_VERSION && state.consent.day <= day;
}
export function pruneUsage(state: UsageState, day: number): UsageState {
  if (!validDay(day)) throw new Error('INVALID_DAY');
  const recent = (d: number) => d <= day && d > day - RETENTION_DAYS;
  const next: UsageState = {consent: {...state.consent}, views: state.views.filter(v => recent(v.day))};
  if (state.snapshot && recent(state.snapshot.day)) next.snapshot = {...state.snapshot};
  if (state.recordDay !== undefined && recent(state.recordDay)) next.recordDay = state.recordDay;
  if (state.conversionDays) next.conversionDays = state.conversionDays.filter(recent);
  return next;
}
export function applyUsageEvent(state: UsageState | null, input: unknown, context: {
  day: number; generation: string; enabled: boolean; eligible: boolean;
}): UsageState | null {
  if (!context.enabled || !context.eligible || !current(state, context.day) ||
      state.consent.generation !== context.generation) return state;
  const event = parseUsageEvent(input);
  if (!event) throw new Error('INVALID_USAGE_EVENT');
  const next = pruneUsage(state, context.day);
  switch (event.kind) {
    case 'snapshot':
      if (!next.snapshot || next.snapshot.day <= context.day)
        next.snapshot = {day: context.day, hasCattle: event.hasCattle, atLimit: event.atLimit};
      break;
    case 'record':
      next.recordDay = Math.max(next.recordDay ?? context.day, context.day);
      break;
    case 'standard-view':
      if (!next.views.some(v => v.id === event.id)) next.views.push({day: context.day, id: event.id});
      break;
  }
  return next;
}
export type EligibleAccount = { key: string; active: boolean; plan: 'free' | 'standard' | 'pro'; excluded: boolean };
/** A snapshot is the latest observed terminal's state, not a union of unsynced devices.
 * Report coverage; never present consented or observed users as all free users.
 * Snapshot observations older than seven JST days are not current coverage.
 * Views and records are observed events, so a zero is only meaningful after
 * an entire period with eligible consenting accounts and collection enabled.
 */
export function aggregateUsage(accounts: readonly EligibleAccount[] | null,
  states: ReadonlyMap<string, UsageState>, options: {
    enabled: boolean; day: number; startDay: number | null; periodDays: number;
    coverageStartDay?: number | null;
  }) {
  const {enabled,day,startDay,periodDays} = options;
  const coverageStartDay=options.coverageStartDay===undefined?startDay:options.coverageStartDay;
  if (!validDay(day) || !Number.isInteger(periodDays) || periodDays < 1 || periodDays > RETENTION_DAYS)
    throw new Error('INVALID_PERIOD');
  if (accounts && new Set(accounts.map(a => a.key)).size !== accounts.length) throw new Error('DUPLICATE_ACCOUNT');
  const free = accounts?.filter(a => a.active && !a.excluded && a.plan === 'free');
  const result = {
    freeRegistered: free ? measured(free.length) : unmeasured(),
    cattleRegistered: unmeasured(), recordedLast7Days: unmeasured(), atLimit: unmeasured(),
    standardViews: unmeasured(), standardViewers: unmeasured(),
    // Independent post-commit observations are a lower bound, never a complete history.
    standardConversions: unmeasured(),
    consentingFree: unmeasured(), snapshotCoverage: unmeasured(),
    recordCohort: unmeasured(), viewCohort: unmeasured(),
  };
  if (!free || !enabled || startDay === null || !validDay(startDay) || startDay > day) return result;
  const consenting = free.flatMap(a => {
    const state = states.get(a.key) ?? null;
    return current(state, day) ? [pruneUsage(state, day)] : [];
  });
  // Include eligible converted accounts even though they are no longer Free.
  // No verified completeness guarantee: an empty set remains unmeasured.
  const converted = accounts!.filter(a => a.active && !a.excluded).filter(a => {
    const state = states.get(a.key) ?? null;
    return current(state,day) && state.conversionDays?.some(d=>d<=day && d>day-periodDays);
  }).length;
  if (converted > 0) result.standardConversions = measured(converted);
  result.consentingFree = measured(consenting.length);
  const snapshots = consenting.flatMap(s => s.snapshot && s.snapshot.day > day - 7 ? [s.snapshot] : []);
  result.snapshotCoverage = measured(snapshots.length);
  if (snapshots.length) {
    result.cattleRegistered = measured(snapshots.filter(s => s.hasCattle).length);
    result.atLimit = measured(snapshots.filter(s => s.atLimit).length);
  }
  // Use only cohorts with consent covering the whole window. Until then,
  // mark it unmeasured rather than reporting misleading initial zeros.
  const cohort = (days: number) => consenting.filter(s => s.consent.day <= day - days + 1);
  if (coverageStartDay !== null && coverageStartDay <= day - 6) result.recordCohort = measured(cohort(7).length);
  if (coverageStartDay !== null && coverageStartDay <= day - 6 && cohort(7).length) {
    result.recordedLast7Days = measured(cohort(7).filter(s => s.recordDay !== undefined && s.recordDay > day - 7).length);
  }
  if (coverageStartDay !== null && coverageStartDay <= day - periodDays + 1) result.viewCohort = measured(cohort(periodDays).length);
  if (coverageStartDay !== null && coverageStartDay <= day - periodDays + 1 && cohort(periodDays).length) {
    const counts = cohort(periodDays).map(s => s.views.filter(v => v.day > day - periodDays).length);
    result.standardViews = measured(counts.reduce((a,b) => a+b,0));
    result.standardViewers = measured(counts.filter(n => n > 0).length);
  }
  return result;
}
