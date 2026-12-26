import { pregnancyHistory } from './pregnancyCheckHistory';
// Read-only schedule status shared by the browser and the server push worker.
// No source record is deleted or rewritten. Removing/correcting evidence
// automatically restores the pending schedule on the next projection.
type Row = Readonly<Record<string, any>>;
type Kind = 'calf' | 'cattle';
export type ScheduleLedger = { cattle: readonly Row[]; calves: readonly Row[]; unavailable?: readonly Kind[] };
export type ScheduleEvidence = {
  treatments?: readonly Row[]; vaccines?: readonly Row[]; breedings?: readonly Row[];
  calvings?: readonly Row[]; sales?: readonly Row[];
};
const text = (x: unknown) => String(x ?? '').trim();
const day = (x: unknown) => {
  const s = text(x).slice(0, 10);
  const d = new Date(s + 'T00:00:00Z');
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(+d) && d.toISOString().slice(0, 10) === s ? s : '';
};
const terminal = new Set(['完了', '中止', '取消', '取消済み', 'キャンセル', '停止']);
export const isPendingSchedule = (row: Row) => !row.deletedAt && !terminal.has(text(row.status));

const kinds: Record<string, Kind> = { calf: 'calf', 子牛: 'calf', cattle: 'cattle', 成牛: 'cattle', 繁殖牛: 'cattle', 育成牛: 'cattle' };
const numbers = (r: Row) => [r.targetNumber, r.cowEarTag, r.targetIdentificationNumber].map(text).filter(Boolean);
const usable = (s: string) => s && !/^(?:仮番号|仮-\d{4}|[-－])$/.test(s);
const portable = (x: unknown) => {
  const s = text(x);
  return /^(?:manual-calf:|calving:|idn:|ear:)\S+$/.test(s) ? s : '';
};
const validUid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s);
const animalSyncIds = (a: Row) => [a.syncId, a.syncRecordId, a.id, a.calvingId ? 'calving:' + a.calvingId : ''].map(portable).filter(Boolean);
export function resolveScheduleAnimal(row: Row, ledger: ScheduleLedger): { kind: Kind; animal: Row } | undefined {
  if (row.deletedAt) return;
  const declared = [row.targetAnimalKind, row.targetType].map(text).filter(Boolean);
  if (declared.some(value => !kinds[value])) return;
  const kindSet = new Set(declared.map(value => kinds[value]));
  if (kindSet.size > 1) return;
  const kind = [...kindSet][0];
  const nums = numbers(row);
  const uid = text(row.targetAnimalUid);
  const syncId = text(row.targetAnimalSyncId);
  const rawBirth = row.targetBirthday || row.birthday;
  const birth = day(rawBirth);
  if (rawBirth && !birth) return;
  // Local numeric IDs alone are not portable identity. Never use names.
  // Legacy calving cowId may be a tag, but is not assumed to be one.
  if (nums.some(n => !usable(n)) || (!nums.length && !uid && !portable(syncId))) return;
  if (uid && !validUid(uid) || syncId && (!portable(syncId) || !uid)) return;
  if (ledger.unavailable?.some(k => !kind || k === kind)) return;
  const candidates = [
    ...(!kind || kind === 'calf' ? ledger.calves.map(animal => ({ kind: 'calf' as const, animal })) : []),
    ...(!kind || kind === 'cattle' ? ledger.cattle.map(animal => ({ kind: 'cattle' as const, animal })) : []),
  ].filter(({ animal }) => !animal.deletedAt);
  if (uid && candidates.filter(({ animal }) =>
    text(animal.animalUid).toLowerCase() === uid.toLowerCase() || (syncId && animalSyncIds(animal).includes(syncId))).length !== 1) return;
  const matches = candidates.filter(({ animal }) => {
    const animalNums = [animal.earTag, animal.calfNumber, animal.temporaryCalfNumber, animal.identificationNumber].map(text);
    if (nums.some(n => !animalNums.includes(n))) return false;
    if (uid && text(animal.animalUid).toLowerCase() !== uid.toLowerCase()) return false;
    if (syncId && !animalSyncIds(animal).includes(syncId)) return false;
    if (birth && birth !== day(animal.birthday)) return false;
    return true;
  });
  if (matches.length !== 1 || matches[0].animal.lifecycleIdentityUncertain) return;
  // A stale name cannot identify an animal, but a name which positively
  // points at another current animal is a conflict for legacy number-only evidence.
  const name = text(row.targetName || row.cowName);
  if (!uid && name && name !== text(matches[0].animal.name) &&
      candidates.some(c => c.animal !== matches[0].animal && text(c.animal.name) === name)) return;
  return matches[0];
}

export type Action = 'castration' | 'hoof' | 'dehorn' | 'treatment' | 'medication' | 'vaccine' | 'heat' | 'ai' | 'et' | 'pregnancy' | 'calving' | 'weaning' | 'shipping';
const labels: Record<string, Action> = {
  去勢: 'castration', 去勢予定: 'castration', 除角: 'dehorn', 除角予定: 'dehorn', 削蹄: 'hoof', 削蹄予定: 'hoof',
  治療: 'treatment', 一般治療: 'treatment', 投薬: 'medication',
  ワクチン: 'vaccine', ワクチン接種: 'vaccine',
  発情確認: 'heat', 次回発情確認: 'heat', 発情予定日: 'heat', 人工授精: 'ai', 種付: 'ai',
  受精卵移植: 'et', '受精卵移植（ET）': 'et', 移植予定: 'et', 妊娠鑑定: 'pregnancy', 再鑑定: 'pregnancy',
  分娩: 'calving', 分娩予定: 'calving', 離乳: 'weaning', 離乳予定: 'weaning', 出荷: 'shipping', 出荷予定: 'shipping',
};
export function scheduleReference(row: Row): string {
  const id = text(row.syncRecordId || row.id);
  return /^\d+$/.test(id) ? 'schedule:' + id : id;
}
export function scheduleAction(row: Row): Action | undefined {
  const title = text(row.title);
  // Unknown free text is not classified by substring/category. For example,
  // "去勢後の経過確認" and "ワクチンの購入" are different work.
  return Object.prototype.hasOwnProperty.call(labels, title) ? labels[title] : !title && Object.prototype.hasOwnProperty.call(labels, text(row.scheduleType)) ? labels[text(row.scheduleType)] : undefined;
}
type Evidence = { row: Row; date: string };
// A breeding row contains multiple independent operations. The legacy
// sourceScheduleId identifies a synchronization step, not each operation.
function executionReference(action: Action, row: Row): string {
  if (action === 'heat') return text(row.heatScheduleId);
  if (action === 'ai') return text(row.inseminationScheduleId);
  if (action === 'et') return text(row.transferScheduleId);
  if (action === 'pregnancy') return text(row.pregnancyScheduleId);
  return text(row.sourceScheduleId);
}
export function treatmentScheduleAction(recordType: unknown): Action | undefined {
  const actions: Record<string, Action> = { 去勢: 'castration', 除角: 'dehorn', 削蹄: 'hoof', 治療: 'treatment', 投薬: 'medication' };
  return Object.prototype.hasOwnProperty.call(actions, text(recordType)) ? actions[text(recordType)] : undefined;
}
function evidenceFor(action: Action, e: ScheduleEvidence, animal: Row): Evidence[] {
  const dated = (rows: readonly Row[] | undefined, key: string, valid: (r: Row) => boolean = () => true) =>
    (rows || []).filter(r => !r.deletedAt && valid(r)).map(row => ({ row, date: day(row[key]) }));
  switch (action) {
    case 'castration': case 'hoof': case 'dehorn': case 'treatment': case 'medication':
      return dated(e.treatments, 'treatmentDate', r => text(r.recordType || '治療') === ({ castration: '去勢', hoof: '削蹄', dehorn: '除角', treatment: '治療', medication: '投薬' }[action]));
    case 'vaccine': return dated(e.vaccines, 'vaccinationDate', r => r.status === '接種済み' && !!text(r.vaccineName));
    case 'heat': return dated(e.breedings, 'heatDate');
    case 'ai': return dated(e.breedings, 'inseminationDate', r => r.breedingStatus !== '中止');
    case 'et': return dated(e.breedings, 'transferDate', r => r.breedingStatus !== '中止' && !r.transferCancelReason);
    case 'pregnancy': {
      const rows=(e.breedings||[]).flatMap(row=>row.deletedAt?[]:[
        row,...pregnancyHistory(row).map(check=>({...row,pregnancyCheckDate:check.date,pregnancyResult:check.result,
          pregnancyCheckId:check.id||'',pregnancyScheduleId:check.scheduleId||'',note:check.note||'',pregnancyCheckCost:check.cost||''})),
      ]);
      return dated(rows, 'pregnancyCheckDate', r => !!text(r.pregnancyResult) && !['未鑑定','中止','未実施','未確認'].includes(text(r.pregnancyResult)));
    }
    case 'calving': return dated(e.calvings, 'actualCalvingDate');
    case 'shipping': return dated(e.sales, 'shippingDate', r => ['出荷済み', '販売済み'].includes(r.status));
    case 'weaning': return animal.weaningStatus === '離乳済み' ? [{ row: animal, date: day(animal.weaningDate) }] : [];
  }
}

// Explicit reconciliation references the original execution, never copies its
// completion flag. The date and plan details are guards against later edits.
export type HistoricalScheduleEvidence = {
  action: Action; recordKey: string; date: string; dueDate: string; note: string;
};
function evidenceKey(action: Action, row: Row): string {
  const prefix = ['castration','hoof','dehorn','treatment','medication'].includes(action) ? 'treatment' :
    action === 'vaccine' ? 'vaccine' : action === 'shipping' ? 'sale' : '';
  const id = text(row.syncRecordId || row.cloudRecordId || row.id);
  if(action==='pregnancy' && id) return id+'#pregnancy:'+(text(row.pregnancyCheckId)||'initial');
  return id && prefix && /^\d+$/.test(id) ? prefix + ':' + id : id;
}
function historicalMatches(plan: Row, action: Action, entry: Evidence): boolean {
  const ref = plan.historicalEvidence;
  return !!ref && ref.action === action && ref.recordKey === evidenceKey(action,entry.row) &&
    !!ref.recordKey && ref.date === entry.date && ref.dueDate === day(plan.dueDate) &&
    ref.note === text(plan.note);
}
function historicalClaimedByOther(schedules: readonly Row[], plan: Row, action: Action, entry: Evidence): boolean {
  return schedules.some(other => other !== plan && !other.deletedAt &&
    !['中止','取消','取消済み','キャンセル','停止'].includes(text(other.status)) &&
    historicalMatches(other, action, entry));
}
function validExecution(action: Action, entry: Evidence, target: {kind: Kind; animal: Row}, ledger: ScheduleLedger, today: string): boolean {
  const {row,date} = entry;
  const birth = day(target.animal.birthday);
  if (!date || date > today || (birth && date < birth)) return false;
  if (row === target.animal) return true;
  const actualRow = action === 'calving' && executionReference(action,row) && !row.targetAnimalUid
    ? { ...row, targetNumber: row.cowId, targetAnimalKind: 'cattle' } : row;
  const actual = resolveScheduleAnimal(actualRow,ledger);
  return actual?.kind === target.kind && actual.animal === target.animal;
}
/** Actual execution evidence for a specific animal and action, independent of
 * whether the operation originated from a manually registered schedule. */
export function animalExecutionEvidence(plan: Row, action: Action, ledger: ScheduleLedger, evidence: ScheduleEvidence, asOf: string) {
  const target = resolveScheduleAnimal(plan, ledger), today = day(asOf);
  if (!target || !today) return [];
  return evidenceFor(action, evidence, target.animal).filter(entry => validExecution(action, entry, target, ledger, today));
}
export function historicalScheduleCandidates(plan: Row, schedules: readonly Row[], ledger: ScheduleLedger, evidence: ScheduleEvidence, asOf: string) {
  const action = scheduleAction(plan), target = resolveScheduleAnimal(plan,ledger), today = day(asOf);
  if (!action || action === 'weaning' || !target || !today || !isPendingSchedule(plan) ||
      !day(plan.dueDate) || plan.synchronizationProgramId || (day(target.animal.birthday) && day(plan.dueDate) < day(target.animal.birthday))) return [];
  const entries = evidenceFor(action,evidence,target.animal);
  return entries.filter(entry => {
    const ref = executionReference(action,entry.row);
    const key = evidenceKey(action,entry.row);
    if (!key || entries.filter(e=>evidenceKey(action,e.row)===key).length!==1 ||
        !validExecution(action,entry,target,ledger,today) || ref ||
        historicalClaimedByOther(schedules,plan,action,entry)) return false;
    // Do not take a record which might belong to another same-day plan.
    return !schedules.some(other=>scheduleReference(other)!==scheduleReference(plan) &&
      !other.deletedAt && !['中止','取消','取消済み','キャンセル','停止'].includes(text(other.status)) &&
      scheduleAction(other)===action && day(other.dueDate)===entry.date &&
      resolveScheduleAnimal(other,ledger)?.animal===target.animal);
  }).map(entry=>({ row:entry.row, reference:{action,recordKey:evidenceKey(action,entry.row),date:entry.date,
    dueDate:day(plan.dueDate),note:text(plan.note)} as HistoricalScheduleEvidence }));
}

/** Only one-to-one, exact-action evidence can complete repeating work.
 * A dated castration or weaning is once per animal and may be done early/late.
 * Synchronization program steps keep their explicit existing link workflow. */
export function completedScheduleIds(schedules: readonly Row[], ledger: ScheduleLedger, evidence: ScheduleEvidence, asOf: string): Set<string> {
  const result = new Set<string>();
  const today = day(asOf);
  if (!today) return result;
  const candidates = schedules.filter(r => isPendingSchedule(r) && !r.synchronizationProgramId && !!day(r.dueDate))
    .flatMap(schedule => {
      const action = scheduleAction(schedule);
      const target = resolveScheduleAnimal(schedule, ledger);
      return action && target ? [{ schedule, action, target }] : [];
    });
  for (const { schedule, action, target } of candidates) {
    const once = action === 'castration' || action === 'dehorn' || action === 'weaning';
    if (target.kind !== 'calf' && action === 'weaning') continue;
    const birth = day(target.animal.birthday);
    const due = day(schedule.dueDate);
    if (birth && due < birth) continue;
    const matches = evidenceFor(action, evidence, target.animal).filter(entry => {
      const {row,date} = entry;
      if (!validExecution(action,entry,target,ledger,today)) return false;
      const link = executionReference(action,row);
      if (link && scheduleReference({id:link}) !== scheduleReference(schedule)) return false;
      if (link) return true;
      if (historicalClaimedByOther(schedules,schedule,action,entry)) return false;
      if (schedule.historicalEvidence) return historicalMatches(schedule,action,entry);
      return once || (date === due && !text(schedule.note));
    });
    const linked = matches.filter(({ row }) => executionReference(action, row) && scheduleReference({ id: executionReference(action, row) }) === scheduleReference(schedule));
    if (linked.length === 1) { result.add(String(schedule.id)); continue; }
    if (matches.length !== 1) continue;
    if (schedule.historicalEvidence) { result.add(String(schedule.id)); continue; }
    // No one record may silently complete multiple competing repeating plans,
    // even if earlier plans are explicitly marked complete.
    if (!once && schedules.some(other => other !== schedule && !other.deletedAt && !other.synchronizationProgramId &&
      !['中止','取消','取消済み','キャンセル','停止'].includes(text(other.status)) &&
      scheduleAction(other) === action && day(other.dueDate) === due &&
      resolveScheduleAnimal(other, ledger)?.animal === target.animal)) continue;
    result.add(String(schedule.id));
  }
  return result;
}
