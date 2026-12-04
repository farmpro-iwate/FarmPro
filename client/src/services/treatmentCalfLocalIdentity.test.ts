import { describe, expect, it } from 'vitest';
import { toCloudTreatment } from './treatmentSyncProtocol';

describe('verified calf identity stays on its source device', () => {
  it('never transmits device-local calf IDs or temporary keys in a treatment cloud payload', () => {
    const record = {
      id: 7, syncRecordId: 'treatment:7', targetNumber: '仮-1111', targetName: '',
      targetCalfId: '42', targetCalfNumber: 'TEMP-calving_1794356714728_bx44a9',
      treatmentDate: '2026-12-04', recordType: '投薬', medicine: '試験薬', dosage: '15mL',
      createdAt: '2026-12-04T00:00:00Z',
    };
    const before = structuredClone(record);
    const cloud = toCloudTreatment(record);
    expect(cloud).not.toHaveProperty('targetCalfId');
    expect(cloud).not.toHaveProperty('targetCalfNumber');
    expect(cloud.targetNumber).toBe('仮-1111');
    expect(cloud.medicine).toBe('試験薬');
    expect(record).toEqual(before);
  });
});
