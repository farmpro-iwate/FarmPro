// Local-only diagnostic: no subscription, auth or receipt endpoint calls.
export type WorkerHealth = {
  update: 'checked' | 'failed' | 'unavailable';
  worker: 'current' | 'old_or_unresponsive' | 'missing' | 'updating';
  control?: 'enabled' | 'stopped' | 'missing' | 'invalid' | 'unavailable';
  receipt?: 'http_accepted' | 'communication_failed' | 'unknown';
};
const PROTOCOL = 3;
const CONTROL = ['enabled', 'stopped', 'missing', 'invalid', 'unavailable'];
const RECEIPT = ['http_accepted', 'communication_failed', 'unknown'];
function bounded<T>(work: Promise<T>, ms = 3000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('worker timeout')), ms);
    work.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
}
export async function checkPushWorkerHealth(): Promise<WorkerHealth> {
  if (typeof navigator === 'undefined' || !navigator.serviceWorker) return { update: 'unavailable', worker: 'missing' };
  let registration: ServiceWorkerRegistration | undefined;
  try { registration = await bounded(navigator.serviceWorker.getRegistration()); }
  catch { return { update: 'failed', worker: 'old_or_unresponsive' }; }
  if (!registration) return { update: 'unavailable', worker: 'missing' };
  let update: WorkerHealth['update'] = 'checked';
  try { await bounded(registration.update()); } catch { update = 'failed'; }
  if (registration.installing || registration.waiting) return { update, worker: 'updating' };
  const active = registration.active;
  if (!active) return { update, worker: 'missing' };
  const channel = new MessageChannel();
  try {
    const reply = new Promise<any>((resolve, reject) => {
      channel.port1.onmessage = event => resolve(event.data);
      channel.port1.onmessageerror = reject;
      active.postMessage({ type: 'FARMPRO_PUSH_WORKER_HEALTH' }, [channel.port2]);
    });
    const data = await bounded(reply);
    if (registration.active !== active || registration.installing || registration.waiting) return { update, worker: 'updating' };
    if (data?.protocol !== PROTOCOL) return { update, worker: 'old_or_unresponsive' };
    return { update, worker: 'current',
      control: CONTROL.includes(data.control) ? data.control : 'unavailable',
      receipt: RECEIPT.includes(data.receipt) ? data.receipt : 'unknown' };
  } catch { return { update, worker: 'old_or_unresponsive' }; }
  finally { channel.port1.close(); channel.port2.close(); }
}
