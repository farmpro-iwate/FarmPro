/**
 * Issue #947: self-contained preview using FICTIONAL records only.
 *
 * This is intentionally NOT imported by App.tsx or any application route.
 * Never reads IndexedDB, a real login, or cloud APIs. No mutations, exports
 * or navigation controls. To view in a development sandbox, import this
 * component explicitly there; never expose it as a production feature.
 */
import { AnimalIdentityAuditPreview } from './AnimalIdentityAuditPreview';
import { prepareAnimalIdentitySnapshot } from '../services/animalSnapshotPreparation';
import { compareThreeSnapshotsWithProvenance } from '../services/animalSnapshotProvenanceAudit';
import { buildAnimalIdentityReviewReport } from '../services/animalIdentityReviewReport';

export function createFictionalAnimalIdentityReport() {
  const farmId = 'fictional-audit-farm';
  const records = [
    {
      source: 'pc' as const, capturedAt: '2026-12-02T00:00:00.000Z',
      collectionId: 'pc_fixture_001',
      calves: [
        { id: 14, calfNumber: 'TEST-6967', animalUid: 'fake-shared-uid',
          birthday: '2026-09-01', identificationNumber: '000000006967' },
        { id: 15, calfNumber: 'TEST-5555', calvingId: 'fictional-birth-a' },
      ],
    },
    {
      source: 'phone' as const, capturedAt: '2026-12-02T00:07:00.000Z',
      collectionId: 'phone_fixture_001',
      calves: [
        { id: 14, calfNumber: 'TEST-1111', animalUid: 'fake-shared-uid',
          birthday: '2026-10-01', identificationNumber: '000000001111' },
      ],
    },
    {
      source: 'cloud' as const, capturedAt: '2026-12-02T00:01:00.000Z',
      collectionId: 'cloud_fixture_001',
      calves: [
        { id: 'calving:fictional-a', calfNumber: 'TEST-6967',
          animalUid: 'fake-shared-uid', birthday: '2026-09-01',
          identificationNumber: '000000006967' },
      ],
    },
  ];
  const inputs = records.map(record => ({
    capturedAt: record.capturedAt,
    collectionId: record.collectionId,
    preparation: prepareAnimalIdentitySnapshot(farmId, record.source, record.calves, []),
  }));
  return buildAnimalIdentityReviewReport(compareThreeSnapshotsWithProvenance(inputs));
}

export function AnimalIdentityAuditFixturePreview() {
  return <AnimalIdentityAuditPreview report={createFictionalAnimalIdentityReport()} />;
}
