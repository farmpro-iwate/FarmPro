import {test} from 'node:test';
import assert from 'node:assert/strict';
import {grantUsageConsent,revokeUsageConsent,parseUsageEvent,applyUsageEvent,aggregateUsage,pruneUsage} from './usageAnalyticsCore';
import type {UsageState, EligibleAccount} from './usageAnalyticsCore';
const gen='11111111-1111-4111-8111-111111111111';
const view='22222222-2222-4222-8222-222222222222';
const ctx={day:100,generation:gen,enabled:true,eligible:true};
const fresh=()=>grantUsageConsent(90,gen);
const account: EligibleAccount={key:'pseudonym',active:true,excluded:false,plan:'free'};
const opts={enabled:true,day:100,startDay:90,periodDays:7};
test('only exact allowed payloads; no underlying identifiers or record data',()=>{
  assert.equal(parseUsageEvent({kind:'record',animalId:'fixture'}),null);
  assert.equal(parseUsageEvent({kind:'snapshot',hasCattle:false,atLimit:true}),null);
  assert.equal(parseUsageEvent({kind:'standard-view',id:'customer@example.invalid'}),null);
  assert.deepEqual(parseUsageEvent({kind:'record'}),{kind:'record'});
});
test('default off, excluded, disabled, wrong consent generation never mutate',()=>{
  assert.equal(applyUsageEvent(null,{kind:'record'},ctx),null);
  const s=fresh();
  for(const c of [{...ctx,enabled:false},{...ctx,eligible:false},{...ctx,generation:view}])
    assert.equal(applyUsageEvent(s,{kind:'record'},c),s);
  assert.equal(applyUsageEvent(revokeUsageConsent(),{kind:'record'},ctx),null);
});
test('successful observations, repeat view id deduplicated',()=>{
  let s=applyUsageEvent(fresh(),{kind:'snapshot',hasCattle:true,atLimit:true},ctx)!;
  s=applyUsageEvent(s,{kind:'record'},ctx)!;
  s=applyUsageEvent(s,{kind:'standard-view',id:view},ctx)!;
  s=applyUsageEvent(s,{kind:'standard-view',id:view},ctx)!;
  assert.equal(s.views.length,1);
  const r=aggregateUsage([account],new Map([[account.key,s]]),opts);
  assert.equal(r.cattleRegistered.value,1);
  assert.equal(r.atLimit.value,1);
  assert.equal(r.recordedLast7Days.value,1);
  assert.equal(r.standardViews.value,1);
  assert.equal(r.standardViewers.value,1);
  assert.equal(r.standardConversions.value,null);
});
test('unknown vs zero; no full period until seven days of consent',()=>{
  const states=new Map<string,UsageState>([[account.key,grantUsageConsent(100,gen)]]);
  const early=aggregateUsage([account],states,opts);
  assert.equal(early.recordedLast7Days.value,null);
  assert.equal(early.cattleRegistered.value,null);
  assert.equal(aggregateUsage([account],states,{...opts,enabled:false}).standardViews.value,null);
  const mature=aggregateUsage([account],new Map([[account.key,fresh()]]),opts);
  assert.equal(mature.standardViews.value,0);
  assert.equal(mature.recordedLast7Days.value,0);
});
test('exclude inactive, paid and test accounts; unavailable list is not zero',()=>{
  const states=new Map([[account.key,fresh()]]);
  assert.equal(aggregateUsage([{...account,excluded:true}],states,opts).freeRegistered.value,0);
  assert.equal(aggregateUsage([{...account,active:false}],states,opts).freeRegistered.value,0);
  assert.equal(aggregateUsage([{...account,plan:'standard'}],states,opts).freeRegistered.value,0);
  assert.equal(aggregateUsage(null,states,opts).freeRegistered.value,null);
  assert.throws(()=>aggregateUsage([account,account],states,opts));
});
test('retention removes observations at ninety-day boundary',()=>{
  const s=applyUsageEvent(fresh(),{kind:'record'},{...ctx,day:100})!;
  assert.equal(pruneUsage(s,189).recordDay,100);
  assert.equal(pruneUsage(s,190).recordDay,undefined);
});
test('stale terminal snapshot is not counted as a current observation',()=>{
  const s=applyUsageEvent(fresh(),{kind:'snapshot',hasCattle:true,atLimit:true},{...ctx,day:93})!;
  const r=aggregateUsage([account],new Map([[account.key,s]]),opts);
  assert.equal(r.snapshotCoverage.value,0);
  assert.equal(r.cattleRegistered.value,null);
  assert.equal(r.atLimit.value,null);
});
