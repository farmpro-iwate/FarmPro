import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkPushWorkerHealth } from './pushWorkerHealth';
const active = (data: object) => ({ postMessage: (_message: unknown, ports: MessagePort[]) => ports[0].postMessage(data) });
function setRegistration(registration: object | undefined) {
  vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => registration } });
}
describe('local worker health', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('distinguishes missing and waiting workers', async () => {
    setRegistration(undefined);
    expect(await checkPushWorkerHealth()).toEqual({ update: 'unavailable', worker: 'missing' });
    setRegistration({ update: async () => {}, waiting: {} });
    expect(await checkPushWorkerHealth()).toEqual({ update: 'checked', worker: 'updating' });
  });
  it('reports old protocol without trusting its fields', async () => {
    setRegistration({ update: async () => {}, active: active({ protocol: 2, control: 'enabled' }) });
    expect(await checkPushWorkerHealth()).toEqual({ update: 'checked', worker: 'old_or_unresponsive' });
  });
  it('separates update failure from current worker and receipt failure', async () => {
    setRegistration({ update: async () => { throw Error('offline'); }, active: active({ protocol: 3, control: 'enabled', receipt: 'communication_failed' }) });
    expect(await checkPushWorkerHealth()).toEqual({ update: 'failed', worker: 'current', control: 'enabled', receipt: 'communication_failed' });
  });
  it('never exposes arbitrary diagnostic fields', async () => {
    setRegistration({ update: async () => {}, active: active({ protocol: 3, control: 'secret', receipt: 'secret', endpoint: 'secret' }) });
    expect(await checkPushWorkerHealth()).toEqual({ update: 'checked', worker: 'current', control: 'unavailable', receipt: 'unknown' });
  });
});
