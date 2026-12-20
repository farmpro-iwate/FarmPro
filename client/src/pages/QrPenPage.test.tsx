import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QrPenPage } from './QrPenPage';
import type { AuthUser } from '../services/authClient';

const mocks=vi.hoisted(()=>({auth:vi.fn(),token:vi.fn(),records:vi.fn()}));
vi.mock('../services/authClient',()=>({getStoredAuthUser:mocks.auth,getAuthToken:mocks.token}));
vi.mock('../storage/repository',()=>({getAllRecords:mocks.records}));

const destination='11111111-1111-4111-8111-111111111111';
const source='22222222-2222-4222-8222-222222222222';
const owner:AuthUser={id:'owner',farmId:'test-farm',farmName:'試験農場',name:'試験利用者',role:'owner',active:true,plan:'standard'};
const rows=[
  {id:'qra1_'+'a'.repeat(64),kind:'cattle' as const,syncId:'ear:9001',earTag:'9001',name:'在房牛',birthday:'2020-01-01',sex:'雌',identificationNumber:'1234567890',active:true,fromPenId:destination},
  {id:'qra1_'+'b'.repeat(64),kind:'cattle' as const,syncId:'ear:9002',earTag:'9002',name:'試験育成牛',birthday:'2026-01-01',sex:'雌',identificationNumber:'1234567891',active:true,fromPenId:source},
  {id:'qra1_'+'c'.repeat(64),kind:'cattle' as const,syncId:'ear:9003',earTag:'9003',name:'未配置牛',birthday:'2022-01-01',sex:'雌',identificationNumber:'1234567892',active:true,fromPenId:null},
  {id:'qra1_'+'d'.repeat(64),kind:'cattle' as const,syncId:'ear:9004',earTag:'9004',name:'対象外牛',birthday:'2018-01-01',sex:'雌',identificationNumber:'1234567893',active:false,fromPenId:source},
];
const device=rows.map((r,i)=>({id:77+i,syncId:r.syncId,earTag:r.earTag,name:r.name,birthday:r.birthday,sex:r.sex,identificationNumber:r.identificationNumber,stage:i===1?'育成牛':'繁殖牛'}));
const pens=[{id:destination,name:'第1牛房',placementCount:1,unverifiedCount:0},{id:source,name:'第2牛房',placementCount:2,unverifiedCount:0}];
let moved=false,conflict=false;
const posts:unknown[]=[];
const response=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
const fetchMock=vi.fn(async(url:RequestInfo|URL,init?:RequestInit)=>{
  const path=String(url);
  if(path.endsWith('/management'))return response({revision:5,pens,animals:rows,excludedCount:0});
  if(path.endsWith('/move-animal')){
    posts.push(JSON.parse(String(init?.body)));
    if(conflict)return response({message:'conflict'},409);
    moved=true;
    return response({revision:6});
  }
  if(path.endsWith('/pens/'+destination+'/animals')){
    return response({pen:{id:destination,name:'第1牛房'},animals:moved?[rows[0],rows[1]]:[rows[0]],revision:moved?6:5,unavailableCount:0});
  }
  return response({},404);
});
beforeEach(()=>{
  vi.clearAllMocks(); moved=false;conflict=false;posts.length=0;
  mocks.auth.mockReturnValue(owner);mocks.token.mockReturnValue('fixture-token');
  mocks.records.mockImplementation(async(store:string)=>store==='cattle'?device:[]);
  vi.stubGlobal('fetch',fetchMock);
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
function Activity() {const location=useLocation();return <div>個体活動：{location.pathname}{location.search}</div>;}
function open(){
  return render(<MemoryRouter initialEntries={['/qr-management/pens/'+destination]}><Routes>
    <Route path="/qr-management/pens/:penId" element={<QrPenPage/>}/>
    <Route path="/cattle/:id" element={<Activity/>}/>
  </Routes></MemoryRouter>);
}
async function moveDialog(){
  await screen.findByText('第1牛房 の牛一覧');
  fireEvent.click(screen.getByRole('button',{name:'この牛房へ配置・移動'}));
  const dialog=await screen.findByRole('dialog');
  await within(dialog).findByRole('radio',{name:/9002.*試験育成牛/});
  return dialog;
}
async function review(dialog:HTMLElement){
  fireEvent.change(within(dialog).getByLabelText('耳標番号・名号で検索'),{target:{value:'９００２'}});
  fireEvent.click(within(dialog).getByRole('radio',{name:/9002.*試験育成牛/}));
  fireEvent.click(within(dialog).getByRole('button',{name:'移動内容を確認'}));
  expect(within(dialog).getByText('現在：第2牛房')).toBeInTheDocument();
  expect(within(dialog).getByText('変更後：第1牛房')).toBeInTheDocument();
}
describe('scanned pen quick placement and movement',()=>{
  it('does not fetch all farm candidates or save before the owner opens the movement dialog',async()=>{
    open();await screen.findByText('第1牛房 の牛一覧');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(posts).toHaveLength(0);
    const dialog=await moveDialog();
    expect(within(dialog).queryByRole('radio',{name:/在房牛/})).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('radio',{name:/対象外牛/})).not.toBeInTheDocument();
    expect(within(dialog).getByRole('radio',{name:/未配置牛/})).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button',{name:'取り消し'}));
    expect(posts).toHaveLength(0);
  });
  it('fixes the destination to the scanned pen, reviews identity and source, saves once, and reloads members',async()=>{
    open();const dialog=await moveDialog();
    await review(dialog);expect(posts).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button',{name:'確認して移動'}));
    expect(await screen.findByText('牛房の配置を保存しました。')).toBeInTheDocument();
    expect(await screen.findByRole('button',{name:/9002.*試験育成牛.*カルテを開く/})).toBeInTheDocument();
    expect(posts).toEqual([{
      animal:{kind:'cattle',recordId:rows[1].id},
      expectedIdentity:{earTag:rows[1].earTag,identificationNumber:rows[1].identificationNumber,name:rows[1].name,birthday:rows[1].birthday,sex:rows[1].sex},
      expectedRevision:5,expectedFromPenId:source,toPenId:destination,
    }]);
  });
  it('does not retry a conflicting move without a new snapshot and review',async()=>{
    conflict=true;open();const dialog=await moveDialog();await review(dialog);
    fireEvent.click(within(dialog).getByRole('button',{name:'確認して移動'}));
    expect(await within(dialog).findByText(/牛房・個体情報が変更されました/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('button',{name:'確認して移動'})).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button',{name:'最新の個体一覧を確認する'})).toBeInTheDocument();
    expect(posts).toHaveLength(1);
  });
  it('blocks a different farm session before a confirmed save',async()=>{
    open();const dialog=await moveDialog();await review(dialog);
    mocks.auth.mockReturnValue({...owner,farmId:'other-farm'});mocks.token.mockReturnValue('different-token');
    fireEvent.click(within(dialog).getByRole('button',{name:'確認して移動'}));
    expect(posts).toHaveLength(0);
    fireEvent(window,new Event('storage'));
    expect(await screen.findByText(/ログイン先の農場が変わりました。画面を開き直してください。/)).toBeInTheDocument();
  });
  it('hides movement for non-owners and keeps the existing activity route',async()=>{
    mocks.auth.mockReturnValue({...owner,role:'member'});
    open();await screen.findByText('第1牛房 の牛一覧');
    expect(screen.queryByRole('button',{name:'この牛房へ配置・移動'})).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:/9001.*在房牛.*活動を登録/}));
    expect(await screen.findByText('個体活動：/cattle/77?qrAction=record')).toBeInTheDocument();
    expect(posts).toHaveLength(0);
  });
});
