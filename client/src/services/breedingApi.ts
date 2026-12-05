import {
  getAllRecords,
  getRecordById,
  saveRecord,
} from '../storage/repository';
import { createMaster, getMasterList } from './masterApi';
import type { StoredRecord } from '../storage/types';
import type { Breeding, BreedingInput } from '../types/breeding';
import type { MasterCategory } from '../types/master';
import { saveBreedingWithEmbryoInventory, deleteBreedingWithEmbryoInventory } from './breedingInventoryLink';

type StoredBreeding = Breeding & StoredRecord & {
  id: string | number;
  recordKind?: 'standard';
};

function createRecordId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  return `breeding-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function isStandardBreeding(record: StoredRecord): record is StoredBreeding {
  if (record.recordKind === 'standard') return true;

  return 'cowEarTag' in record || 'breedingMethod' in record;
}

async function resolveMasterId(
  category: MasterCategory,
  name: string,
  currentId?: number,
): Promise<number | undefined> {
  const normalizedName = name.trim();
  if (!normalizedName) return undefined;
  if (currentId) return currentId;

  const masters = await getMasterList(category);
  const existing = masters.find(
    (master) => master.name.trim().toLocaleLowerCase() === normalizedName.toLocaleLowerCase(),
  );
  if (existing) return existing.id;

  const created = await createMaster({ category, name: normalizedName });
  return created.id;
}

async function withResolvedBreedingMasters(input: BreedingInput): Promise<BreedingInput> {
  if (input.breedingMethod !== '種付') return input;

  const bullName = input.bullName.trim();
  const inseminatorName = input.inseminatorName.trim();
  const bullMasterId = await resolveMasterId('sire', bullName, input.bullMasterId);
  const inseminatorMasterId = await resolveMasterId('inseminator', inseminatorName, input.inseminatorMasterId);

  return {
    ...input,
    bullName,
    bullMasterId,
    inseminatorName,
    inseminatorMasterId,
  };
}

export async function getBreedingList(): Promise<Breeding[]> {
  const records = await getAllRecords<StoredRecord>('breedings');
  return records.filter(isStandardBreeding);
}

export async function getBreeding(id: string | number): Promise<Breeding> {
  const record = await getRecordById<StoredRecord>('breedings', id);

  if (!record || !isStandardBreeding(record)) {
    throw new Error('指定された繁殖記録が見つかりません。');
  }

  return record;
}

export async function createBreeding(input: BreedingInput): Promise<Breeding> {
  const resolvedInput = await withResolvedBreedingMasters(input);
  const record: StoredBreeding = {
    ...resolvedInput,
    id: createRecordId(),
    recordKind: 'standard',
  };

  if (record.breedingMethod === '受精卵移植' && record.breedingStatus === '移植実施') {
    return saveBreedingWithEmbryoInventory(record.id, record, record.embryoInventoryBatchKey || '', { create: true });
  }

  return saveRecord('breedings', record);
}

export async function updateBreeding(
  id: string | number,
  input: BreedingInput,
): Promise<Breeding> {
  const existing = await getRecordById<StoredRecord>('breedings', id);

  if (!existing || !isStandardBreeding(existing)) {
    throw new Error('更新する繁殖記録が見つかりません。');
  }

  const linkedDiagnosisExpense = await getRecordById<{ id: string; sourceType?: string; sourceRecordId?: string }>(
    'expenses', 'pregnancy-check:' + String(id),
  );
  if (linkedDiagnosisExpense) {
    // Diagnosis cost is authoritative in PregnancyCheckEdit. Other breeding
    // editors must not change the diagnosis date/result without updating the
    // linked expense in the same transaction.
    if (linkedDiagnosisExpense.sourceType !== 'pregnancy-check' ||
        linkedDiagnosisExpense.sourceRecordId !== String(id)) {
      throw new Error('妊娠鑑定費用の連携情報が一致しません。記録は変更せず、経費一覧を確認してください。');
    }
    if ((input.pregnancyCheckDate || '') !== ((existing as Breeding).pregnancyCheckDate || '') ||
        (input.pregnancyResult || '') !== ((existing as Breeding).pregnancyResult || '') ||
        (input.pregnancyCheckCost || '') !== ((existing as Breeding).pregnancyCheckCost || '')) {
      throw new Error('経費と連動した妊娠鑑定は、妊娠鑑定の編集画面から変更してください。');
    }
  }

  // Never let the ordinary breeding form change the status of a calving-linked
  // cycle. Historical records may have only the reverse calving.breedingId link.
  if (input.breedingStatus !== (existing as Breeding).breedingStatus) {
    const linkedCalvings = await getAllRecords<{ id: string; breedingId?: string | number }>('calvings');
    if (Boolean((existing as Breeding & { calvingId?: string }).calvingId) ||
        linkedCalvings.some((calving) =>
          calving.breedingId != null && String(calving.breedingId) === String(id))) {
      throw new Error('分娩記録と連携した繁殖状態は変更できません。分娩記録と個体履歴を確認してください。');
    }
  }

  const resolvedInput = await withResolvedBreedingMasters(input);

  if ((existing as Breeding).embryoInventoryMovementId ||
      (resolvedInput.breedingMethod === '受精卵移植' && resolvedInput.breedingStatus === '移植実施')) {
    return saveBreedingWithEmbryoInventory(id, resolvedInput, resolvedInput.embryoInventoryBatchKey || '');
  }

  return saveRecord('breedings', {
    ...existing,
    ...resolvedInput,
    id,
    recordKind: 'standard',
    createdAt: existing.createdAt,
  } as StoredBreeding);
}

export async function deleteBreeding(id: string | number): Promise<void> {
  const existing = await getRecordById<StoredRecord>('breedings', id);

  if (!existing || !isStandardBreeding(existing)) {
    throw new Error('削除する繁殖記録が見つかりません。');
  }

  await deleteBreedingWithEmbryoInventory(id);
}
