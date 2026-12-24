import {getAuthToken,getStoredAuthUser} from './authClient';
import {parseConsent,parseSummary,USAGE_NOTICE_VERSION} from './usageAnalyticsResponse';

// Standalone fetch: does not use or modify the farm/sync/offline queue.
// Never persist consent or generation on the browser. No automatic retries.
async function request(accountId:string,route:string,body?:unknown,signal?:AbortSignal):Promise<unknown> {
  const token=getAuthToken();
  const same=()=>getStoredAuthUser()?.id===accountId && getAuthToken()===token;
  if(!token || !same()) throw new Error('ログイン状態を確認できません');
  const controller=new AbortController();
  const abort=()=>controller.abort();
  if(signal?.aborted) abort();
  signal?.addEventListener('abort',abort,{once:true});
  const timer=window.setTimeout(abort,6000);
  try {
    const response=await fetch('/api/usage-analytics'+route,{
      method:body===undefined?'GET':'POST',
      cache:'no-store',credentials:'same-origin',redirect:'error',signal:controller.signal,
      headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'Content-Type':'application/json'})},
      body:body===undefined?undefined:JSON.stringify(body),
    });
    if(!same()) throw new Error('ログイン状態が変更されました');
    if(!response.ok) {
      if(response.status===403) throw new Error('この操作を利用する権限がありません');
      if(response.status===503) throw new Error('利用状況の集計は準備中、または一時的に利用できません');
      throw new Error('利用状況の確認に失敗しました');
    }
    const data:unknown=await response.json();
    if(!same()) throw new Error('ログイン状態が変更されました');
    return data;
  }finally{
    window.clearTimeout(timer);
    signal?.removeEventListener('abort',abort);
  }
}
export async function getUsageConsent(accountId:string,signal?:AbortSignal) {
  return parseConsent(await request(accountId,'/consent',undefined,signal));
}
export async function setUsageConsent(accountId:string,enabled:boolean,signal?:AbortSignal) {
  // Confirm the actual server state rather than optimistically changing the UI.
  await request(accountId,'/consent',{enabled,version:USAGE_NOTICE_VERSION},signal);
  return getUsageConsent(accountId,signal);
}
export async function getUsageSummary(accountId:string,periodDays:number,signal?:AbortSignal) {
  if(![7,30,90].includes(periodDays)) throw new Error('集計期間を確認してください');
  return parseSummary(await request(accountId,'/summary?periodDays='+periodDays,undefined,signal),periodDays);
}

export async function sendUsageEvent(accountId:string,generation:string,event:import('./usageAnalyticsTrackingCore').UsageEvent):Promise<void> {
  await request(accountId,'/event',{generation,event});
}

export type UsageClassification='general'|'test'|'unreviewed';
export type UsageRosterEntry={accountId:string;kind:UsageClassification;locked:boolean};
const classification=(v:unknown):v is UsageClassification=>v==='general'||v==='test'||v==='unreviewed';
export function parseUsageRoster(value:unknown):UsageRosterEntry[]{
  const entries=(value as {entries?:unknown}|null)?.entries;
  if(!Array.isArray(entries))throw Error('集計区分を取得できません');
  const ids=new Set<string>();
  return entries.map(value=>{
    if(!value||typeof value!=='object'||Object.keys(value).length!==3||
      typeof value.accountId!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(value.accountId)||
      !classification(value.kind)||typeof value.locked!=='boolean'||ids.has(value.accountId))
      throw Error('集計区分を取得できません');
    ids.add(value.accountId);
    return {accountId:value.accountId,kind:value.kind,locked:value.locked};
  });
}
export async function getUsageRoster(accountId:string,signal?:AbortSignal){
  return parseUsageRoster(await request(accountId,'/roster',undefined,signal));
}
export async function setUsageClassification(accountId:string,targetId:string,kind:UsageClassification,
  expected:UsageClassification,signal?:AbortSignal){
  await request(accountId,'/roster',{accountId:targetId,kind,expected},signal);
  return getUsageRoster(accountId,signal);
}
