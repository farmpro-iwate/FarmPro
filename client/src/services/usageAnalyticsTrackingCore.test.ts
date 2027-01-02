import {describe,it,expect} from 'vitest';
import {createUsageTracker,type UsageEvent} from './usageAnalyticsTrackingCore';
import type {UsageConsent} from './usageAnalyticsResponse';
const generation='00000000-0000-4000-8000-000000000001';
const enabled:UsageConsent={available:true,enabled:true,version:1,generation};
const tick=()=>new Promise<void>(resolve=>setTimeout(resolve,0));
function setup(){
  let session:{accountId:string;token:string}|null={accountId:'fixture',token:'fixture-token'};
  let consent=async()=>enabled;
  let sendFailure=false;
  let readCount=0;
  const events:UsageEvent[]=[];
  const tracker=createUsageTracker({
    current:()=>session,
    consent:()=>{readCount++;return consent();},
    send:async(_account,_generation,event)=>{if(sendFailure)throw Error('fixture');events.push(event);},
    randomId:()=>generation,
  });
  return {tracker,events,reads:()=>readCount,logout:()=>{session=null;},
    switchAccount:()=>{session={accountId:'other',token:'other-token'};},
    setConsent:(next:()=>Promise<UsageConsent>)=>{consent=next;},
    failSend:()=>{sendFailure=true;}};
}
describe('consent-gated usage tracking',()=>{
  it('sends only record marker after a successful save, without the result',async()=>{
    const f=setup();const result={privateRecord:'fixture'};
    expect(await f.tracker.afterSave(async()=>result)).toBe(result);
    await tick();expect(f.events).toEqual([{kind:'record'}]);
  });
  it('does not report failed or empty saves',async()=>{
    const f=setup();const error=Error('original');
    await expect(f.tracker.afterSave(async()=>{throw error;})).rejects.toBe(error);
    await f.tracker.afterSave(async()=>[],r=>r.length>0);
    await tick();expect(f.reads()).toBe(0);expect(f.events).toEqual([]);
  });
  it('does not request anything without an eligible session',async()=>{
    const f=setup();f.logout();
    await f.tracker.afterSave(async()=>1);f.tracker.standardView();
    await tick();expect(f.reads()).toBe(0);
  });
  it('does not submit when consent is disabled or unavailable',async()=>{
    const f=setup();
    for(const status of [{...enabled,enabled:false,generation:null},{...enabled,available:false,generation:null},{...enabled,available:false,consentAvailable:true,generation:null}]){
      f.setConsent(async()=>status);f.tracker.standardView();await tick();
    }expect(f.events).toEqual([]);
  });
  it('drops saves completed after changing accounts',async()=>{
    const f=setup();await f.tracker.afterSave(async()=>{f.switchAccount();return 2;});
    await tick();expect(f.reads()).toBe(0);
  });
  it('drops events if authentication changes during consent read',async()=>{
    const f=setup();f.setConsent(async()=>{f.switchAccount();return enabled;});
    f.tracker.standardView();await tick();expect(f.events).toEqual([]);
  });
  it('never delays save for analytics and ignores analytics errors',async()=>{
    const f=setup();f.setConsent(async()=>{throw Error('offline');});
    expect(await f.tracker.afterSave(async()=>5)).toBe(5);await tick();
    f.setConsent(async()=>enabled);f.failSend();
    expect(await f.tracker.afterSave(async()=>6)).toBe(6);await tick();
    expect(f.events).toEqual([]);
  });
  it('only emits the two snapshot flags and random view identifier',async()=>{
    const f=setup();f.tracker.emit(f.tracker.capture(),{kind:'snapshot',hasCattle:true,atLimit:false});
    f.tracker.standardView();await tick();
    expect(f.events).toEqual([{kind:'snapshot',hasCattle:true,atLimit:false},{kind:'standard-view',id:generation}]);
  });
});
