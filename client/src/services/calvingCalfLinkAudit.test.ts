import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { clearStore, getAllRecords, saveRecord } from '../storage/repository';
import { auditCalvingCalfLinks, readCalvingCalfLinkAudit } from './calvingCalfLinkAudit';

describe('read-only calving and calf relation audit', () => {
  beforeEach(async () => {
    await clearStore('calvings');
    await clearStore('calves');
  });

  it('distinguishes reciprocal match and missing child without making changes', async () => {
    await saveRecord('calvings', { id: 'c1', cowId: '9084', actualCalvingDate: '2026-04-23',
      registeredToCalfLedger: true, calfId: '1' });
    await saveRecord('calvings', { id: 'c2', cowId: '0476', actualCalvingDate: '2026-11-11',
      registeredToCalfLedger: true, calfId: '99' });
    await saveRecord('calves', { id: 1, calfNumber: '6613', birthday: '2026-04-23', calvingId: 'c1' });
    const beforeCalves = await getAllRecords('calves');
    const beforeCalvings = await getAllRecords('calvings');
    const audit = await readCalvingCalfLinkAudit();
    expect(audit.findings.map(row => row.status)).toEqual(['linked', 'missing-calf']);
    expect(await getAllRecords('calves')).toEqual(beforeCalves);
    expect(await getAllRecords('calvings')).toEqual(beforeCalvings);
  });

  it('does not assume an ET recipient/date match proves identity', () => {
    const audit = auditCalvingCalfLinks(
      [{ id: 'et1', cowId: '0254', actualCalvingDate: '2026-08-29',
        calfId: '7', registeredToCalfLedger: true }],
      [{ id: 7, calfNumber: '6967', birthday: '2026-08-29', recipientCowId: '0254',
        calvingId: 'unrelated' }],
    );
    expect(audit.findings[0].status).toBe('reverse-mismatch');
    expect(audit.findings[0].candidateCalfIds).toEqual([7]);
  });

  it('flags calves not connected to any calving rather than deleting them', () => {
    const audit = auditCalvingCalfLinks(
      [{ id: 'c1', calfId: '1', registeredToCalfLedger: true }],
      [{ id: 1, calvingId: 'c1' }, { id: 2, calfNumber: '6891' }],
    );
    expect(audit.calvesWithoutCalving).toEqual([2]);
  });
});
