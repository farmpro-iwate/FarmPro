export type Treatment = {
  id: number;
  syncRecordId?: string;
  cloudSyncPending?: boolean;
  treatmentCourseId?: string;
  recordType?: string;
  breedingTreatmentType?: '発情誘起処置' | '排卵誘起処置' | '発情・排卵同期化' | '黄体関連処置' | 'その他の繁殖処置' | '';
  targetNumber: string;
  /** Verified portable link; the recorded target is immutable across devices. */
  targetAnimalUid?: string;
  targetAnimalSyncId?: string;
  targetAnimalKind?: 'cattle' | 'calf';
  targetName: string;
  /** Portable verified identity, not a device-local cattle row ID. */
  targetType?: '成牛';
  targetBirthday?: string;
  targetIdentificationNumber?: string;
  /** Exact source calf record, added only for confirmed calf-card navigation. */
  targetCalfId?: string;
  targetCalfNumber?: string;
  symptom: string;
  diagnosis: string;
  diseaseMasterId?: number;
  treatmentProcedure?: string;
  treatmentProcedureMasterId?: number;
  procedurePerformer?: string;
  procedurePurpose?: string;
  procedureOutcome?: string;
  priorProcedureReference?: string;
  nextProcedureDate?: string;
  hoofAbnormality?: string;
  nextScheduledDate?: string;
  treatmentDate: string;
  medicine: string;
  dosage: string;
  medicineSource?: '' | 'farm_stock' | 'veterinarian';
  medicineInventoryMovementId?: string;
  medicineInventoryBatchKey?: string;
  medicineInventoryQuantity?: number;
  medicineCost?: string;
  medicalFee?: string;
  withdrawalEndDate: string;
  veterinarian: string;
  progress: string;
  note: string;
  sourceScheduleId?: string;
  synchronizationProgramId?: string;
  synchronizationProgramName?: string;
  createdAt?: string;
  updatedAt?: string;
};

export type TreatmentInput = {
  treatmentCourseId?: string;
  recordType?: string;
  breedingTreatmentType?: '発情誘起処置' | '排卵誘起処置' | '発情・排卵同期化' | '黄体関連処置' | 'その他の繁殖処置' | '';
  targetNumber: string;
  /** Verified portable link; the recorded target is immutable across devices. */
  targetAnimalUid?: string;
  targetAnimalSyncId?: string;
  targetAnimalKind?: 'cattle' | 'calf';
  targetName: string;
  /** Portable verified identity, not a device-local cattle row ID. */
  targetType?: '成牛';
  targetBirthday?: string;
  targetIdentificationNumber?: string;
  /** Exact source calf record, added only for confirmed calf-card navigation. */
  targetCalfId?: string;
  targetCalfNumber?: string;
  symptom: string;
  diagnosis: string;
  diseaseMasterId?: number;
  treatmentProcedure?: string;
  treatmentProcedureMasterId?: number;
  procedurePerformer?: string;
  procedurePurpose?: string;
  procedureOutcome?: string;
  priorProcedureReference?: string;
  nextProcedureDate?: string;
  hoofAbnormality?: string;
  nextScheduledDate?: string;
  treatmentDate: string;
  medicine: string;
  dosage: string;
  medicineSource?: '' | 'farm_stock' | 'veterinarian';
  medicineInventoryMovementId?: string;
  medicineInventoryBatchKey?: string;
  medicineInventoryQuantity?: number;
  medicineCost?: string;
  medicalFee?: string;
  withdrawalEndDate: string;
  veterinarian: string;
  progress: string;
  note: string;
  sourceScheduleId?: string;
  synchronizationProgramId?: string;
  synchronizationProgramName?: string;
};
