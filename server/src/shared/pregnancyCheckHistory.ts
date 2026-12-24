// Prior examinations are immutable snapshots within one breeding cycle.
// Latest result stays in the existing fields for all current breeding rules.
export type PregnancyCheckHistoryEntry = {
  id?: string;
  date: string;
  result: string;
  scheduleId?: string;
  cost?: string;
  expectedDate?: string;
  recheckExpectedDate?: string;
  note?: string;
};
type Row = Readonly<Record<string, any>>;
const str=(v:unknown)=>typeof v==='string'?v.trim():'';
function day(v:unknown):string {
  const d=str(v);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) &&
    new Date(d).toISOString().slice(0,10)===d ? d : '';
}
export function validPregnancyCheck(date:unknown,result:unknown):boolean {
  return !!day(date) && !!str(result) && !['未鑑定','中止','未実施','未確認'].includes(str(result));
}
export function pregnancyHistory(row:Row):PregnancyCheckHistoryEntry[] {
  if(!Array.isArray(row.pregnancyCheckHistory)) return [];
  const entries:PregnancyCheckHistoryEntry[]=row.pregnancyCheckHistory.filter((entry:unknown):entry is PregnancyCheckHistoryEntry=>{
    if(!entry||typeof entry!=='object')return false;
    const e=entry as PregnancyCheckHistoryEntry;
    return validPregnancyCheck(e.date,e.result) && (e.id===undefined || /^recheck-[a-z0-9-]+$/i.test(e.id));
  });
  if(entries.length!==row.pregnancyCheckHistory.length ||
    new Set(entries.map(e=>e.id||'initial')).size!==entries.length ||
    entries.some((e,i)=>i>0&&e.date<=entries[i-1].date) ||
    entries.some(e=>(e.id||'initial')===(row.pregnancyCheckId||'initial'))) return [];
  return entries;
}
export function canRegisterPregnancyRecheck(row:Row):boolean {
  return row.pregnancyResult==='再鑑定予定' && validPregnancyCheck(row.pregnancyCheckDate,row.pregnancyResult) &&
    !!day(row.recheckExpectedDate) && row.recheckExpectedDate>row.pregnancyCheckDate &&
    !!(day(row.inseminationDate)||day(row.transferDate)) &&
    !row.deletedAt && !['中止','分娩済み'].includes(row.breedingStatus) && !row.synchronizationProgramId;
}
export function pregnancyExpenseDetail(row:Row):string {
  return row.pregnancyCheckId ? 'pregnancy-check:'+row.pregnancyCheckId : 'pregnancy-check';
}
export function newPregnancyExpenseNeeded(previous:Row, current:Row):boolean {
  if(!current.pregnancyCheckDate) return false;
  if(!previous.pregnancyCheckDate) return true;
  return !!current.pregnancyCheckId && current.pregnancyCheckId!==previous.pregnancyCheckId &&
    !pregnancyHistory(previous).some(e=>e.id===current.pregnancyCheckId);
}
export function appendPregnancyRecheck(previous:Row, input:Row, checkId:string, today:string, scheduleId='') {
  if(Array.isArray(previous.pregnancyCheckHistory)&&pregnancyHistory(previous).length!==previous.pregnancyCheckHistory.length) throw new Error('過去の鑑定履歴を確認できません。');
  if(!canRegisterPregnancyRecheck(previous)) throw new Error('再鑑定の対象記録が変更されています。開き直してください。');
  if(!/^recheck-[a-z0-9-]+$/i.test(checkId) || checkId===previous.pregnancyCheckId || pregnancyHistory(previous).some(e=>e.id===checkId)) throw new Error('再鑑定の識別番号が重複しています。');
  const date=day(input.pregnancyCheckDate);
  if(!validPregnancyCheck(date,input.pregnancyResult) || date<=previous.pregnancyCheckDate || date>today)
    throw new Error('再鑑定実施日は前回鑑定日より後、今日以前の日付を入力してください。');
  if(input.pregnancyResult==='再鑑定予定' && (!day(input.recheckExpectedDate)||input.recheckExpectedDate<=date))
    throw new Error('次の再鑑定予定日は今回の実施日より後に設定してください。');
  const archive:PregnancyCheckHistoryEntry={id:previous.pregnancyCheckId||undefined,date:previous.pregnancyCheckDate,result:previous.pregnancyResult,
    scheduleId:previous.pregnancyScheduleId,cost:previous.pregnancyCheckCost,expectedDate:previous.pregnancyCheckExpectedDate,
    recheckExpectedDate:previous.recheckExpectedDate,note:previous.note};
  return {
    pregnancyCheckHistory:[...pregnancyHistory(previous),archive],
    pregnancyCheckId:checkId,pregnancyScheduleId:scheduleId,
    pregnancyCheckExpectedDate:previous.recheckExpectedDate,
    pregnancyCheckCost:'',
  };
}
export function restorePreviousPregnancyCheck(row:Row) {
  const history=pregnancyHistory(row);
  const previous=history[history.length-1];
  if(!previous)return undefined;
  return {
    pregnancyCheckHistory:history.slice(0,-1),
    pregnancyCheckId:previous.id||'',
    pregnancyCheckDate:previous.date,pregnancyResult:previous.result,
    pregnancyScheduleId:previous.scheduleId||'',pregnancyCheckCost:previous.cost||'',
    pregnancyCheckExpectedDate:previous.expectedDate||'',recheckExpectedDate:previous.recheckExpectedDate||'',
  };
}
