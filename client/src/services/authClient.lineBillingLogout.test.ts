import {afterEach,beforeEach,it,expect,vi} from 'vitest';
import {logout,getAuthToken} from './authClient';
vi.mock('./pushSubscriptionLifecycle',()=>({stopDevicePushSubscription:vi.fn(async()=>({stopped:true}))}));
const user={id:'fixture',farmId:'farm',name:'fixture',farmName:'farm',loginMethod:'line',role:'owner',active:true,plan:'free'};
beforeEach(()=>{localStorage.clear();localStorage.setItem('farmpro.authUser',JSON.stringify(user));localStorage.setItem('farmpro.authToken','old-token');});
afterEach(()=>{vi.unstubAllGlobals();localStorage.clear();});
it('revokes the captured session before reporting confirmed logout; never touches a subsequent login',async()=>{
 const responder=vi.fn().mockResolvedValueOnce(new Response('{"available":true}')).mockResolvedValueOnce(new Response('{"revoked":true}'));
 vi.stubGlobal('fetch',responder);
 const done=logout();expect(getAuthToken()).toBeNull();localStorage.setItem('farmpro.authToken','new-token');
 expect(await done).toBe(true);expect(getAuthToken()).toBe('new-token');
 expect(responder.mock.calls[1][0]).toBe('/api/auth/line/billing/logout');
 expect(responder.mock.calls[1][1].headers.Authorization).toBe('Bearer old-token');
});
it('does not call the disabled preview endpoint',async()=>{
 const responder=vi.fn().mockResolvedValue(new Response('{"available":false}'));vi.stubGlobal('fetch',responder);
 expect(await logout()).toBe(true);expect(responder).toHaveBeenCalledTimes(1);
});
it('reports failure without blocking local logout',async()=>{
 vi.stubGlobal('fetch',vi.fn().mockRejectedValue(Error('offline')));expect(await logout()).toBe(false);expect(getAuthToken()).toBeNull();
});
it('ordinary email account does not call LINE revocation',async()=>{
 localStorage.setItem('farmpro.authUser',JSON.stringify({...user,loginMethod:'email'}));const responder=vi.fn();vi.stubGlobal('fetch',responder);
 expect(await logout()).toBe(true);expect(responder).not.toHaveBeenCalled();
});
