import type { AnimalLifecycle } from './animalLifecycle';

export type CalfStatus = '販売予定' | '販売済み' | '育成中' | '繁殖候補として留保' | '牛台帳へ移行済み' | '死亡・その他';
export type FeedingMethod = '人工哺育' | '母乳哺育' | '混合哺育';
export type WeaningStatus = '離乳前' | '離乳済み';

export type Calf = {
  /** Internal immutable identity; legacy rows may not have one. */
  animalUid?: string;
  lifecycle?: AnimalLifecycle;
  id: number;
  calfNumber: string;
  temporaryCalfNumber?: string;
  identificationNumber: string;
  name: string;
  birthday: string;
  sex: string;
  motherName: string;
  motherCowId?: string;
  motherCowName?: string;
  breedingMethod?: string;
  breedingId?: string;
  recipientCowId?: string;
  recipientCowName?: string;
  geneticMotherCowId?: string;
  geneticMotherCowName?: string;
  sireName?: string;
  calvingId?: string;
  startWeight: number;
  currentWeight: number;
  elapsedDays: number;
  milkAmount: number;
  starterAmount: number;
  feedingMethod: FeedingMethod;
  weaningPlannedDate: string;
  weaningDate: string;
  weaningStatus: WeaningStatus;
  weaningWeight: number;
  weaningStarterAmount: number;
  milkEndDate: string;
  /** Day the calf was separated from its dam, independent of milk weaning. */
  motherSeparationDate?: string;
  managementStatus: CalfStatus;
  promotedCattleId?: number;
  promotedAt?: string;
  note: string;
  createdAt?: string;
  updatedAt?: string;
};

export type CalfInput = {
  lifecycle?: AnimalLifecycle;
  calfNumber: string;
  identificationNumber: string;
  name: string;
  birthday: string;
  sex: string;
  motherName: string;
  motherCowId?: string;
  motherCowName?: string;
  breedingMethod?: string;
  breedingId?: string;
  recipientCowId?: string;
  recipientCowName?: string;
  geneticMotherCowId?: string;
  geneticMotherCowName?: string;
  sireName: string;
  startWeight: number;
  currentWeight: number;
  elapsedDays: number;
  milkAmount: number;
  starterAmount: number;
  feedingMethod: FeedingMethod;
  weaningPlannedDate: string;
  weaningDate: string;
  weaningStatus: WeaningStatus;
  weaningWeight: number;
  weaningStarterAmount: number;
  milkEndDate: string;
  /** Day the calf was separated from its dam, independent of milk weaning. */
  motherSeparationDate?: string;
  managementStatus: CalfStatus;
  note: string;
};
