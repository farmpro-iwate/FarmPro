import {getAuthToken,getStoredAuthUser} from './authClient';
import {getUsageConsent,sendUsageEvent} from './usageAnalyticsClient';
import {createUsageTracker} from './usageAnalyticsTrackingCore';
import {countBreedingFemales} from '../utils/freeBreedingFemaleLimitNotice';
import {canRegisterBreedingFemale} from '../plans/policy';

const tracker=createUsageTracker({
  current:()=>{
    // Opt-in build switch. Missing or unexpected values disable all event requests.
    if(import.meta.env?.VITE_FARMPRO_USAGE_ANALYTICS_ENABLED!=='true') return null;
    const user=getStoredAuthUser();
    const token=getAuthToken();
    return user?.plan==='free' && user.active && user.id && token ? {accountId:user.id,token} : null;
  },
  consent:getUsageConsent,
  send:sendUsageEvent,
  randomId:()=>crypto.randomUUID(),
});
export const captureUsageSession=tracker.capture;
export const observeUsageSave=tracker.afterSave;
export const observeStandardView=tracker.standardView;

// Reuse only the already-read complete ledgers. No additional reads, IDs,
// exact counts, or record content are passed to the analytics transport.
export function observeUsageSnapshot(session:ReturnType<typeof captureUsageSession>,
  cattle:ReadonlyArray<{sex?:string;stage?:string;deletedAt?:string}>,
  calves:ReadonlyArray<{id:number;deletedAt?:string}>):void {
  if(!session) return;
  try {
    if(!Array.isArray(cattle) || !Array.isArray(calves) ||
        cattle.some(row=>!row || typeof row!=='object') ||
        calves.some(row=>!row || typeof row!=='object')) return;
    const atLimit=!canRegisterBreedingFemale('free',countBreedingFemales(cattle));
    const hasCattle=atLimit || cattle.some(row=>!row.deletedAt) || calves.some(row=>!row.deletedAt);
    tracker.emit(session,{kind:'snapshot',hasCattle,atLimit});
  }catch{/* never interfere with home loading */}
}
