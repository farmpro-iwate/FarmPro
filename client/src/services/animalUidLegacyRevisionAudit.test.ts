import { describe, expect, it } from 'vitest';
import { auditAnimalUidLegacyRevision, type FullMigrationSnapshot } from './animalUidLegacyRevisionAudit';
import { planAnimalUidMigration } from './animalUidMigrationPlan';

const at = '2026-01-01T00:00:00.000Z';
const capturedAt = '2026-01-02T00:00:00.000Z';
const farmId = 'synthetic-farm';
const id = 'stable-synthetic-1';
const fields = { identificationNumber: '0000000001', birthday: '2024-01-01', createdAt: at,
  updatedAt: at, cloudUpdatedAt: at, name: 'synthetic animal', note: 'synthetic record',
  importedOffspringHistory: [{ year: 2025, details: { sex: 'female', weight: 32 } }] };
function fixture(ledger: 'cattle' | 'calves' = 'cattle'): FullMigrationSnapshot[] {
  return (['pc', 'phone', 'cloud'] as const).map((source, index) => ({
    source, farmId, capturedAt, complete: true, payloadScope: 'full-raw-records',
    cattle: [], calves: [], [ledger]: [{ ...structuredClone(fields),
      id: source === 'cloud' ? id : index + 1,
      ...(source !== 'cloud' ? (ledger === 'cattle' ? { syncId: id } : { syncRecordId: id }) : { legacyId: 4 }),
    }],
  }));
}
const find = (s: FullMigrationSnapshot[], ledger: 'cattle'|'calves' = 'cattle', index=0) => s[index][ledger][0];
const audit = (s: FullMigrationSnapshot[]) => auditAnimalUidLegacyRevision(farmId, s);
describe('legacy revision evidence is read-only and fails closed', () => {
  it.each(['cattle','calves'] as const)('corroborates %s only for independent full identical snapshots', ledger => {
    const s = fixture(ledger);
    const before = structuredClone(s);
    const plan = planAnimalUidMigration(farmId, s);
    expect(plan.groups[0].status).toBe('blocked');
    const result = audit(s);
    expect(result.findings[0]).toMatchObject({ status: 'corroborated-review-only', reasons: [] });
    expect(result).toMatchObject({canWrite: false, canAcknowledgeSync: false, canAssignUid: false});
    expect(s).toEqual(before);
    expect(planAnimalUidMigration(farmId,s)).toEqual(plan);
  });
  it('accepts order differences in nested object fields, not array order', () => {
    const s=fixture();
    find(s).importedOffspringHistory=[{details:{weight:32,sex:'female'},year:2025}];
    expect(audit(s).findings[0].status).toBe('corroborated-review-only');
    find(s).importedOffspringHistory=[{details:{weight:32,sex:'female'},year:2025},{year:2026}];
    expect(audit(s).findings[0].reasons).toContain('content-not-identical');
  });
  it.each([
    ['cloudUpdatedAt','2026-01-01T00:00:01.000Z','revision-not-identical'],
    ['cloudUpdatedAt',undefined,'revision-not-identical'],
    ['cloudUpdatedAt','bad','revision-not-identical'],
    ['updatedAt','2026-01-01T00:00:01.000Z','updated-at-not-identical'],
    ['note','changed','content-not-identical'],
    ['note',null,'content-not-identical'],
    ['newUnknownBusinessField',true,'content-not-identical'],
    ['cloudSyncPending',true,'explicit-pending-or-sync-metadata'],
    ['animalSyncBase',null,'explicit-pending-or-sync-metadata'],
    ['syncWarning','warning','explicit-pending-or-sync-metadata'],
    ['createdAt',undefined,'full-payload-not-confirmed'],
  ] as const)('holds when %s is different or unconfirmed', (key,value,reason)=>{
    const s=fixture(); find(s)[key]=value;
    expect(audit(s).findings[0]).toMatchObject({status:'blocked', reasons:expect.arrayContaining([reason])});
  });
  it('does not use future revisions even when all timestamps agree',()=>{
    const s=fixture(); for(const row of s) row.cattle[0].cloudUpdatedAt='2027-01-01T00:00:00.000Z';
    expect(audit(s).findings[0].reasons).toContain('revision-not-identical');
  });
  it('does not accept missing field and empty value as equivalent',()=>{
    const s=fixture(); delete find(s).note; find(s,'cattle',1).note='';
    expect(audit(s).findings[0].reasons).toContain('content-not-identical');
  });
  it('rejects non-JSON values rather than discarding data',()=>{
    const s=fixture();find(s).extra=new Date(at);
    expect(audit(s).findings[0].reasons).toContain('invalid-payload');
  });
  it('rejects sparse arrays',()=>{const s=fixture();find(s).extra=Array(1);
    expect(audit(s).findings[0].reasons).toContain('invalid-payload');});
  it('rejects missing source, different farm, incomplete and projected snapshots',()=>{
    const s=fixture();
    expect(()=>audit(s.slice(0,2))).toThrow();
    expect(()=>audit([{...s[0],farmId:'another'},s[1],s[2]])).toThrow();
    expect(()=>audit([{...s[0],complete:false},s[1],s[2]])).toThrow();
    expect(()=>audit([{...s[0],payloadScope:'projected' as never},s[1],s[2]])).toThrow();
  });
  it('never clears original conflict, deletion or duplicate blockers',()=>{
    for(const change of ['deleted','wrong-id','duplicate','promotion'] as const){
      const s=fixture();
      if(change==='deleted') find(s,'cattle',2).deletedAt=at;
      if(change==='wrong-id') find(s).syncId='unrelated';
      if(change==='duplicate') s[1].cattle=[...s[1].cattle,{...find(s,'cattle',1),id:99}];
      if(change==='promotion') find(s).sourceCalfId=8;
      expect(audit(s).findings.every(x=>x.status!=='corroborated-review-only')).toBe(true);
    }
  });
  it('does not promote weak transport aliases even if both payloads match',()=>{
    const s=fixture();find(s).syncId='ear:1';find(s,'cattle',1).syncId='ear:1';find(s,'cattle',2).id='ear:1';
    expect(audit(s).findings.every(x=>x.status!=='corroborated-review-only')).toBe(true);
  });
});
