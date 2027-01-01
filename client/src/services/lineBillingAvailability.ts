import {useEffect,useState} from 'react';
/** Unavailable by default; never infer availability from a query parameter. */
export async function readLineBillingAvailability(signal?:AbortSignal):Promise<boolean>{
 try{
  const r=await fetch('/api/auth/line/billing/availability',{cache:'no-store',credentials:'same-origin',signal});
  return r.ok&&(await r.json()).available===true;
 }catch{return false;}
}
export function useLineBillingAvailability(enabled:boolean){
 const [available,setAvailable]=useState(false);
 useEffect(()=>{
  setAvailable(false);
  if(!enabled)return;
  const controller=new AbortController();
  void readLineBillingAvailability(controller.signal).then(value=>{if(!controller.signal.aborted)setAvailable(value);});
  return ()=>controller.abort();
 },[enabled]);
 return enabled&&available;
}
