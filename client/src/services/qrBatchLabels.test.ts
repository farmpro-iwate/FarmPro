import { expect, it } from 'vitest';
import { qrBatchPages, qrBatchSubjects } from './qrBatchLabels';
import type { QrPenManagementSnapshot } from './qrPenManagementApi';
const session={userId:'a',farmId:'f',token:'t',plan:'pro' as const,role:'owner' as const};
it('groups one through six labels per page without creating a blank final page',()=>{
  expect(qrBatchPages([])).toEqual([]);
  expect(qrBatchPages(Array.from({length:6},(_,i)=>i)).map(p=>p.length)).toEqual([6]);
  expect(qrBatchPages(Array.from({length:7},(_,i)=>i)).map(p=>p.length)).toEqual([6,1]);
  expect(qrBatchPages(Array.from({length:12},(_,i)=>i)).map(p=>p.length)).toEqual([6,6]);
  expect(qrBatchPages(Array.from({length:30},(_,i)=>i)).map(p=>p.length)).toEqual([6,6,6,6,6]);
});
it('excludes unconfirmed and terminal animals from selection',()=>{
  const animal={kind:'cattle' as const,id:'qra1_'+'a'.repeat(64),localId:1,syncId:'ear:1111',
    earTag:'1111',identificationNumber:'1234567890',name:'試験牛',birthday:'2020-01-01',sex:'雌',active:true,canPlace:true,fromPenId:null};
  const view:QrPenManagementSnapshot={session,revision:1,pens:[],animals:[animal,{...animal,id:'qra1_'+'b'.repeat(64),canPlace:false}],excludedCount:1};
  const subjects=qrBatchSubjects(view);
  expect(subjects).toHaveLength(1);
  expect(subjects[0].label).toContain('1111');
  expect(subjects[0].label).toContain('試験牛');
});

it('groups growing cattle separately without changing its cattle QR identity',()=>{
  const animal={kind:'cattle' as const,id:'qra1_'+'a'.repeat(64),localId:1,syncId:'ear:1111',
    earTag:'1111',identificationNumber:'1234567890',name:'試験牛',birthday:'2020-01-01',sex:'雌',active:true,canPlace:true,fromPenId:null};
  const view:QrPenManagementSnapshot={session,revision:1,pens:[],animals:[animal,{...animal,id:'qra1_'+'b'.repeat(64),localId:2,stage:'育成牛'}],excludedCount:0};
  const subjects=qrBatchSubjects(view);
  expect(subjects.map(s=>s.group)).toEqual(['cattle','growing']);
  expect(subjects[1]).toMatchObject({kind:'cattle',recordId:'qra1_'+'b'.repeat(64)});
});
