import { describe, expect, it } from 'vitest';
import { auditAnimalUidRelatedReferences } from './animalUidRelatedReferenceAudit';

const mother = { id: 1, earTag: 'M-A', name: 'Test mother', birthday: '2020-01-01' };
const a = { id: 10, calfNumber: 'C-A', name: 'Test A', birthday: '2025-01-01', calvingId: 'birth-A', syncRecordId: 'calving:birth-A' };
const b = { id: 20, calfNumber: 'C-B', name: 'Test B', birthday: '2025-02-01', syncRecordId: 'test-B' };
const sale = { calfId: '10', targetType: '子牛', targetNumber: a.calfNumber, targetName: a.name, birthday: a.birthday, status: '販売済み' };
const linked = { id: 'birth-A', cowId: mother.earTag, cowName: mother.name, cattleId: '1', calfId: '10', registeredToCalfLedger: true };
const orphan = { ...linked, id: 'birth-B', calfId: '20' };
const fixture = () => ({ cattle: [{ ...mother }], calves: [{ ...a }, { ...b }], sales: [{ ...sale }], calvings: [{ ...linked }, { ...orphan }] });

describe('read-only related reference preflight', () => {
  it('holds a registered birth without an independent child backlink even when the local ID exists', () => {
    const input = fixture();
    const original = JSON.stringify(input);
    const result = auditAnimalUidRelatedReferences(input);
    expect(result.findings.filter(r => r.relation === 'calving-calf').map(r => r.state)).toEqual(['verified','unresolved']);
    expect(result.requiresReview).toBe(true);
    expect(result.canWrite).toBe(false);
    expect(JSON.stringify(input)).toBe(original);
  });
  it('distinguishes a reused local ID and a missing local ID across two devices', () => {
    const input = fixture();
    const phone = { ...input, calves: [{ ...a, id: 30 }, { ...b, id: 10 }] };
    const pc = { ...input, calves: [{ ...a, id: 40 }, { ...b, id: 50 }] };
    expect(auditAnimalUidRelatedReferences(phone).findings[0].state).toBe('local-reference-conflict');
    expect(auditAnimalUidRelatedReferences(pc).findings[0].state).toBe('local-reference-missing');
    expect(auditAnimalUidRelatedReferences(phone).findings.filter(r => r.relation === 'calving-calf').map(r => r.state)).toEqual(['local-reference-conflict','unresolved']);
  });
  it('holds ambiguous and deleted identity candidates; never selects the numeric row', () => {
    const input = fixture();
    const held = auditAnimalUidRelatedReferences({ ...input, calves: [...input.calves, { ...a, id: 30, deletedAt: '2025-03-01' }] });
    expect(held.findings[0].state).toBe('unresolved');
    expect(held.findings.find(r => r.relation === 'calving-calf')?.state).toBe('unresolved');
  });
  it('holds duplicate local keys even if the independent identity is unique', () => {
    const input = fixture();
    const result = auditAnimalUidRelatedReferences({ ...input, calves: [...input.calves, { ...b, id: a.id }] });
    expect(result.findings[0].state).toBe('unresolved');
    expect(result.findings.find(r => r.relation === 'calving-calf')?.state).toBe('unresolved');
  });
  it('does not manufacture a link for standalone historical sales or an unregistered birth', () => {
    const input = fixture();
    const result = auditAnimalUidRelatedReferences({ ...input,
      sales: [{ ...sale, calfId: '' }], calvings: [{ ...linked, calfId: '', registeredToCalfLedger: false }] });
    expect(result.findings).toEqual([{ relation:'calving-cow', rowIndex:0, state:'verified' }]);
    expect(result.requiresReview).toBe(false);
    expect(result.canWrite).toBe(false);
  });
});
