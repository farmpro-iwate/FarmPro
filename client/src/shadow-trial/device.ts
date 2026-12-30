import { getAuthToken,getStoredAuthUser } from '../services/authClient';
import { openFarmProDatabase,resolveFarmDatabaseName } from '../storage/db';
import { getAnimalUidShadowStatus } from '../services/animalUidShadowSync';
import { shadowRowsCanonical,shadowUuid,type ShadowStatus,type ShadowRow } from '../../../server/src/shared/animalUidShadowProtocol';
import { trialDeviceRows,trialFarmId,trialStoreNames } from '../../../server/src/shared/animalUidShadowTrialFixture';

export type TrialSource='pc'|'phone';
export type TrialInfo={scope:'synthetic-shadow-device-trial';farmId:string;bootId:string;email:string};
const markerKey='animal-uid-device-trial-fixture-v1',sidecarKey='animal-uid-shadow-rehearsal-v1';
const fail=():never=>{throw new Error('試験専用の農場・端末データを確認できません。元の記録は変更していません。');};
export async function getTrialInfo():Promise<TrialInfo>{
  const r=await fetch('/api/trial/info',{cache:'no-store'});
  if(!r.ok)return fail();
  const x=await r.json();
  if(x?.scope!=='synthetic-shadow-device-trial'||x.farmId!==trialFarmId||!shadowUuid(x.bootId)||
    x.email!=='animal-uid-trial@example.invalid')return fail();
  return x;
}
function session(){
  const user=getStoredAuthUser(),token=getAuthToken();
  if(!token||!user||user.farmId!==trialFarmId||user.role!=='owner'||user.active!==true||user.plan!=='standard')return fail();
  const name=resolveFarmDatabaseName(trialFarmId);
  if(name!=='farmpro-local-farm-'+trialFarmId)return fail();
  return {name,guard:()=>{
    const now=getStoredAuthUser();
    if(getAuthToken()!==token||now?.id!==user.id||now.farmId!==trialFarmId||now.role!=='owner'||
      now.active!==true||now.plan!=='standard'||resolveFarmDatabaseName(trialFarmId)!==name)fail();
  }};
}
type DeviceResult={prepared:boolean;originalsMatch:boolean;localSidecar:ShadowRow|null;source?:TrialSource;bootId?:string};
async function deviceTransaction(source:TrialSource,bootId:string,prepare:boolean):Promise<DeviceResult>{
  if(!shadowUuid(bootId)||!['pc','phone'].includes(source))return fail();
  const ctx=session(),db=await openFarmProDatabase();ctx.guard();
  if(db.name!==ctx.name||db.version!==5||!['metadata',...trialStoreNames].every(s=>db.objectStoreNames.contains(s)))return fail();
  const expected=trialDeviceRows(source);
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(['metadata',...trialStoreNames],prepare?'readwrite':'readonly');
    const results={} as Record<string,ShadowRow[]>;
    let marker:ShadowRow|undefined,sidecar:ShadowRow|undefined,remaining=trialStoreNames.length+2;
    let value:DeviceResult,error:unknown;
    const abort=(e:unknown)=>{error=e;try{tx.abort();}catch{/* already ended */}};
    tx.onabort=()=>reject(error??tx.error??new Error('TRIAL_TRANSACTION_ABORTED'));
    tx.oncomplete=()=>{try{ctx.guard();resolve(value);}catch(e){reject(e);}};
    const finish=()=>{
      if(--remaining!==0)return;
      try {
        ctx.guard();
        const match=trialStoreNames.every(store=>shadowRowsCanonical(results[store])===shadowRowsCanonical(expected[store]));
        const empty=trialStoreNames.every(store=>results[store].length===0);
        const validMarker=marker?.version===1&&marker.farmId===trialFarmId&&marker.source===source&&shadowUuid(marker.bootId);
        if(!prepare){
          value={prepared:validMarker&&marker?.bootId===bootId,originalsMatch:match,localSidecar:sidecar??null,
            ...(validMarker?{source,bootId:marker!.bootId as string}:{})};
          return;
        }
        if(marker!==undefined&&!validMarker)return abort(new Error('別の端末区分の試験記録があります。新しいブラウザプロファイルで開いてください。'));
        if(sidecar!==undefined&&(!validMarker||sidecar.farmId!==trialFarmId||sidecar.source!==source||
          sidecar.version!==1||!shadowUuid(sidecar.operationId)))return abort(new Error('既存の試験対応表を安全に確認できません。'));
        if(!validMarker){
          // Never replace or clear arbitrary local business data. Only seed an
          // empty synthetic farm and take ownership via the marker atomically.
          if(!empty||sidecar!==undefined)return abort(new Error('端末に別の記録があります。新しいブラウザプロファイルを使用してください。'));
          for(const store of trialStoreNames)for(const row of expected[store])tx.objectStore(store).add(row);
        }else if(!match)return abort(new Error('端末の試験原本に差分があります。自動修正しません。'));
        // A free trial may restart. Explicit prepare can remove ONLY its own
        // previous-boot sidecar, after matching the full synthetic originals.
        if(validMarker&&marker!.bootId!==bootId&&sidecar!==undefined){
          tx.objectStore('metadata').delete(sidecarKey);sidecar=undefined;
        }
        tx.objectStore('metadata').put({id:markerKey,version:1,farmId:trialFarmId,source,bootId});
        value={prepared:true,originalsMatch:true,localSidecar:sidecar??null,source,bootId};
      }catch(e){abort(e);}
    };
    const m=tx.objectStore('metadata').get(markerKey);m.onsuccess=()=>{marker=m.result;finish();};
    const s=tx.objectStore('metadata').get(sidecarKey);s.onsuccess=()=>{sidecar=s.result;finish();};
    for(const store of trialStoreNames){const r=tx.objectStore(store).getAll();r.onsuccess=()=>{results[store]=r.result;finish();};}
  });
}
export async function prepareTrialDevice(source:TrialSource,bootId:string){
  const info=await getTrialInfo();if(info.bootId!==bootId)return fail();
  await getAnimalUidShadowStatus(trialFarmId);return deviceTransaction(source,bootId,true);
}
export async function inspectTrialDevice(source:TrialSource,bootId:string){
  const info=await getTrialInfo();if(info.bootId!==bootId)return fail();
  return deviceTransaction(source,bootId,false);
}
export function corresponding(status:ShadowStatus,device:DeviceResult){
  if(!device.prepared||!device.originalsMatch||!status.current||!status.manifest||!device.localSidecar)return false;
  const row=device.localSidecar;
  if(row.operationId!==status.manifest.operationId||row.serverGeneration!==status.generation||
      row.cloudDigest!==status.cloudDigest||!Array.isArray(row.entries)||row.entries.length!==status.manifest.entries.length)return false;
  return status.manifest.entries.every(e=>(row.entries as ShadowRow[]).filter(r=>r.ledger===e.ledger&&r.syncId===e.syncId&&
    r.proposedUid===e.proposedUid&&r.revision===e.revision&&r.source===device.source).length===1);
}
