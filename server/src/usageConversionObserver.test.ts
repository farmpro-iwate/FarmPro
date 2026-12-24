import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createConversionObserver,isFreeStandardTransition} from './usageConversionObserver';
const transition={accountId:'fixture',before:'free',after:'standard'};
const tick=()=>new Promise<void>(resolve=>setTimeout(resolve,0));
test('only actual Free to Standard transition qualifies',()=>{
  assert.equal(isFreeStandardTransition(transition),true);
  for(const [before,after] of [['standard','standard'],['pro','standard'],['free','pro'],[undefined,'standard'],['standard','free']]) {
    assert.equal(isFreeStandardTransition({...transition,before,after}),false);
  }
});
test('observer disabled by default and never affects the caller',async()=>{
  let enabled=false;const seen:unknown[]=[];
  const observe=createConversionObserver({enabled:()=>enabled,now:()=>Date.parse('2026-12-23T00:00:00Z'),
    observe:async(id,day)=>{seen.push([id,day]);throw Error('offline');}});
  assert.equal(observe(transition),undefined);await tick();assert.deepEqual(seen,[]);
  enabled=true;
  observe({...transition,before:'standard'});await tick();assert.deepEqual(seen,[]);
  assert.equal(observe(transition),undefined);
  assert.deepEqual(seen,[]);await tick();assert.equal(seen.length,1);
});
test('configuration failure is non-blocking',()=>{
  const observe=createConversionObserver({enabled:()=>{throw Error('invalid');},now:Date.now,observe:async()=>{throw Error('never');}});
  assert.doesNotThrow(()=>observe(transition));
});

test('existing durable user write observes authoritative prior plan, not a renewal or direct registration',async()=>{
  const [{default:fs},{default:path},{default:os},{writeJson},{UsageAnalyticsStore,usageKey,jstDay}] = await Promise.all([
    import('node:fs/promises'),import('node:path'),import('node:os'),import('./jsonStore'),import('./usageAnalyticsStore')]);
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'usage-conversion-'));
  const secret='fixture-usage-secret-for-test-only-12345';
  const env:Record<string,string>={FARMPRO_DATA_DIR:await fs.realpath(root),FARMPRO_USAGE_ANALYTICS_SECRET:secret,
    FARMPRO_USAGE_ANALYTICS_ENABLED:'true',FARMPRO_USAGE_NOTICE_VERSION:'1',FARMPRO_USAGE_CONVERSION_OBSERVER_ENABLED:'true',
    FARMPRO_USAGE_REVIEWED_IDS:'paid,pro,direct',FARMPRO_USAGE_EXCLUDED_IDS:'excluded',FARMPRO_OPERATOR_EMAILS:''};
  const original=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  Object.assign(process.env,env);
  try{
    const account=(id:string,plan:string)=>({id,farmId:'farm-'+id,active:true,plan});
    let users=[account('free','free'),account('paid','standard'),account('pro','pro'),account('excluded','free')];
    const store=new UsageAnalyticsStore(path.join(env.FARMPRO_DATA_DIR,'usage-analytics'));
    const {UsageRosterStore}=await import('./usageAnalyticsRosterStore');
    await new UsageRosterStore(env.FARMPRO_DATA_DIR).set(usageKey(secret,'free'),'general');
    const day=jstDay(Date.now());
    const roster=()=>users.map(a=>({key:usageKey(secret,a.id),active:a.active,plan:a.plan as 'free'|'standard'|'pro',excluded:a.id==='excluded'}));
    for(const id of ['free','paid','pro','direct','excluded']) await store.consent(usageKey(secret,id),true,day,true);
    await writeJson('users.json',users);
    users=[...users,account('direct','standard')];
    await writeJson('users.json',users,{observePlanChangeFor:'direct'});
    for(const id of ['paid','pro','excluded','free']){
      users=users.map(a=>a.id===id?account(id,'standard'):a);
      await writeJson('users.json',users,{observePlanChangeFor:id});
    }
    let result=await store.summary(roster(),day,7);
    for(let i=0;i<100 && result.metrics.standardConversions.status==='unmeasured';i++){
      await new Promise(resolve=>setTimeout(resolve,10));
      result=await store.summary(roster(),day,7);
    }
    assert.deepEqual(result.metrics.standardConversions,{status:'measured',value:1});
    const raw=JSON.parse(await fs.readFile(path.join(env.FARMPRO_DATA_DIR,'usage-analytics','usage-v1.json'),'utf8'));
    assert.deepEqual(raw.states[usageKey(secret,'free')].conversionDays,[day]);
    for(const id of ['paid','pro','direct','excluded']) assert.equal(raw.states[usageKey(secret,id)]?.conversionDays,undefined);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(env.FARMPRO_DATA_DIR,'users.json'),'utf8')),users);
  }finally {
    for(const [key,value] of Object.entries(original)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
    await fs.rm(root,{recursive:true,force:true});
  }
});
