import path from 'node:path';
import {runtimeRoot,strictRead,withdrawalCompletions,operatorEmail} from './accountLifecycle';
import {classifyUsageAccounts,readUsageConfig,type UsageConfig} from './usageAnalyticsApi';
import {UsageAnalyticsStore,jstDay} from './usageAnalyticsStore';
import {UsageRosterStore,withUsageOperation} from './usageAnalyticsRosterStore';

/** Strict, read-only roster. Reused by the API and the independent cleanup.
 * Never initialize, migrate or copy account or farm storage. */
export async function readUsageRoster(root:string,config:UsageConfig){
  const rows:unknown=await strictRead(root,'users.json');
  if(!Array.isArray(rows)) throw new Error('USAGE_ROSTER_INVALID');
  const closed=await withdrawalCompletions(root);
  const managed=await new UsageRosterStore(root).read();
  classifyUsageAccounts(rows,config,operatorEmail,managed);
  return classifyUsageAccounts(rows.filter(row=>!closed.some(c=>c.userId===row.id||c.farmId===row.farmId)),config,operatorEmail,managed);
}

export async function maintainUsageAnalytics(restarted:boolean){
  try{
    const root=runtimeRoot();
    const config=readUsageConfig(process.env);
    // Expire data even during a pause or if configuration is incomplete.
    // With an unavailable roster, age-based expiry only; never guess identities.
    await withUsageOperation(root,async()=>{
      await new UsageAnalyticsStore(path.join(root,'usage-analytics')).maintain(
        jstDay(Date.now()),config?.enabled===true,restarted,
        config?async()=>(await readUsageRoster(root,config)).accounts:undefined);
      if(config){
        const roster=await readUsageRoster(root,config);
        await new UsageRosterStore(root).prune(new Set(roster.accounts.map(a=>a.key)));
      }
    });
  }catch{/* no raw identifiers or payload logging, never affect app startup */}
}
export function startUsageAnalyticsMaintenance(){
  let running=false;
  const run=(restarted:boolean)=>{
    if(running)return;
    running=true;
    void maintainUsageAnalytics(restarted).finally(()=>{running=false;});
  };
  run(true);
  const timer=setInterval(()=>run(false),60*60*1000);
  timer.unref();
  return ()=>clearInterval(timer);
}
