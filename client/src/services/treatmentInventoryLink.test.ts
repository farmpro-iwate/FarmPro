import 'fake-indexeddb/auto';
Object.defineProperty(globalThis, 'window', { value: globalThis, writable: true });

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearStore, deleteRecord, getAllRecords, saveRecord } from '../storage/repository';
import { createSupplyMovement, getSupplyBatches, getSupplyMovements, type SupplyInput } from './supplyInventoryApi';
import { deleteTreatmentWithMedicineSource, saveTreatmentWithMedicineSource } from './treatmentInventoryLink';
import { createTreatment, deleteTreatment } from './treatmentApi';
import type { TreatmentInput } from '../types/treatment';
import { openFarmProDatabase } from '../storage/db';

const medicine: SupplyInput = {
  kind: '医薬品', action: '購入', date: '2026-10-27',
  itemName: '試験用薬品', lotNumber: 'LOT001', quantity: 10, unit: '本',
  expiryDate: '2027-10-27', supplier: 'JA', storageLocation: '冷蔵庫',
  donorCow: '', sire: '', grade: '', cowEarTag: '', unitPrice: 200,
  amount: 2000, paymentMethod: '現金', note: '',
};

const treatment: TreatmentInput = {
  targetNumber: '1234', targetName: 'テスト牛', recordType: '治療',
  symptom: '発熱', diagnosis: '', treatmentProcedure: '', treatmentDate: '2026-10-28',
  medicine: '試験用薬品', dosage: '1本', withdrawalEndDate: '2026-11-10',
  veterinarian: '獣医師A', progress: '治療中', note: '',
};

describe('treatment medicine source & stock', () => {
  beforeEach(async () => {
    await clearStore('treatments');
    await clearStore('supplyInventory');
    await clearStore('expenses');
  });

  it('creates two no-medicine treatments safely with identical timestamps', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1761600000000);
    try {
      const [first, second] = await Promise.all([
        createTreatment({ ...treatment, medicine: '', targetNumber: '1001' }),
        createTreatment({ ...treatment, medicine: '', targetNumber: '1002' }),
      ]);
      expect(first.id).not.toBe(second.id);
      const records = await getAllRecords('treatments');
      expect(records).toHaveLength(2);
      expect(records.map((item) => item.targetNumber).sort()).toEqual(['1001', '1002']);
    } finally {
      clock.mockRestore();
    }
  });

  it('creates two linked medicine treatments safely with identical timestamps', async () => {
    await createSupplyMovement(medicine, false);
    const key = getSupplyBatches(await getSupplyMovements(), '医薬品')[0].key;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1761600000000);
    try {
      const [first, second] = await Promise.all([
        saveTreatmentWithMedicineSource(
          { ...treatment, targetNumber: '1001' },
          { source: 'farm_stock', batchKey: key, quantity: 1 },
        ),
        saveTreatmentWithMedicineSource(
          { ...treatment, targetNumber: '1002' },
          { source: 'farm_stock', batchKey: key, quantity: 1 },
        ),
      ]);
      expect(first.id).not.toBe(second.id);
      expect(first.medicineInventoryMovementId).not.toBe(second.medicineInventoryMovementId);
      expect((await getAllRecords('treatments'))).toHaveLength(2);
      expect((await getSupplyMovements()).filter((row) => row.action === '使用')).toHaveLength(2);
      expect(getSupplyBatches(await getSupplyMovements(), '医薬品')[0].balance).toBe(8);
    } finally {
      clock.mockRestore();
    }
  });

  it('persists an explicitly linked additional medication and stock withdrawal across reload', async () => {
    await createSupplyMovement(medicine, true);
    const original = await saveTreatmentWithMedicineSource(
      { ...treatment, medicine: '', dosage: '', medicineSource: '', progress: '治療中' },
      { source: '', batchKey: '', quantity: 0 },
    );
    const key = getSupplyBatches(await getSupplyMovements(), '医薬品')[0].key;
    const extra = await saveTreatmentWithMedicineSource(
      {
        ...treatment,
        recordType: '投薬', progress: '', treatmentDate: '2026-10-29',
        treatmentCourseId: original.syncRecordId || `treatment:${original.id}`,
        medicineCost: '', medicalFee: '',
      },
      { source: 'farm_stock', batchKey: key, quantity: 2 },
    );
    const persisted = await getAllRecords('treatments');
    expect(persisted).toHaveLength(2);
    const linked = persisted.find(row => row.id === extra.id);
    expect(linked?.treatmentCourseId).toBe(original.syncRecordId || `treatment:${original.id}`);
    expect(linked?.medicineInventoryMovementId).toBeTruthy();
    expect(linked?.medicineInventoryQuantity).toBe(2);
    expect(getSupplyBatches(await getSupplyMovements(), '医薬品')[0].balance).toBe(8);
    const movements = await getSupplyMovements();
    expect(movements.filter(row => row.action === '使用' && row.cowEarTag === '1234')).toHaveLength(1);
    // Stock purchase expense stays recorded once; using purchased stock does not rebook it.
    expect(await getAllRecords('expenses')).toHaveLength(1);
    // Open a separate IndexedDB connection to verify the committed transaction
    // remains readable independently of the repository's cached connection.
    const active = await openFarmProDatabase();
    const independent = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(active.name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const reopened = await new Promise<{ treatments: any[]; stock: any[]; expenses: any[] }>((resolve, reject) => {
        const tx = independent.transaction(['treatments', 'supplyInventory', 'expenses'], 'readonly');
        const treatmentsRequest = tx.objectStore('treatments').getAll();
        const stockRequest = tx.objectStore('supplyInventory').getAll();
        const expensesRequest = tx.objectStore('expenses').getAll();
        tx.oncomplete = () => resolve({
          treatments: treatmentsRequest.result,
          stock: stockRequest.result,
          expenses: expensesRequest.result,
        });
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      expect(reopened.treatments).toHaveLength(2);
      expect(reopened.treatments.find(row => row.id === extra.id)?.treatmentCourseId)
        .toBe(original.syncRecordId || `treatment:${original.id}`);
      expect(reopened.stock.filter(row => row.action === '使用')).toHaveLength(1);
      expect(getSupplyBatches(reopened.stock, '医薬品')[0].balance).toBe(8);
      expect(reopened.expenses).toHaveLength(1);
    } finally {
      independent.close();
    }
  });

  it('farm stock consumption reduces stock, editing adjusts instead of duplicating', async () => {
    await createSupplyMovement(medicine, false);
    const key = getSupplyBatches(await getSupplyMovements(), '医薬品')[0].key;
    const first = await saveTreatmentWithMedicineSource(treatment, { source: 'farm_stock', batchKey: key, quantity: 2 });
    expect(getSupplyBatches(await getSupplyMovements(), '医薬品')[0].balance).toBe(8);
    await saveTreatmentWithMedicineSource(treatment, { source: 'farm_stock', batchKey: key, quantity: 3 }, first.id);
    expect(getSupplyBatches(await getSupplyMovements(), '医薬品')[0].balance).toBe(7);
    expect((await getSupplyMovements()).filter((row) => row.action === '使用')).toHaveLength(1);
  });

  it('vet supplied medication neither reduces stock nor creates an expense', async () => {
    await createSupplyMovement(medicine, false);
    const record = await saveTreatmentWithMedicineSource(treatment, { source: 'veterinarian', batchKey: '', quantity: 0 });
    expect(record.medicineSource).toBe('veterinarian');
    expect(getSupplyBatches(await getSupplyMovements(), '医薬品')[0].balance).toBe(10);
    expect(await getAllRecords('expenses')).toHaveLength(0);
  });

  it('switching to vet source reverses previous farm stock use', async () => {
    await createSupplyMovement(medicine, false);
    const key = getSupplyBatches(await getSupplyMovements(), '医薬品')[0].key;
    const first = await saveTreatmentWithMedicineSource(treatment, { source: 'farm_stock', batchKey: key, quantity: 2 });
    await saveTreatmentWithMedicineSource(treatment, { source: 'veterinarian', batchKey: '', quantity: 0 }, first.id);
    expect(getSupplyBatches(await getSupplyMovements(), '医薬品')[0].balance).toBe(10);
  });

  it('deleting a treatment restores inventory without deleting other entries', async () => {
    await createSupplyMovement(medicine, false);
    const key = getSupplyBatches(await getSupplyMovements(), '医薬品')[0].key;
    const first = await saveTreatmentWithMedicineSource(treatment, { source: 'farm_stock', batchKey: key, quantity: 2 });
    await deleteTreatmentWithMedicineSource(first.id);
    expect(getSupplyBatches(await getSupplyMovements(), '医薬品')[0].balance).toBe(10);
    expect(await getAllRecords('treatments')).toHaveLength(0);
  });

  it('public treatment deletion restores only linked usage and preserves purchase expense', async () => {
    await createSupplyMovement(medicine, true);
    const key = getSupplyBatches(await getSupplyMovements(), '医薬品')[0].key;
    const first = await saveTreatmentWithMedicineSource(treatment, { source: 'farm_stock', batchKey: key, quantity: 2 });
    const second = await saveTreatmentWithMedicineSource({ ...treatment, targetNumber: '5678' }, { source: 'farm_stock', batchKey: key, quantity: 1 });
    const expensesBefore = await getAllRecords('expenses');
    expect(expensesBefore).toHaveLength(1);
    await deleteTreatment(first.id);
    const movements = await getSupplyMovements();
    expect(getSupplyBatches(movements, '医薬品')[0].balance).toBe(9);
    expect(movements.filter((row) => row.action === '購入')).toHaveLength(1);
    expect(movements.filter((row) => row.action === '使用')).toHaveLength(1);
    expect(movements.find((row) => row.id === second.medicineInventoryMovementId)).toBeDefined();
    expect(await getAllRecords('expenses')).toEqual(expensesBefore);
    expect((await getAllRecords('treatments')).map((row) => row.id)).toEqual([second.id]);
  });

  it('preserves treatment when linked stock history is missing', async () => {
    await createSupplyMovement(medicine, false);
    const key = getSupplyBatches(await getSupplyMovements(), '医薬品')[0].key;
    const saved = await saveTreatmentWithMedicineSource(treatment, { source: 'farm_stock', batchKey: key, quantity: 2 });
    const movement = (await getSupplyMovements()).find((row) => row.action === '使用');
    expect(movement).toBeDefined();
    await deleteRecord('supplyInventory', movement!.id);
    await expect(deleteTreatmentWithMedicineSource(saved.id)).rejects.toThrow('在庫履歴');
    expect((await getAllRecords('treatments')).some((row) => row.id === saved.id)).toBe(true);
  });

  it('does not delete a treatment when its linked usage belongs to a different cow', async () => {
    await createSupplyMovement(medicine, false);
    const key = getSupplyBatches(await getSupplyMovements(), '医薬品')[0].key;
    const saved = await saveTreatmentWithMedicineSource(treatment, { source: 'farm_stock', batchKey: key, quantity: 2 });
    const movement = (await getSupplyMovements()).find((row) => row.action === '使用')!;
    await saveRecord('supplyInventory', { ...movement, cowEarTag: 'different-cow' });
    await expect(deleteTreatmentWithMedicineSource(saved.id)).rejects.toThrow('在庫履歴');
    expect((await getAllRecords('treatments')).some((r) => r.id === saved.id)).toBe(true);
  });

  it('does not save treatment or consumption if stock is insufficient', async () => {
    await createSupplyMovement(medicine, false);
    const key = getSupplyBatches(await getSupplyMovements(), '医薬品')[0].key;
    await expect(saveTreatmentWithMedicineSource(treatment, { source: 'farm_stock', batchKey: key, quantity: 11 })).rejects.toThrow('在庫を超えています');
    expect(await getAllRecords('treatments')).toHaveLength(0);
    expect(getSupplyBatches(await getSupplyMovements(), '医薬品')[0].balance).toBe(10);
  });
});
