import { beforeEach, describe, expect, it, vi } from 'vitest';
import { matchFeedQrMaster, resolveFeedQr, revalidateFeedQr, stageFeedQrDraft, getFeedQrDraft, clearFeedQrDraft } from './feedQrApi';
import { buildFeedQrLabelUrl } from '../utils/feedQrPayload';
import { parseFarmProQrScan } from '../utils/qrScanPayload';
import { createFarmProQrMatrix } from '../utils/qrCodeMatrix';
const mocks=vi.hoisted(()=>({auth:vi.fn(),token:vi.fn(),master:vi.fn(),receive:vi.fn(),request:vi.fn()}));
vi.mock('./authClient',()=>({getStoredAuthUser:mocks.auth,getAuthToken:mocks.token}));
vi.mock('./masterApi',()=>({getMasterList:mocks.master,getMasterListForPageOpen:mocks.receive}));
const at='2026-12-01T00:00:00.000Z';
const identity={id:'master:feed:one',name:'自家製乾草',createdAt:at};
const row={id:17,category:'feed' as const,name:identity.name,active:true,createdAt:at,updatedAt:at,syncId:identity.id,cloudUpdatedAt:at};
const qr='fpfeed1_'+'A'.repeat(43);
describe('feed QR identity and read-only handoff',()=>{
  beforeEach(()=>{
    vi.resetAllMocks();
    mocks.auth.mockReturnValue({id:'owner',farmId:'farm-one',active:true,role:'owner',plan:'standard'});
    mocks.token.mockReturnValue('auth');
    mocks.master.mockResolvedValue([row]);
    mocks.receive.mockResolvedValue([row]);
    vi.stubGlobal('fetch',mocks.request);
    mocks.request.mockImplementation(async()=>({ok:true,json:async()=>identity}));
  });
  it('requires unique cloud identity, not the local numeric ID or name alone',()=>{
    expect(matchFeedQrMaster(identity,[row])).toEqual(row);
    for(const candidate of [{...row,syncId:undefined},{...row,createdAt:'2026-12-22T00:00:00Z'},
      {...row,active:false},{...row,masterSyncPending:true},{...row,masterSyncFreeEditPending:true}])
      expect(matchFeedQrMaster(identity,[candidate])).toBeNull();
    expect(matchFeedQrMaster(identity,[row,{...row,id:18,syncId:'other'}])).toBeNull();
  });
  it('checks server label again and rejects revoked or changed master before save',async()=>{
    const result=await resolveFeedQr(qr);
    await revalidateFeedQr(result);
    mocks.request.mockImplementationOnce(async()=>({ok:false,json:async()=>({message:'無効'})}));
    await expect(revalidateFeedQr(result)).rejects.toThrow('無効');
    mocks.master.mockResolvedValue([{...row,name:'別飼料'}]);
    await expect(revalidateFeedQr(result)).rejects.toThrow();
  });
  it('can receive the exact synced master on a second device without inventing one',async()=>{
    mocks.master.mockResolvedValue([]);
    expect((await resolveFeedQr(qr)).feed).toEqual(identity);
    expect(mocks.receive).toHaveBeenCalledTimes(1);
    mocks.receive.mockResolvedValue([{...row,syncId:'different'}]);
    await expect(resolveFeedQr(qr)).rejects.toThrow('照合');
  });
  it('keeps the draft in memory, binds the selected direction and rejects a changed account',async()=>{
    const result=await resolveFeedQr(qr);
    const id=stageFeedQrDraft(result,'in');
    expect(getFeedQrDraft(id,'in')).toEqual(result);
    expect(getFeedQrDraft(id,'out')).toBeNull();
    expect(getFeedQrDraft('wrong','in')).toBeNull();
    mocks.token.mockReturnValue('changed');
    expect(getFeedQrDraft(id,'in')).toBeNull();
    await expect(revalidateFeedQr(result)).rejects.toThrow();
    clearFeedQrDraft(id);
  });
  it('prints only the opaque token, same-origin, including the approved isolated service URL',()=>{
    for (const origin of ['https://app.farmpro-app.jp','https://farmpro-feed-barcode-test-20261222.onrender.com']) {
      const url=buildFeedQrLabelUrl(qr,origin);
      expect(url).not.toContain(identity.name);
      expect(url).not.toContain(identity.id);
      expect(parseFarmProQrScan(url,origin)).toBe(qr);
      expect(createFarmProQrMatrix(url)).toHaveLength(41);
    }
    expect(parseFarmProQrScan('https://other.example/qr-management/scan?token='+qr,'https://app.farmpro-app.jp')).toBeNull();
    expect(()=>buildFeedQrLabelUrl(qr,'http://evil.example')).toThrow();
  });
});
