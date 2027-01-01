import {afterEach,expect,it,vi} from 'vitest';
import {startLineBillingVerification,sendLineBillingEmail,verifyLineBillingEmail,revokeLineBillingBeforeLogout,startLineTestPayment,verifyLineTestPayment} from './lineBillingVerificationApi';
const state=vi.hoisted(()=>({token:'fixture-a',user:{id:'a',farmId:'f',loginMethod:'line',role:'owner',active:true}}));
vi.mock('./authClient',()=>({getAuthToken:()=>state.token,getStoredAuthUser:()=>state.user}));
afterEach(()=>{vi.unstubAllGlobals();state.token='fixture-a';state.user.loginMethod='line';});
it('only redirects to the dedicated LINE authorization origin',async()=>{
 vi.stubGlobal('fetch',vi.fn().mockResolvedValue(Response.json({authorizationUrl:'https://evil.example/oauth2/v2.1/authorize?response_type=code'})));
 await expect(startLineBillingVerification()).rejects.toThrow('本人確認先');
 vi.stubGlobal('fetch',vi.fn().mockResolvedValue(Response.json({authorizationUrl:'https://access.line.me/oauth2/v2.1/authorize?response_type=code'})));
 expect(await startLineBillingVerification()).toContain('access.line.me');
});
it('ignores an acknowledged response after the user changes session',async()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>{state.token='fixture-b';return Response.json({sent:true});}));
 await expect(sendLineBillingEmail('fixture@example.test')).rejects.toThrow('ログイン情報が変わりました');
});
it('email/code requests and logout require explicit same-origin bearer and acknowledgements',async()=>{
 const request=vi.fn().mockResolvedValueOnce(Response.json({sent:true})).mockResolvedValueOnce(Response.json({verified:true,email:'fixture@example.test',verifiedAt:Date.now()})).mockResolvedValueOnce(Response.json({revoked:true}));
 vi.stubGlobal('fetch',request);
 await sendLineBillingEmail('fixture@example.test');
 expect(await verifyLineBillingEmail('123456')).toEqual({email:'fixture@example.test',testPaymentAvailable:false});
 expect(await revokeLineBillingBeforeLogout()).toBe(true);
 expect(request.mock.calls.map(x=>x[0])).toEqual(['/api/auth/line/billing/email/start','/api/auth/line/billing/email/confirm','/api/auth/line/billing/logout']);
 expect(request.mock.calls[0][1]).toMatchObject({credentials:'same-origin',headers:{Authorization:'Bearer fixture-a'}});
});
it('ordinary email login may not initiate LINE billing requests',async()=>{
 state.user.loginMethod='email';const request=vi.fn();vi.stubGlobal('fetch',request);
 await expect(startLineBillingVerification()).rejects.toThrow('LINEでログイン');
 expect(request).not.toHaveBeenCalled();
});

it('rejects a live or unrelated checkout redirect, and verifies only test session IDs',async()=>{
 const request=vi.fn().mockResolvedValueOnce(Response.json({method:'card',testOnly:true,amount:2750,checkoutUrl:'https://checkout.stripe.com/c/pay/cs_live_fixture'}))
  .mockResolvedValueOnce(Response.json({testOnly:true,verified:true,amount:2750}));
 vi.stubGlobal('fetch',request);
 await expect(startLineTestPayment({method:'card',plan:'standard'})).rejects.toThrow('試験決済先');
 await expect(verifyLineTestPayment('cs_live_fixture')).rejects.toThrow();
 expect(await verifyLineTestPayment('cs_test_fixture')).toBe(2750);
 expect(request).toHaveBeenCalledTimes(2);
});
