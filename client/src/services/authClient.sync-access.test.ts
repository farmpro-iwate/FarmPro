import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {getStoredAuthUser,getAuthToken,refreshAuthUserForSync} from './authClient';
const fixture={id:'test-user',farmId:'test-farm',farmName:'fixture',name:'test',role:'owner',active:true,plan:'free'};
const token='test-session-token';
beforeEach(()=>{
  localStorage.clear(); localStorage.setItem('farmpro.authToken',token); localStorage.setItem('farmpro.authUser',JSON.stringify(fixture));
});
afterEach(()=>{vi.unstubAllGlobals();localStorage.clear();});
const reply=(user:unknown,status=200)=>new Response(JSON.stringify({user}),{status});
describe('explicit sync session verification',()=>{
  it('only refreshes the plan for the same account, preserving profile fields',async()=>{
    vi.stubGlobal('fetch',vi.fn(async()=>reply({...fixture,plan:'standard',name:'stale profile'})));
    await expect(refreshAuthUserForSync()).resolves.toMatchObject({plan:'standard',name:fixture.name});
    expect(getAuthToken()).toBe(token);
    expect(getStoredAuthUser()?.plan).toBe('standard');
  });
  it('does not clear local auth on 401 or overwrite a foreign farm on success',async()=>{
    vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(reply({},401)).mockResolvedValueOnce(reply({...fixture,plan:'pro',farmId:'other'})));
    await expect(refreshAuthUserForSync()).rejects.toThrow('ログイン');
    await expect(refreshAuthUserForSync()).rejects.toThrow('農場');
    expect(getStoredAuthUser()).toMatchObject({farmId:fixture.farmId,plan:'free'});
    expect(getAuthToken()).toBe(token);
  });
  it('rejects a pending response after the session changes',async()=>{
    let resolve!: (value:Response)=>void;
    vi.stubGlobal('fetch',vi.fn(()=>new Promise<Response>(r=>{resolve=r})));
    const pending=refreshAuthUserForSync();
    localStorage.setItem('farmpro.authToken','new-token');
    resolve(reply({...fixture,plan:'pro'}));
    await expect(pending).rejects.toThrow('農場');
    expect(getStoredAuthUser()?.plan).toBe('free');
    expect(getAuthToken()).toBe('new-token');
  });
});
