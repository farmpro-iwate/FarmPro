import type { UsageConsent } from './usageAnalyticsResponse';

export type UsageEvent =
  | {kind:'snapshot'; hasCattle:boolean; atLimit:boolean}
  | {kind:'record'}
  | {kind:'standard-view'; id:string};
type Session = {accountId:string; token:string};
type Deps = {
  current:()=>Session|null;
  consent:(accountId:string)=>Promise<UsageConsent>;
  send:(accountId:string,generation:string,event:UsageEvent)=>Promise<void>;
  randomId:()=>string;
};

// No storage, queue, retry, or record-content access. Each operation checks
// consent independently, and the server verifies the same consent generation.
export function createUsageTracker(deps:Deps) {
  const capture = ():Session|null => {try{return deps.current();}catch{return null;}};
  const same = (session:Session) => {
    const now=capture();
    return now?.accountId===session.accountId && now.token===session.token;
  };
  function emit(session:Session|null, event:UsageEvent):void {
    if(!session) return;
    void Promise.resolve().then(async()=>{
      if(!same(session)) return;
      const consent=await deps.consent(session.accountId);
      if(!same(session) || !consent.available || !consent.enabled || !consent.generation) return;
      await deps.send(session.accountId,consent.generation,event);
    }).catch(()=>undefined);
  }
  async function afterSave<T>(save:()=>Promise<T>, didSave:(result:T)=>boolean=()=>true):Promise<T> {
    const session=capture();
    const result=await save();
    // Analytics must never change the original success/error outcome.
    try {if(session && didSave(result)) emit(session,{kind:'record'});}catch{/* best effort */}
    return result;
  }
  function standardView():void {
    const session=capture();
    if(!session) return;
    try {emit(session,{kind:'standard-view',id:deps.randomId()});}catch{/* unsupported browser */}
  }
  return {capture,emit,afterSave,standardView};
}
