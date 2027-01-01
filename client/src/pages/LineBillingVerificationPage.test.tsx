import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen,fireEvent} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import LineBillingVerificationPage from './LineBillingVerificationPage';
const a=vi.hoisted(()=>({send:vi.fn(),verify:vi.fn(),start:vi.fn(),payment:vi.fn(),verifyPayment:vi.fn(),user:{loginMethod:'line',role:'owner',active:true}}));
vi.mock('../services/authClient',()=>({getStoredAuthUser:()=>a.user}));
vi.mock('../services/lineBillingVerificationApi',()=>({startLineBillingVerification:a.start,sendLineBillingEmail:a.send,verifyLineBillingEmail:a.verify,startLineTestPayment:a.payment,verifyLineTestPayment:a.verifyPayment}));
afterEach(()=>{cleanup();vi.clearAllMocks();a.user.loginMethod='line';});
it('progresses from successful callback to email code to confirmation, without a payment action',async()=>{
 a.send.mockResolvedValue(undefined);a.verify.mockResolvedValue({email:'fixture@example.test',testPaymentAvailable:false});
 render(<MemoryRouter initialEntries={['/account/line-billing?reauth=ok']}><LineBillingVerificationPage/></MemoryRouter>);
 fireEvent.change(screen.getByLabelText(/請求先メールアドレス/),{target:{value:'fixture@example.test'}});
 fireEvent.click(screen.getByRole('button',{name:'確認コードを送信'}));
 const code=await screen.findByLabelText(/確認コード/);
 expect(a.send).toHaveBeenCalledWith('fixture@example.test');
 fireEvent.change(code,{target:{value:'123456'}});fireEvent.click(screen.getByRole('button',{name:'確認する'}));
 expect(await screen.findByText(/請求先メールを確認しました/)).toBeTruthy();expect(a.verify).toHaveBeenCalledWith('123456');
});
it('mail failure retains entry step, never reports confirmation',async()=>{
 a.send.mockRejectedValue(new Error('確認処理を完了できません。'));
 render(<MemoryRouter initialEntries={['/account/line-billing?reauth=ok']}><LineBillingVerificationPage/></MemoryRouter>);
 fireEvent.change(screen.getByLabelText(/請求先メールアドレス/),{target:{value:'fixture@example.test'}});
 fireEvent.click(screen.getByRole('button',{name:'確認コードを送信'}));
 expect(await screen.findByText('確認処理を完了できません。')).toBeTruthy();
 expect(screen.queryByLabelText(/確認コード/)).toBeNull();expect(a.verify).not.toHaveBeenCalled();
});
it('requires LINE owner, including if callback query is manually supplied',()=>{
 a.user.loginMethod='email';
 render(<MemoryRouter initialEntries={['/account/line-billing?reauth=ok']}><LineBillingVerificationPage/></MemoryRouter>);
 expect(screen.getByText('LINEでログインし直してください。')).toBeTruthy();
 expect(screen.queryByLabelText(/請求先メールアドレス/)).toBeNull();
});

it('isolated bank simulation is shown only after confirmed server response; no real transfer instruction',async()=>{
 a.send.mockResolvedValue(undefined);a.verify.mockResolvedValue({email:'fixture@example.test',testPaymentAvailable:true});
 a.payment.mockResolvedValue({method:'bank',amount:33000});
 render(<MemoryRouter initialEntries={['/account/line-billing?reauth=ok']}><LineBillingVerificationPage/></MemoryRouter>);
 fireEvent.change(screen.getByLabelText(/請求先メールアドレス/),{target:{value:'fixture@example.test'}});
 fireEvent.click(screen.getByRole('button',{name:'確認コードを送信'}));
 const code=await screen.findByLabelText(/確認コード/);
 fireEvent.change(code,{target:{value:'123456'}});fireEvent.click(screen.getByRole('button',{name:'確認する'}));
 fireEvent.click(await screen.findByRole('button',{name:'銀行振込を試験する'}));
 expect(await screen.findByText(/振込は不要です/)).toBeTruthy();
 expect(a.payment).toHaveBeenCalledWith({method:'bank',plan:'standard'});
});
it('return URL does not claim success until provider result is confirmed',async()=>{
 a.verifyPayment.mockResolvedValue(2750);
 render(<MemoryRouter initialEntries={['/account/line-billing?payment=test-return&session_id=cs_test_fixture']}><LineBillingVerificationPage/></MemoryRouter>);
 expect(screen.queryByText(/Stripeの試験支払を確認しました/)).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'試験決済の結果を確認する'}));
 expect(await screen.findByText(/Stripeの試験支払を確認しました/)).toBeTruthy();
});
