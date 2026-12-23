import path from 'node:path';
import {runtimeRoot,strictRead,withdrawalCompletions,operatorEmail} from './accountLifecycle';
import {readUsageConfig,classifyUsageAccounts} from './usageAnalyticsApi';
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
    if (!config.reviewed.has(accountId) || config.excluded.has(accountId)) return;
    const root=runtimeRoot();
    const rows:unknown=await strictRead(root,'users.json');
    const roster=classifyUsageAccounts(rows,config,operatorEmail);
    const key=usageKey(config.secret,accountId);
    const account=roster.accounts.find(a=>a.key===key);
    if (!account?.active || account.excluded || account.plan!=='standard') return;
    const closed=await withdrawalCompletions(root);
    const source=(rows as {id:string;farmId:string}[]).find(row=>row.id===accountId);
    if (!source || closed.some(c=>c.userId===accountId || c.farmId===source.farmId)) return;
    await new UsageAnalyticsStore(path.join(root,'usage-analytics')).recordConversion(key,day,true);
  },
});
