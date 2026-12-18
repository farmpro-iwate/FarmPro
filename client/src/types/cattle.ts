import type { AnimalLifecycle } from './animalLifecycle';

export type CattleStage = '育成牛' | '繁殖牛';
export type CattleSex = '雌' | '雄' | '去勢';
export type CattleAcquisitionMethod = 'purchased-calf' | 'purchased-pregnant' | 'retained';

export type ImportedOffspringHistory = {
  parity: string;
  name: string;
  birthday: string;
  sex?: '' | CattleSex;
  sire: string;
  calvingIntervalDays?: string;
  salePrice?: string;
};

export type Cattle = {
  /** Internal immutable identity; legacy rows may not have one. */
  animalUid?: string;
  lifecycle?: AnimalLifecycle;
  id: number;
  earTag: string;
  identificationNumber?: string;
  name: string;
  birthday: string;
  sex: CattleSex;
  sire: string;
  dam: string;
  parity: number;
  blvStatus: string;
  stage?: CattleStage;
  sourceCalfId?: number;
  /** Stable source ledger ID, verified together with animalUid. */
  sourceCalfSyncId?: string;
  acquisitionMethod?: CattleAcquisitionMethod;
  acquisitionDate?: string;
  acquisitionPrice?: number;
  acquisitionCost?: number;
  note: string;
  registrationNumber?: string;
  sourceReferenceNumber?: string;
  maternalSire?: string;
  maternalGrandSire?: string;
  importedOffspringHistory?: ImportedOffspringHistory[];
  importSourceFileName?: string;
  importSourceType?: 'ai-document';
  createdAt?: string;
  updatedAt?: string;
};

export type CattleInput = {
  lifecycle?: AnimalLifecycle;
  earTag: string;
  identificationNumber: string;
  name: string;
  birthday: string;
  sex: CattleSex;
  sire: string;
  dam: string;
  parity: number;
  blvStatus: string;
  stage?: CattleStage;
  sourceCalfId?: number;
  acquisitionMethod?: CattleAcquisitionMethod;
  acquisitionDate?: string;
  acquisitionPrice?: number;
  acquisitionCost?: number;
  note: string;
  registrationNumber?: string;
  sourceReferenceNumber?: string;
  maternalSire?: string;
  maternalGrandSire?: string;
  importedOffspringHistory?: ImportedOffspringHistory[];
  importSourceFileName?: string;
  importSourceType?: 'ai-document';
};
