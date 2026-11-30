import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runWithFarm } from './farmContext';
import { syncSale } from './salesSyncStore';
import { syncVaccine, findSyncedVaccine } from './vaccineSyncStore';
import { commitCloudSettlement, getCloudSettlement } from './settlementSyncStore';
import { confirmVaccineDeductionLink, listVaccineDeductionLinks } from './vaccineDeductionLinks';

test('confirmed deduction link persists independently and rejects duplicates and wrong calf', async () => {
  const before = process.env.FARMPRO_DATA_DIR;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-vaccine-links-'));
  process.env.FARMPRO_DATA_DIR = dir;
  try {
    await runWithFarm('farm-vaccine-links-a', async () => {
      const sale = await syncSale('sale:test', {
        id: 'sale:test', targetType: '子牛', targetNumber: '5755',
        targetName: 'かっこ', birthday: '2026-02-10', saleDate: '2026-11-18',
        salePrice: '852000', status: '販売済み', calfId: '1',
      });
      await syncVaccine('vaccine:1', {
        id: 'vaccine:1', targetType: '子牛', targetNumber: '5755',
        targetName: 'かっこ', vaccineName: 'ヘモフィルス', status: '接種済み',
        vaccinationDate: '2026-10-30',
      });
      await syncVaccine('vaccine:2', {
        id: 'vaccine:2', targetType: '子牛', targetNumber: '5755',
        targetName: 'かっこ', vaccineName: '5種混合', status: '接種済み',
        vaccinationDate: '2026-10-29',
      });
      await syncVaccine('vaccine:other', {
        id: 'vaccine:other', targetType: '子牛', targetNumber: '9999',
        targetName: '別の子牛', vaccineName: '5種混合', status: '接種済み',
        vaccinationDate: '2026-10-30',
      });
      await commitCloudSettlement({
        settlement: {
          saleId: sale.id, settlementNumber: 'TEST-5755', expectedNetYen: 851000,
          grossYen: 852000, expenseIds: ['expense:vaccine-test'],
          linkedExpenseIds: [], saleIdentity: {
            targetType: '子牛', targetNumber: '5755', targetName: 'かっこ',
            birthday: '2026-02-10', saleDate: '2026-11-18', calfId: '1',
          },
          deductions: [{ label: 'ヘモフィルス注射代', amountYen: 1000 }],
          createdAt: '2026-11-20T00:00:00.000Z',
        },
        expenses: [{
          id: 'expense:vaccine-test', paymentDate: '2026-11-20',
          category: '医薬品費', description: 'ヘモフィルス注射代',
          vendor: 'JA', amount: '1000', target: '5755',
        }],
      });
      const originalSale = await getCloudSettlement(sale.id);
      const originalVaccine = await findSyncedVaccine('vaccine:1');
      await assert.rejects(
        confirmVaccineDeductionLink(sale.id, 0, ['vaccine:1', 'vaccine:other']),
        /一致しません/,
      );
      assert.deepEqual(await listVaccineDeductionLinks(sale.id), []);
      const links = await confirmVaccineDeductionLink(sale.id, 0, ['vaccine:1', 'vaccine:2']);
      assert.equal(links.length, 2);
      assert.equal(links[0].vaccinationDate, '2026-10-30');
      assert.equal(links[1].vaccinationDate, '2026-10-29');
      assert.equal(links[0].deductionAmountYen, 1000);
      assert.equal(links[1].deductionAmountYen, 1000);
      assert.equal((await listVaccineDeductionLinks(sale.id)).length, 2);
      const replay = await confirmVaccineDeductionLink(sale.id, 0, ['vaccine:2', 'vaccine:1']);
      assert.deepEqual(replay, links);
      await assert.rejects(confirmVaccineDeductionLink(sale.id, 0, ['vaccine:1']), /確認済み/);
      assert.deepEqual(await getCloudSettlement(sale.id), originalSale);
      assert.deepEqual(await findSyncedVaccine('vaccine:1'), originalVaccine);
    });
    await runWithFarm('farm-vaccine-links-b', async () => {
      assert.deepEqual(await listVaccineDeductionLinks('sale:test'), []);
    });
  } finally {
    if (before === undefined) delete process.env.FARMPRO_DATA_DIR;
    else process.env.FARMPRO_DATA_DIR = before;
    await fs.rm(dir, { recursive: true, force: true });
  }
});
