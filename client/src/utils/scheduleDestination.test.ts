import { describe, expect, it } from 'vitest';
import { procedureCareDestination } from './procedureCareDestination';
import { scheduleDestination } from './scheduleDestination';
const calf = { id: 89, calfNumber: '8765', name: '現在の名号' };
const ledger = { cattle: [], calves: [calf] };

describe('schedule destination', () => {
  it('opens the verified animal treatment form, not a generic list, and keeps the plan reference', () => {
    const url = new URL(scheduleDestination({ id: 1, title: '去勢', targetNumber: '8765', targetName: '旧名号' }, ledger, '/'), 'http://localhost');
    expect(url.pathname).toBe('/treatments/new');
    expect(Object.fromEntries(url.searchParams)).toEqual({ calfId: '89', plannedScheduleId: '1', targetNumber: '8765', targetName: '現在の名号', recordType: '去勢', returnTo: '/' });
  });
  it('never guesses by name, duplicate tag or unsupported category; opens the exact saved schedule', () => {
    const plan = { id: 1, title: '去勢', targetName: '現在の名号' };
    expect(scheduleDestination(plan, ledger, '/alerts')).toBe('/schedules/1/edit?returnTo=%2Falerts');
    expect(scheduleDestination({ ...plan, targetNumber: '8765' }, { ...ledger, cattle: [{ id: 44, earTag: '8765' }] }, '/alerts')).toBe('/schedules/1/edit?returnTo=%2Falerts');
    expect(scheduleDestination({ ...plan, targetNumber: '8765', title: '去勢後の経過確認' }, ledger, '/alerts')).toBe('/schedules/1/edit?returnTo=%2Falerts');
  });
  it('opens vaccine registration, weaning, and individual breeding history appropriately', () => {
    const target = { id: 1, targetNumber: '8765' };
    expect(scheduleDestination({ ...target, title: 'ワクチン接種' }, ledger, '/alerts')).toContain('/vaccines/new?targetType=');
    expect(scheduleDestination({ ...target, title: '離乳' }, ledger, '/')).toBe('/calf-feeding-weaning/89/edit');
    expect(scheduleDestination({ id: 2, targetNumber: '1234', title: '妊娠鑑定' }, { ...ledger, cattle: [{ id: 55, earTag: '1234' }] }, '/')).toBe('/schedules/2/execute?returnTo=%2F');
  });
});

it('opens heat and calving registration with the verified target and source plan', () => {
  const ledger = { calves: [], cattle: [{id:55,earTag:'1234',name:'母牛'}] };
  for (const [title, path] of [['発情確認','/breedings/new'], ['分娩予定','/calvings/new']]) {
    const url = new URL(scheduleDestination({id: 12,title,targetNumber:'1234'}, ledger, '/alerts'), 'http://localhost');
    expect(url.pathname).toBe(path);
    expect(Object.fromEntries(url.searchParams)).toEqual({cattleId:'55',plannedScheduleId:'12',targetNumber:'1234',targetName:'母牛',returnTo:'/alerts'});
  }
});

it('routes the remaining manual plans to verified record selection',()=>{
 const ledger={calves:[calf],cattle:[{id:55,earTag:'1234',name:'母牛'}]};
 for(const title of ['種付','受精卵移植','妊娠鑑定']) expect(scheduleDestination({id:2,title,targetNumber:'1234'},ledger,'/alerts')).toBe('/schedules/2/execute?returnTo=%2Falerts');
 expect(scheduleDestination({id:3,title:'出荷',targetNumber:'8765'},ledger,'/')).toBe('/schedules/3/execute?returnTo=%2F');
});

it('opens independent hoof entry from a manual plan and a repeat procedure with original reference', () => {
  const plan = new URL(scheduleDestination({id:12,title:'削蹄',targetNumber:'8765'},ledger,'/alerts'),'http://localhost');
  expect(plan.pathname).toBe('/hoof-care/new');
  expect(plan.searchParams.get('calfId')).toBe('89');
  expect(plan.searchParams.get('plannedScheduleId')).toBe('12');
  const repeat = new URL(procedureCareDestination({id:'old-hoof',targetNumber:'8765',recordType:'削蹄'},ledger,'next',false,'/schedules'),'http://localhost');
  expect(repeat.pathname).toBe('/hoof-care/new');
  expect(repeat.searchParams.get('priorProcedureId')).toBe('old-hoof');
  expect(repeat.searchParams.get('returnTo')).toBe('/schedules');
  expect(procedureCareDestination({id:'old-hoof',targetNumber:'8765',recordType:'削蹄'},ledger,'health',false,'/alerts')).toBe('/treatments/old-hoof/edit?returnTo=%2Falerts');
});
