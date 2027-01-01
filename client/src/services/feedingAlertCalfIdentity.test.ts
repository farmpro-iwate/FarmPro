import { describe, expect, it } from 'vitest';
import { feedingAlertCalfLink, resolveFeedingAlertCalf } from './feedingAlertCalfIdentity';

const a = { id: 1, animalUid: '10000000-0000-4000-8000-000000000001', syncRecordId: 'manual-calf:one' };
const b = { id: 2, animalUid: '10000000-0000-4000-8000-000000000002', syncRecordId: 'manual-calf:two' };
describe('portable feeding action identity', () => {
  it('resolves a different recipient ID without matching local numbers', () => {
    const received = { ...a, id: 99 };
    expect(resolveFeedingAlertCalf(feedingAlertCalfLink(a), [b, received])).toBe(received);
  });
  it('does not use local IDs nor names, or manufacture a portable key', () => {
    expect(feedingAlertCalfLink({ id: 1, syncRecordId: 'local-calf:1' })).toEqual({});
    expect(feedingAlertCalfLink({ id: 1, syncRecordId: 'calving:123' })).toEqual({});
    expect(resolveFeedingAlertCalf({}, [a])).toBeUndefined();
    expect(resolveFeedingAlertCalf({ calfSyncRecordId: 'local-calf:1' }, [a])).toBeUndefined();
  });
  it('holds unknown, malformed, conflicting, or duplicate UID and portable keys', () => {
    expect(resolveFeedingAlertCalf({ calfAnimalUid: 'wrong' }, [a])).toBeUndefined();
    expect(resolveFeedingAlertCalf({ calfAnimalUid: b.animalUid }, [a])).toBeUndefined();
    expect(resolveFeedingAlertCalf({ calfAnimalUid: a.animalUid, calfSyncRecordId: b.syncRecordId }, [a,b])).toBeUndefined();
    expect(resolveFeedingAlertCalf(feedingAlertCalfLink(a), [a, {...b, animalUid: a.animalUid}])).toBeUndefined();
    expect(resolveFeedingAlertCalf(feedingAlertCalfLink(a), [a, {...b, syncRecordId: a.syncRecordId}])).toBeUndefined();
  });
  it('allows portable cloud-key-only legacy calf and valid UID-only calf', () => {
    expect(resolveFeedingAlertCalf({ calfSyncRecordId: a.syncRecordId }, [a,b])).toBe(a);
    expect(resolveFeedingAlertCalf({ calfAnimalUid: b.animalUid }, [a,b])).toBe(b);
  });
});
