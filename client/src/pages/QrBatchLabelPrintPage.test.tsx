import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QrLabelPrintPage } from './QrLabelPrintPage';
import type { QrPenManagementSnapshot, QrPlacementCandidate } from '../services/qrPenManagementApi';

const mocks=vi.hoisted(()=>({snapshot:vi.fn(),current:vi.fn(),fetch:vi.fn(),print:vi.fn()}));
vi.mock('../services/qrPenManagementApi',()=>({getQrPenManagementSnapshot:mocks.snapshot,isQrPenSessionCurrent:mocks.current}));
const pen={id:'11111111-1111-4111-8111-111111111111',name:'第1牛房',placementCount:0,unverifiedCount:0};
const animals:QrPlacementCandidate[]=Array.from({length:7},(_,i)=>({
  kind:i===6?'calf':'cattle',id:'qra1_'+String(i+1).repeat(64),localId:i+1,syncId:'ear:'+String(9000+i),
  earTag:String(9000+i),name:'試験牛'+String(i+1),identificationNumber:'123456789'+i,birthday:'2020-01-01',
  sex:'雌',active:true,canPlace:true,fromPenId:null,
}));
const snapshot:QrPenManagementSnapshot={session:{userId:'owner',farmId:'farm',token:'auth',plan:'standard',role:'owner'},
  revision:0,pens:[pen],animals,excludedCount:0};
beforeEach(()=>{
  vi.resetAllMocks();mocks.snapshot.mockResolvedValue(snapshot);mocks.current.mockReturnValue(true);
  vi.stubGlobal('fetch',mocks.fetch);vi.spyOn(window,'print').mockImplementation(mocks.print);
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();});
function open(){return render(<StrictMode><MemoryRouter initialEntries={['/qr-management/labels?batch=1']}><QrLabelPrintPage/></MemoryRouter></StrictMode>);}
function token(i:number){return 'fpqr1_'+String.fromCharCode(97+i).repeat(43);}
it('selects only new labels with the unissued checkbox, issues one batch, and prints six labels per A4 page plus remainder',async()=>{
  mocks.fetch.mockImplementation(async (url:string,options:RequestInit)=>{
    if(url.endsWith('/print-state'))return {ok:true,json:async()=>({subjects:[{kind:'pen',recordId:pen.id}],revision:'f'.repeat(64)})};
    const body=JSON.parse(String(options.body)) as {subjects:Array<{kind:string;recordId:string}>};
    return {ok:true,json:async()=>({labels:body.subjects.map((s,i)=>({...s,token:token(i)}))})};
  });
  open();
  const all=await screen.findByRole('checkbox',{name:'未発行をすべて選ぶ'});
  expect(screen.getByRole('checkbox',{name:'第1牛房'})).toBeEnabled();
  fireEvent.click(all);
  expect(screen.getByText(/選択 7件\s*／\s*A4 2枚/)).toBeInTheDocument();
  expect(mocks.fetch.mock.calls.every(([url])=>String(url).endsWith('/print-state'))).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'7件のQRを発行する'}));
  const dialog=await screen.findByRole('dialog');
  expect(mocks.fetch.mock.calls.every(([url])=>String(url).endsWith('/print-state'))).toBe(true);
  fireEvent.click(within(dialog).getByRole('button',{name:'発行する'}));
  const print=await screen.findByRole('button',{name:'まとめて印刷する'});
  const sheets=screen.getAllByTestId('qr-batch-sheet');
  expect(sheets).toHaveLength(2);
  expect(within(sheets[0]).getAllByRole('img')).toHaveLength(6);
  expect(within(sheets[1]).getAllByRole('img')).toHaveLength(1);
  const batches=mocks.fetch.mock.calls.filter(([url])=>String(url).endsWith('/batch-issue'));
  expect(batches).toHaveLength(1);
  const issued=JSON.parse(String(batches[0][1].body)).subjects;
  expect(issued).toHaveLength(7);
  expect(issued.every((s:{kind:string})=>s.kind!=='pen')).toBe(true);
  expect(mocks.fetch.mock.calls.some(([url])=>/rotate|revoke/.test(String(url)))).toBe(false);
  fireEvent.click(print);
  expect(mocks.print).toHaveBeenCalledTimes(1);
});
it('stops the entire batch if a selected local identity is no longer verified',async()=>{
  mocks.fetch.mockResolvedValue({ok:true,json:async()=>({subjects:[],revision:'f'.repeat(64)})});
  open();
  const all=await screen.findByRole('checkbox',{name:'未発行をすべて選ぶ'});
  fireEvent.click(all);
  mocks.snapshot.mockResolvedValue({...snapshot,animals:animals.map((a,i)=>i===0?{...a,localId:999}:a)});
  fireEvent.click(screen.getByRole('button',{name:'8件のQRを発行する'}));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button',{name:'発行する'}));
  expect(await screen.findByText(/台帳または牛房の情報が変わりました/)).toBeInTheDocument();
  expect(mocks.fetch.mock.calls.every(([url])=>String(url).endsWith('/print-state'))).toBe(true);
  expect(screen.queryByRole('button',{name:'まとめて印刷する'})).not.toBeInTheDocument();
});
it('does not permit a new issue after a server conflict without refreshing',async()=>{
  mocks.fetch.mockImplementation(async (url:string)=>url.endsWith('/print-state')?
    {ok:true,json:async()=>({subjects:[],revision:'f'.repeat(64)})}:{ok:false,status:409});
  open();
  fireEvent.click(await screen.findByRole('checkbox',{name:'未発行をすべて選ぶ'}));
  fireEvent.click(screen.getByRole('button',{name:'8件のQRを発行する'}));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button',{name:'発行する'}));
  expect(await screen.findByText(/今回の操作は行っていません/)).toBeInTheDocument();
  expect(await screen.findByRole('button',{name:'8件のQRを発行する'})).toBeDisabled();
  expect(screen.queryByRole('button',{name:'まとめて印刷する'})).not.toBeInTheDocument();
});

it('allows a mixed selection and preserves issued codes in normal printing',async()=>{
  mocks.fetch.mockImplementation(async (url:string,options:RequestInit)=>{
    if(url.endsWith('/print-state'))return {ok:true,json:async()=>({subjects:[{kind:'pen',recordId:pen.id}],revision:'f'.repeat(64)})};
    const body=JSON.parse(String(options.body)) as {subjects:Array<{kind:string;recordId:string;issued:boolean}>;mode:string};
    expect(body.mode).toBe('print');
    expect(body.subjects.filter(s=>s.issued)).toEqual([{kind:'pen',recordId:pen.id,issued:true}]);
    return {ok:true,json:async()=>({labels:body.subjects.map((s,i)=>({...s,token:token(i)}))})};
  });
  open();
  fireEvent.click(await screen.findByRole('checkbox',{name:'すべて選ぶ'}));
  fireEvent.click(screen.getByRole('button',{name:'8件のQRを表示する'}));
  const dialog=await screen.findByRole('dialog');
  expect(within(dialog).getByText(/古いQRを無効にせず/)).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button',{name:'表示する'}));
  expect(await screen.findByRole('button',{name:'まとめて印刷する'})).toBeInTheDocument();
  expect(mocks.fetch.mock.calls.filter(([url])=>String(url).endsWith('/batch-print'))).toHaveLength(1);
  expect(screen.getAllByTestId('qr-batch-sheet')).toHaveLength(2);
});
it('requires confirmation and a current revision for explicit batch rotation',async()=>{
  mocks.fetch.mockImplementation(async (url:string,options:RequestInit)=>{
    if(url.endsWith('/print-state'))return {ok:true,json:async()=>({subjects:[{kind:'pen',recordId:pen.id}],revision:'f'.repeat(64)})};
    const body=JSON.parse(String(options.body));
    expect(body).toEqual({subjects:[{kind:'pen',recordId:pen.id,issued:true}],mode:'rotate',revision:'f'.repeat(64)});
    return {ok:true,json:async()=>({labels:[{kind:'pen',recordId:pen.id,token:token(1)}]})};
  });
  open();
  fireEvent.click(await screen.findByRole('checkbox',{name:'第1牛房'}));
  fireEvent.click(screen.getByText('紛失・交換のための再発行'));
  fireEvent.click(screen.getByText('選択したQRを再発行する'));
  const dialog=await screen.findByRole('dialog');
  expect(within(dialog).getByText(/古いQRはすべて読み取れなくなります/)).toBeInTheDocument();
  expect(mocks.fetch.mock.calls.every(([url])=>String(url).endsWith('/print-state'))).toBe(true);
  fireEvent.click(within(dialog).getByRole('button',{name:'再発行する'}));
  expect(await screen.findByRole('button',{name:'まとめて印刷する'})).toBeInTheDocument();
  expect(mocks.fetch.mock.calls.filter(([url])=>String(url).endsWith('/batch-print'))).toHaveLength(1);
});

it('selects growing cattle independently while preserving the existing cattle QR reference',async()=>{
  const grown={...animals[0],stage:'育成牛' as const};
  mocks.snapshot.mockResolvedValue({...snapshot,animals:[grown,...animals.slice(1)],unavailableGrowingCount:1});
  mocks.fetch.mockImplementation(async (url:string,options:RequestInit)=>{
    if(url.endsWith('/print-state'))return {ok:true,json:async()=>({subjects:[{kind:'cattle',recordId:grown.id}],revision:'f'.repeat(64)})};
    expect(JSON.parse(String(options.body)).subjects).toEqual([{kind:'cattle',recordId:grown.id,issued:true}]);
    return {ok:true,json:async()=>({labels:[{kind:'cattle',recordId:grown.id,token:token(0)}]})};
  });
  open();
  expect(await screen.findByText('育成牛台帳（1件）')).toBeInTheDocument();
  expect(screen.getByText('繁殖牛台帳（5件）')).toBeInTheDocument();
  expect(screen.getByText(/端末の育成牛のうち1件/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox',{name:'育成牛台帳をすべて選ぶ'}));
  fireEvent.click(screen.getByRole('button',{name:'1件のQRを表示する'}));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button',{name:'表示する'}));
  expect(await screen.findByRole('button',{name:'まとめて印刷する'})).toBeInTheDocument();
  expect(mocks.fetch.mock.calls.filter(([url])=>String(url).endsWith('/batch-print'))).toHaveLength(1);
});
