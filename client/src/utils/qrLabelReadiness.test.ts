import { describe, expect, it } from 'vitest';
import { canIssueQrForThisDevice } from './qrLabelReadiness';
import type { QrServerAnimal } from './qrPenIdentity';
import type { Cattle } from '../types/cattle';
import type { Calf } from '../types/calf';

const remote: QrServerAnimal = {
  id: 'qra1_' + 'a'.repeat(64), syncId: 'ear:9001', kind: 'cattle', earTag: '9001',
  identificationNumber: '1234567890',
  name: 'さくら', birthday: '2020-01-01', sex: '雌',
};
const local = (id: number, official = '1234567890') => ({
  id, syncId: 'ear:9001', earTag: '9001', identificationNumber: official,
  name: 'さくら', birthday: '2020-01-01', sex: '雌',
}) as unknown as Cattle;

describe('individual QR issuance readiness', () => {
  it('allows safe identity match even when device and server numeric IDs differ', () => {
    expect(canIssueQrForThisDevice(remote, [local(22)], [])).toBe(true);
  });

  it('refuses a conflicting or missing physical identity', () => {
    expect(canIssueQrForThisDevice(remote, [local(100, '9999999999')], [])).toBe(false);
    expect(canIssueQrForThisDevice(remote, [], [])).toBe(false);
    expect(canIssueQrForThisDevice(remote, [local(22), local(23)], [])).toBe(false);
    expect(canIssueQrForThisDevice({ ...remote, id: '0' }, [local(22)], [])).toBe(false);
  });

  it('never trusts a temporary tag or a colliding server record ID alone', () => {
    const calfRemote: QrServerAnimal = {
      id: 'qra1_' + 'b'.repeat(64), syncId: 'manual-calf:5', kind: 'calf', earTag: 'TEMP-005',
      name: '子牛', birthday: '2026-01-01', sex: '雌',
    };
    const calfLocal = { id: 5, calfNumber: 'TEMP-005', name: '子牛', birthday: '2026-01-01', sex: '雌' } as unknown as Calf;
    expect(canIssueQrForThisDevice(calfRemote, [], [calfLocal])).toBe(false);
  });
});
