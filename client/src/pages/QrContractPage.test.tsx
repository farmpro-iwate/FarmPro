// @vitest-environment jsdom
import React from 'react';
import { render,screen,cleanup,fireEvent,waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { QrContractPage } from './QrContractPage';
import * as api from '../services/qrContractApi';
vi.mock('../services/qrContractApi',()=>({
 captureQrContractSession:vi.fn(),isQrContractSessionCurrent:vi.fn(),
 getQrContractOverview:vi.fn(),startQrTestCard:vi.fn(),openQrTestPortal:vi.fn(),startQrLiveCard:vi.fn(),openQrLivePortal:vi.fn(),applyQrBank:vi.fn(),cancelQrBank:vi.fn(),
}));
const session={token:'fixture',userId:'user',farmId:'farm'};
const base:api.QrContractOverview={visible:true,testMode:false,status:'none',access:false,payment:null,expiresAt:null,dueAt:null,
 endsAtPeriodEnd:false,applicationId:null,canStartCard:false,canApplyBank:false,canCancelBank:false,amounts:{monthly:880,yearly:9680}};
function mount(value:Partial<api.QrContractOverview>={},path='/qr-contract'){
 vi.mocked(api.getQrContractOverview).mockResolvedValue({...base,...value});
 return render(<MemoryRouter initialEntries={[path]}><QrContractPage/></MemoryRouter>);
}
beforeEach(()=>{
 vi.clearAllMocks();
 vi.mocked(api.captureQrContractSession).mockReturnValue(session);
 vi.mocked(api.isQrContractSessionCurrent).mockReturnValue(true);
});
afterEach(cleanup);
describe('QR contract page',()=>{
 it('does not grant access or initiate checkout merely on the payment return URL',async()=>{
  mount({},'/qr-contract?checkout=returned');
  await screen.findByText('未契約');
  expect(screen.queryByText('QR管理を開く')).toBeNull();
  expect(screen.queryByText('カードで申し込む（試験）')).toBeNull();
  expect(screen.queryByText('銀行振込で申し込む')).toBeNull();
  expect(api.startQrTestCard).not.toHaveBeenCalled();
  expect(api.applyQrBank).not.toHaveBeenCalled();
 });
 it('shows verified usage and term, without a new application button',async()=>{
  mount({status:'active',access:true,payment:'card',expiresAt:'2027-01-20T00:00:00Z',endsAtPeriodEnd:true});
  expect(await screen.findByText('利用中')).toBeTruthy();
  expect(screen.getByText('QR管理を開く')).toBeTruthy();
  expect(screen.getByText('利用終了日：2027年1月20日')).toBeTruthy();
  expect(screen.queryByText('カードで申し込む（試験）')).toBeNull();
 });
 it('requires confirmation before an enabled bank application',async()=>{
  mount({canApplyBank:true});
  fireEvent.click(await screen.findByText('銀行振込で申し込む'));
  expect(api.applyQrBank).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByText('確認して進む'));
  await waitFor(()=>expect(api.applyQrBank).toHaveBeenCalledWith(session));
 });
 it('test checkout requires an explicit confirmation and uses the bound account',async()=>{
  mount({testMode:true,canStartCard:true});
  fireEvent.click(await screen.findByText('カードで申し込む（試験）'));
  expect(api.startQrTestCard).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByText('確認して進む'));
  await waitFor(()=>expect(api.startQrTestCard).toHaveBeenCalledWith(session));
 });
 it('live checkout requires confirmation and cannot call the test endpoint',async()=>{
  mount({canStartCard:true});
  fireEvent.click(await screen.findByText('カードで申し込む'));
  expect(api.startQrLiveCard).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByText('確認して進む'));
  await waitFor(()=>expect(api.startQrLiveCard).toHaveBeenCalledWith(session));
  expect(api.startQrTestCard).not.toHaveBeenCalled();
 });
 it('live portal requires confirmation and cannot call the test endpoint',async()=>{
  mount({status:'active',access:true,payment:'card',canManageCard:true});
  fireEvent.click(await screen.findByText('カード変更・解約'));
  expect(api.openQrLivePortal).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByText('確認して進む'));
  await waitFor(()=>expect(api.openQrLivePortal).toHaveBeenCalledWith(session));
  expect(api.openQrTestPortal).not.toHaveBeenCalled();
 });
 it('shows bank details only for the received pending guide; does not enable access',async()=>{
  mount({payment:'bank',status:'pending_payment',dueAt:'2026-12-27T14:59:59Z',applicationId:'app-a',bankGuide:{
    bankName:'試験銀行',branchName:'試験支店',accountType:'普通',accountNumber:'0000000',accountHolder:'試験口座',
    amountJpy:9680,dueAt:'2026-12-27T14:59:59Z',reference:'app-a'
  }});
  await screen.findByText('お振込先（QR管理年払い）');
  expect(screen.getByText('銀行名：試験銀行')).toBeTruthy();
  expect(screen.queryByText('QR管理を開く')).toBeNull();
 });
 it('opens only the test QR portal after explicit owner confirmation',async()=>{
  mount({testMode:true,status:'active',access:true,payment:'card',canManageCard:true});
  fireEvent.click(await screen.findByText('カード変更・解約（試験）'));
  expect(api.openQrTestPortal).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByText('確認して進む'));
  await waitFor(()=>expect(api.openQrTestPortal).toHaveBeenCalledWith(session));
  expect(api.startQrTestCard).not.toHaveBeenCalled();
 });
 it('does not grant access or submit any payment on portal return',async()=>{
  mount({testMode:true,payment:'card',status:'review',canManageCard:true,canStartCard:true},'/qr-contract?portal=returned');
  expect(await screen.findByText('支払方法を確認（試験）')).toBeTruthy();
  expect(screen.queryByText('QR管理を開く')).toBeNull();
  expect(screen.queryByText('前回契約を確認して再申込み')).toBeNull();
  expect(api.openQrTestPortal).not.toHaveBeenCalled();
  expect(api.startQrTestCard).not.toHaveBeenCalled();
 });
 it('does not show prices or submit actions to ineligible accounts',async()=>{
  mount({visible:false});
  await screen.findByText('現在、このアカウントからQR管理を申し込むことはできません。');
  expect(screen.queryByText('カード月払い　880円（税込）/月')).toBeNull();
 });
});
