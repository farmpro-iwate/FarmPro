import {describe,it,expect,vi,afterEach} from 'vitest';
import {readLineBillingAvailability} from './lineBillingAvailability';
afterEach(()=>vi.unstubAllGlobals());
describe('LINE billing preview availability',()=>{
 it('requires explicit true from same-origin endpoint',async()=>{
  const fetcher=vi.fn().mockResolvedValue(new Response(JSON.stringify({available:true})));
  vi.stubGlobal('fetch',fetcher);expect(await readLineBillingAvailability()).toBe(true);
  expect(fetcher).toHaveBeenCalledWith('/api/auth/line/billing/availability',expect.objectContaining({cache:'no-store',credentials:'same-origin'}));
 });
 it.each([false,'true',null,undefined])('fails closed on value %s',async available=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({available}))));
  expect(await readLineBillingAvailability()).toBe(false);
 });
 it('fails closed on HTTP/network errors',async()=>{
  const fetcher=vi.fn().mockResolvedValueOnce(new Response('',{status:404})).mockRejectedValueOnce(Error('offline'));
  vi.stubGlobal('fetch',fetcher);expect(await readLineBillingAvailability()).toBe(false);expect(await readLineBillingAvailability()).toBe(false);
 });
});
