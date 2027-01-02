import { AsyncLocalStorage } from 'node:async_hooks';
import { runtimeRoot } from './accountLifecycle';
import { acquireUidExecutionProcessLock, assertUidExecutionNotPending, uidExecutionFarm } from './animalUidExecutionFence';
type FarmLease = { active: boolean; recovery: boolean; pending: Set<Promise<unknown>> };
const held = new AsyncLocalStorage<Map<string, FarmLease>>();
const queues = new Map<string, Promise<void>>();
// Final withdrawal waits for requests already writing this farm. Other farms
// keep running. The same request can acquire its own farm again without waiting.
export async function withFarmRequest<T>(farmId: string, action: () => Promise<T>): Promise<T> {
  return withFarmLease(farmId, action, false);
}
// Only the isolated, authenticated operator executor may enter an unfinished
// journal. Never expose this bypass as a route or user-controlled option.
export async function withIsolatedUidRecoveryRequest<T>(farmId: string, action: () => Promise<T>): Promise<T> {
  if (!uidExecutionFarm(farmId)) throw Error('ANIMAL_UID_EXECUTION_DISABLED');
  return withFarmLease(farmId, action, true);
}
async function withFarmLease<T>(farmId:string, action:()=>Promise<T>, recovery:boolean):Promise<T> {
  const root=runtimeRoot();
  const key = `${root}\0${farmId}`;
  const inherited = held.getStore()?.get(key);
  if (inherited?.active) {
    // An ordinary request must never promote itself into a recovery lease.
    if (recovery && !inherited.recovery) throw Error('ANIMAL_UID_EXECUTION_FORBIDDEN');
    // A disconnected HTTP response can finish before its async mutation.
    // Keep the lease until every nested mutation settles, and do not treat
    // callbacks inheriting an already-released lease as reentrant.
    const pending = Promise.resolve().then(action);
    inherited.pending.add(pending);
    try { return await pending; }
    finally { inherited.pending.delete(pending); }
  }
  const prior = queues.get(key) || Promise.resolve(); let release!: () => void;
  const turn = new Promise<void>(resolve => { release = resolve; });
  const tail = prior.then(() => turn); queues.set(key, tail); await prior;
  const lease: FarmLease = { active: true, recovery, pending: new Set() };
  let processLock: Awaited<ReturnType<typeof acquireUidExecutionProcessLock>>=undefined;
  try {
    processLock=await acquireUidExecutionProcessLock(root,farmId);
    // Check while holding the same cross-process lock as the executor.
    // This also fences direct-file readers and withdrawal entry points.
    if (!recovery) await assertUidExecutionNotPending(root,farmId);
    return await held.run(new Map([...(held.getStore() || []), [key, lease]]), action);
  }
  finally {
    while (lease.pending.size) await Promise.allSettled([...lease.pending]);
    lease.active = false;
    try { await processLock?.close(); } finally {
      release();
      if (queues.get(key) === tail) queues.delete(key);
    }
  }
}
