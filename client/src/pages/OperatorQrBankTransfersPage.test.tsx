// @vitest-environment jsdom
import React from 'react';
import { render,screen,cleanup,fireEvent,waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach,beforeEach,describe,it,expect,vi } from 'vitest';
import { OperatorQrBankTransfersPage } from './OperatorQrBankTransfersPage';
import * as api from '../services/qrContractApi';
vi.mock('../services/qrContractApi',()=>({
 captureQrContractSession:vi.fn(),isQrContractSessionCurrent:vi.fn(),
 getQrOperatorBankApplications:vi.fn(),confirmQrOperatorBankReceipt:vi.fn(),
}));
const session={token:'fixture',farmId:'operator-farm',userId:'operator'};
const pending:api.QrOperatorBankApplication={id:'app-a',farmId:'farm-a',farmName:'試験農場',name:'代表者',
 email:'farmer@example.invalid',amountJpy:9680,billing:'yearly',status:'pending_payment',
 createdAt:'2026-12-20T00:00:00Z',dueAt:'2026-12-27T14:59:59Z'};
const active:api.QrOperatorBankApplication={...pending,status:'active',confirmedAt:'2026-12-21T00:00:00Z',expiresAt:'2027-12-21T00:00:00Z'};
const mount=()=>render(<MemoryRouter><OperatorQrBankTransfersPage/></MemoryRouter>);
beforeEach(()=>{
 vi.resetAllMocks();
 vi.mocked(api.captureQrContractSession).mockReturnValue(session);
 vi.mocked(api.isQrContractSessionCurrent).mockReturnValue(true);
 vi.mocked(api.getQrOperatorBankApplications).mockResolvedValue([pending]);
});
afterEach(cleanup);
describe('operator QR bank receipts',()=>{
 it('shows only pending rows initially, requires actual amount and explicit verified receipt, then reloads',async()=>{
  vi.mocked(api.confirmQrOperatorBankReceipt).mockResolvedValue({application:active,alreadyActive:false});
  mount();
  fireEvent.click(await screen.findByRole('button',{name:'入金確認'}));
  const confirm=await screen.findByRole('button',{name:'入金確認・1年間有効化'});
  expect((confirm as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('実際の入金額（円）'),{target:{value:'9679'}});
  fireEvent.click(screen.getByLabelText('振込名義・対象の申込み・入金額を照合しました'));
  expect((confirm as HTMLButtonElement).disabled).toBe(true);
  expect(api.confirmQrOperatorBankReceipt).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('実際の入金額（円）'),{target:{value:'9680'}});
  expect((confirm as HTMLButtonElement).disabled).toBe(false);
  vi.mocked(api.getQrOperatorBankApplications).mockResolvedValue([active]);
  fireEvent.click(confirm);
  await waitFor(()=>expect(api.confirmQrOperatorBankReceipt).toHaveBeenCalledWith(session,pending,9680));
  await screen.findByText('試験農場のQR管理を有効にしました。利用期限：2027年12月21日');
  expect(screen.queryByRole('button',{name:'入金確認'})).toBeNull();
  fireEvent.click(await screen.findByRole('button',{name:'すべて（1件）'}));
  await screen.findByText('契約中');expect(screen.queryByRole('button',{name:'入金確認'})).toBeNull();
 });
 it('never displays a successful receipt without a server acknowledgement',async()=>{
  vi.mocked(api.confirmQrOperatorBankReceipt).mockRejectedValue(Error('結果が不明です。'));
  mount();
  fireEvent.click(await screen.findByRole('button',{name:'入金確認'}));
  fireEvent.change(screen.getByLabelText('実際の入金額（円）'),{target:{value:'9680'}});
  fireEvent.click(screen.getByLabelText('振込名義・対象の申込み・入金額を照合しました'));
  fireEvent.click(screen.getByRole('button',{name:'入金確認・1年間有効化'}));
  await screen.findByText('結果が不明です。');
  expect(screen.queryByText(/QR管理を有効にしました/)).toBeNull();
  expect(api.getQrOperatorBankApplications).toHaveBeenCalledTimes(2);
 });
 it('does not show customer information or controls when the operator API denies authorization',async()=>{
  vi.mocked(api.getQrOperatorBankApplications).mockRejectedValue(Error('このページを利用する権限がありません'));
  mount();
  await screen.findByText('このページを利用する権限がありません');
  expect(screen.queryByText('試験農場')).toBeNull();
  expect(screen.queryByRole('button',{name:'入金確認'})).toBeNull();
 });
 it('closes the receipt dialog when the session changes',async()=>{
  mount();
  fireEvent.click(await screen.findByRole('button',{name:'入金確認'}));
  vi.mocked(api.isQrContractSessionCurrent).mockReturnValue(false);
  fireEvent(window,new Event('storage'));
  await screen.findByText('ログインが変わりました。画面を開き直してください。');
  expect(screen.queryByText('試験農場')).toBeNull();
  expect(api.confirmQrOperatorBankReceipt).not.toHaveBeenCalled();
 });
});
