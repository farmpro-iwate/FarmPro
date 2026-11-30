import { currentFarmId } from './farmContext';
import { withFarmRequest } from './farmRequestGate';
import { readJson, writeJson } from './jsonStore';
import { getCloudSettlement } from './settlementSyncStore';
import { listSyncedSales } from './salesSyncStore';
import { findSyncedVaccine } from './vaccineSyncStore';

/**
 * An explicit operator confirmation of a deduction-to-vaccination relationship.
 * This file is separate from settlement, expenses, and vaccine records. It NEVER
 * creates an expense or invents an injection date.
 */
export type VaccineDeductionLink = {
  saleId: string;
  deductionIndex: number;
  deductionLabel: string;
  deductionAmountYen: number;
  vaccineSyncId: string;
  vaccineName: string;
  vaccinationDate: string;
  confirmedAt: string;
};
const FILE = 'vaccine-deduction-links.json';

export class VaccineDeductionLinkError extends Error {
  constructor(public status: 400 | 404 | 409, message: string) { super(message); }
}

export async function listVaccineDeductionLinks(saleId: string): Promise<VaccineDeductionLink[]> {
  if (!currentFarmId()) throw new Error('VACCINE_LINK_FARM_REQUIRED');
  const all = await readJson<VaccineDeductionLink[]>(FILE, []);
  return all.filter(row => row.saleId === saleId);
}

/**
 * One deduction may represent multiple vaccinations. All selected records are
 * validated and written in ONE farm-scoped atomic operation. No cost allocation.
 */
export async function confirmVaccineDeductionLink(
  saleId: string, deductionIndex: number, vaccineSyncIds: string[],
): Promise<VaccineDeductionLink[]> {
  const farmId = currentFarmId();
  if (!farmId) throw new Error('VACCINE_LINK_FARM_REQUIRED');
  if (!saleId.trim() || saleId.length > 160 || !Number.isSafeInteger(deductionIndex) ||
      deductionIndex < 0 || !Array.isArray(vaccineSyncIds) || vaccineSyncIds.length < 1 ||
      vaccineSyncIds.length > 10 || vaccineSyncIds.some(id => typeof id !== 'string' || !id.trim() || id.length > 160) ||
      new Set(vaccineSyncIds).size !== vaccineSyncIds.length) {
    throw new VaccineDeductionLinkError(400, '注射代と対象の接種記録を選択してください');
  }
  return withFarmRequest(farmId, async () => {
    const [bundle, sales, ...vaccines] = await Promise.all([
      getCloudSettlement(saleId), listSyncedSales(),
      ...vaccineSyncIds.map(id => findSyncedVaccine(id)),
    ]);
    const sale = sales.find(row => row.id === saleId);
    if (!bundle || !sale || sale.deletedAt || sale.status !== '販売済み' ||
        sale.targetType !== '子牛' || !sale.targetNumber?.trim() ||
        bundle.settlement.saleIdentity?.targetNumber !== sale.targetNumber ||
        bundle.settlement.saleIdentity?.targetType !== '子牛') {
      throw new VaccineDeductionLinkError(409, '販売牛・精算記録が一致しません');
    }
    const deduction = bundle.settlement.deductions?.[deductionIndex];
    if (!deduction || !/注射|ワクチン|5種|五種|ヘモフィルス|ヘモフィラス/i.test(deduction.label) ||
        !Number.isSafeInteger(deduction.amountYen) || deduction.amountYen < 0) {
      throw new VaccineDeductionLinkError(400, '注射代の控除明細が見つかりません');
    }
    for (const vaccine of vaccines) {
      if (!vaccine || vaccine.deletedAt || vaccine.status !== '接種済み' ||
          vaccine.targetType !== '子牛' || vaccine.targetNumber !== sale.targetNumber ||
          !vaccine.vaccineName?.trim()) {
        throw new VaccineDeductionLinkError(409, '接種記録が販売牛と一致しません。別個体や未接種の記録は選択できません');
      }
      const date = vaccine.vaccinationDate || '';
      if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
          (sale.birthday && date < sale.birthday) ||
          (sale.saleDate && date > sale.saleDate))) {
        throw new VaccineDeductionLinkError(409, '接種日が対象牛の出生・販売期間と一致しません');
      }
    }
    const all = await readJson<VaccineDeductionLink[]>(FILE, []);
    const previous = all.filter(row => row.saleId === saleId && row.deductionIndex === deductionIndex);
    // Retries must be an exact replay of the already confirmed whole group.
    // A changed group must be reviewed through a separate correction workflow.
    if (previous.length) {
      if (previous.length === vaccineSyncIds.length &&
          previous.every(row => vaccineSyncIds.includes(row.vaccineSyncId) &&
            row.deductionLabel === deduction.label && row.deductionAmountYen === deduction.amountYen)) {
        return previous;
      }
      throw new VaccineDeductionLinkError(409, 'この注射代は確認済みです。別の接種記録を追加する場合は訂正手順で確認してください');
    }
    if (all.some(row => row.saleId === saleId && vaccineSyncIds.includes(row.vaccineSyncId))) {
      throw new VaccineDeductionLinkError(409, '同じ接種記録が別の控除明細に関連付け済みです');
    }
    const confirmedAt = new Date().toISOString();
    const links: VaccineDeductionLink[] = vaccines.map((vaccine, i) => ({
      saleId, deductionIndex, deductionLabel: deduction.label,
      deductionAmountYen: deduction.amountYen, vaccineSyncId: vaccineSyncIds[i],
      vaccineName: vaccine!.vaccineName!, vaccinationDate: vaccine!.vaccinationDate || '',
      confirmedAt,
    }));
    await writeJson(FILE, [...all, ...links]);
    return links;
  });
}
