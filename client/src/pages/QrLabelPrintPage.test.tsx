import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QrLabelPrintPage } from './QrLabelPrintPage';
import { qrAnimalLabelTarget } from '../utils/qrLabelTarget';
import type { QrPenManagementSnapshot } from '../services/qrPenManagementApi';

const mocks=vi.hoisted(()=>({snapshot:vi.fn(),current:vi.fn(),fetch:vi.fn()}));
vi.mock('../services/qrPenManagementApi',()=>({getQrPenManagementSnapshot:mocks.snapshot,isQrPenSessionCurrent:mocks.current}));
const cow={id:77,syncId:'ear:9001',earTag:'9001',identificationNumber:'1234567890',name:'試験牛',birthday:'2020-01-01',sex:'雌'};
const pen={id:'11111111-1111-4111-8111-111111111111',name:'試験牛房',placementCount:0,unverifiedCount:0};
const snapshot: QrPenManagementSnapshot = {session:{userId:'owner',farmId:'farm',token:'auth',plan:'standard',role:'owner'},
  revision:0,pens:[pen],animals:[{...cow,kind:'cattle',id:'qra1_'+'a'.repeat(64),localId:77,canPlace:true,active:true,fromPenId:null}],excludedCount:0};
const token='fpqr1_'+'a'.repeat(43);
function api(issued:boolean) {
  mocks.fetch.mockImplementation(async (url:string) => {
    if (url.endsWith('/status')) return {ok:true,json:async()=>({issued})};
    if(url.endsWith('/batch-print')) return {ok:true,json:async()=>({labels:[{kind:'pen',recordId:pen.id,token}]})};
    return {ok:true,json:async()=>({token})};
  });
}
function open(target:unknown) {
  return render(<StrictMode><MemoryRouter initialEntries={[{pathname:'/qr-management/labels',state:{qrLabelTarget:target}}]}>
    <QrLabelPrintPage/>
  </MemoryRouter></StrictMode>);
}
beforeEach(()=>{vi.resetAllMocks();mocks.snapshot.mockResolvedValue(snapshot);mocks.current.mockReturnValue(true);vi.stubGlobal('fetch',mocks.fetch);});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

it('selects the chart animal directly and only issues after the explicit click',async()=>{
  api(false);
  open(qrAnimalLabelTarget('cattle',cow));
  const issue=await screen.findByRole('button',{name:'QRを発行する'});
  expect(screen.getByText(/耳標 9001\s+試験牛/)).toBeInTheDocument();
  expect(screen.queryByLabelText('QRの種類')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('発行対象')).not.toBeInTheDocument();
  expect(mocks.fetch.mock.calls.every(([url])=>String(url).endsWith('/status'))).toBe(true);
  fireEvent.click(issue);
  expect(await screen.findByRole('button',{name:'このラベルを印刷'})).toBeInTheDocument();
  expect(mocks.fetch.mock.calls.filter(([url])=>String(url).endsWith('/issue'))).toHaveLength(1);
  expect(mocks.fetch.mock.calls.some(([url])=>String(url).endsWith('/rotate'))).toBe(false);
});
it('preserves an issued pen label until an explicit separate confirmation',async()=>{
  api(true);
  open({kind:'pen',id:pen.id,name:pen.name});
  expect(await screen.findByRole('button',{name:'QRを再表示する'})).toBeInTheDocument();
  expect(screen.queryByRole('button',{name:'QRを発行する'})).not.toBeInTheDocument();
  const summary=screen.getByText('ラベルの紛失・交換時の操作');
  expect(summary.closest('details')).not.toHaveAttribute('open');
  fireEvent.click(summary);
  const rotate=screen.getByText('QRを再発行する');
  fireEvent.click(rotate);
  expect(await screen.findByRole('dialog')).toBeInTheDocument();
  expect(mocks.fetch.mock.calls.every(([url])=>String(url).endsWith('/status'))).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'キャンセル'}));
  await waitFor(()=>expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(mocks.fetch.mock.calls.every(([url])=>String(url).endsWith('/status'))).toBe(true);
});
it('does not select a reused local number with a different stable key',async()=>{
  api(false);
  open(qrAnimalLabelTarget('cattle',{...cow,syncId:'ear:9999'}));
  expect(await screen.findByText(/対象の台帳情報を安全に照合できません/)).toBeInTheDocument();
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(screen.queryByRole('button',{name:'QRを発行する'})).not.toBeInTheDocument();
});

it('reprints an already issued pen without rotation or revocation',async()=>{
  api(true);
  open({kind:'pen',id:pen.id,name:pen.name});
  fireEvent.click(await screen.findByRole('button',{name:'QRを再表示する'}));
  expect(await screen.findByRole('button',{name:'このラベルを印刷'})).toBeInTheDocument();
  const call=mocks.fetch.mock.calls.find(([url])=>String(url).endsWith('/batch-print'))!;
  expect(JSON.parse(call[1].body)).toEqual({mode:'print',subjects:[{kind:'pen',recordId:pen.id,issued:true}]});
  expect(mocks.fetch.mock.calls.some(([url])=>/rotate|revoke/.test(String(url)))).toBe(false);
});

it('opens the individual QR from a growing cattle chart without changing its kind',async()=>{
  mocks.snapshot.mockResolvedValue({...snapshot,animals:snapshot.animals.map(a=>({...a,stage:'育成牛'}))});
  api(false);
  open(qrAnimalLabelTarget('cattle',cow));
  expect(await screen.findByRole('button',{name:'QRを発行する'})).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'QRを発行する'}));
  expect(await screen.findByRole('button',{name:'このラベルを印刷'})).toBeInTheDocument();
  const call=mocks.fetch.mock.calls.find(([url])=>String(url).endsWith('/issue'))!;
  expect(JSON.parse(call[1].body)).toEqual({kind:'cattle',recordId:snapshot.animals[0].id});
});

it('offers a separate growing cattle choice in the single-label screen',async()=>{
  mocks.snapshot.mockResolvedValue({...snapshot,animals:snapshot.animals.map(a=>({...a,stage:'育成牛'}))});
  api(false);
  render(<StrictMode><MemoryRouter initialEntries={['/qr-management/labels']}><QrLabelPrintPage/></MemoryRouter></StrictMode>);
  const type=await screen.findByRole('combobox',{name:'QRの種類'});
  await waitFor(()=>expect(type).not.toHaveAttribute('aria-disabled','true'));
  fireEvent.mouseDown(type);
  fireEvent.click(await screen.findByRole('option',{name:'育成牛・個体QR'}));
  const subject=await screen.findByRole('combobox',{name:'発行対象'});
  await waitFor(()=>expect(subject).not.toHaveAttribute('aria-disabled','true'));
  fireEvent.mouseDown(subject);
  fireEvent.click(await screen.findByRole('option',{name:/耳標 9001\s+試験牛/}));
  expect(await screen.findByRole('button',{name:'QRを発行する'})).toBeInTheDocument();
});
