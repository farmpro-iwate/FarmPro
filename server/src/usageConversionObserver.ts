import path from 'node:path';
import {runtimeRoot} from './accountLifecycle';
import {readUsageConfig} from './usageAnalyticsApi';
import {readUsageRoster} from './usageAnalyticsMaintenance';
import {withUsageOperation} from './usageAnalyticsRosterStore';
import {UsageAnalyticsStore,usageKey,jstDay} from './usageAnalyticsStore';

type Transition = {accountId:string; before:unknown; after:unknown};
export function isFreeStandardTransition(t:Transition) {
  return t.before==='free' && t.after==='standard';
}
// This is deliberately outside the contract transaction. It must never delay,
// replace or fail a successful contract write. Missing observations are possible.
export function createConversionObserver(deps:{
  enabled:()=>boolean;
  observe:(accountId:string,day:number)=>Promise<void>;
  now:()=>number;
}) {
  return (transition:Transition):void=>{
    try {
      if (!deps.enabled() || !isFreeStandardTransition(transition)) return;
      const day=jstDay(deps.now());
      const accountId=transition.accountId;
      void Promise.resolve().then(()=>deps.observe(accountId,day)).catch(()=>undefined);
    } catch { /* contract result is final regardless of analytics */ }
  };
}
export const observeCommittedPlanTransition=createConversionObserver({
  enabled:()=>process.env.FARMPRO_USAGE_CONVERSION_OBSERVER_ENABLED==='true' &&
    readUsageConfig(process.env)?.enabled===true,
  now:Date.now,
  observe:async(accountId,day)=>{
    const config=readUsageConfig(process.env);
    if (!config?.enabled || process.env.FARMPRO_USAGE_CONVERSION_OBSERVER_ENABLED!=='true') return;
    const root=runtimeRoot();
    await withUsageOperation(root,async()=>{
      const roster=await readUsageRoster(root,config);
      const key=usageKey(config.secret,accountId);
      const account=roster.accounts.find(a=>a.key===key);
      if (!account?.active || account.excluded || account.plan!=='standard') return;
      await new UsageAnalyticsStore(path.join(root,'usage-analytics')).recordConversion(key,day,true);
    });
  },
});
