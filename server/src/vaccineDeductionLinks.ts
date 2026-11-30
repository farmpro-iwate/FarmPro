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

export async function confirmVaccineDeductionLink(
  saleId: string, deductionIndex: number, vaccineSyncId: string,
): Promise<VaccineDeductionLink> {
  const farmId = currentFarmId();
  if (!farmId) throw new Error('VACCINE_LINK_FARM_REQUIRED');
  if (!saleId.trim() || saleId.length > 160 || !Number.isSafeInteger(deductionIndex) ||
      deductionIndex < 0 || !vaccineSyncId.trim() || vaccineSyncId.length > 160) {
    throw new VaccineDeductionLinkError(400, '照合対象を確認してください');
  }
  return withFarmRequest(farmId, async () => {
    const [bundle, sales, vaccine] = await Promise.all([
      getCloudSettlement(saleId), listSyncedSales(), findSyncedVaccine(vaccineSyncId),
    ]);
    const sale = sales.find(row => row.id === saleId);
    if (!bundle || !sale || sale.deletedAt || sale.status !== '販売済み' ||
        sale.targetType !== '子牛' || !sale.targetNumber?.trim() ||
        bundle.settlement.saleIdentity?.targetNumber !== sale.targetNumber ||
        bundle.settlement.saleIdentity?.targetType !== '子牛') {
      throw new VaccineDeductionLinkError(409, '販売牛・精算記録が一致しません');
    }
    const deductions = bundle.settlement.deductions;
    const deduction = deductions?.[deductionIndex];
    if (!deduction || !/注射|ワクチン|5種|五種|ヘモフィルス|ヘモフィラス/i.test(deduction.label) ||
        !Number.isSafeInteger(deduction.amountYen) || deduction.amountYen < 0) {
      throw new VaccineDeductionLinkError(400, '注射代の控除明細が見つかりません');
    }
    if (!vaccine || vaccine.deletedAt || vaccine.status !== '接種済み' ||
        vaccine.targetType !== '子牛' || vaccine.targetNumber !== sale.targetNumber ||
        !vaccine.vaccineName?.trim()) {
      throw new VaccineDeductionLinkError(409, '接種記録が販売牛と一致しません。未接種・同期保留の記録は選択できません');
    }
    // Vaccination date comes exclusively from the existing record. If present,
    // reject impossible periods; never derive it from settlement date.
    const injectionDate = vaccine.vaccinationDate || '';
    if (injectionDate && (!/^\d{4}-\d{2}-\d{2}$/.test(injectionDate) ||
        (sale.birthday && injectionDate < sale.birthday) ||
        (sale.saleDate && injectionDate > sale.saleDate))) {
      throw new VaccineDeductionLinkError(409, '接種日が対象牛の出生・販売期間と一致しません');
    }
    const all = await readJson<VaccineDeductionLink[]>(FILE, []);
    const same = all.find(row => row.saleId === saleId && row.deductionIndex === deductionIndex);
    if (same) {
      if (same.vaccineSyncId === vaccineSyncId && same.deductionLabel === deduction.label &&
          same.deductionAmountYen === deduction.amountYen) return same;
      throw new VaccineDeductionLinkError(409, 'この控除明細は照合確認済みです。内容を再確認してください');
    }
    if (all.some(row => row.saleId === saleId && row.vaccineSyncId === vaccineSyncId)) {
      throw new VaccineDeductionLinkError(409, '同じ接種記録を複数の控除に関連付けできません');
    }
    const link: VaccineDeductionLink = {
      saleId, deductionIndex, deductionLabel: deduction.label,
      deductionAmountYen: deduction.amountYen, vaccineSyncId,
      vaccineName: vaccine.vaccineName, vaccinationDate: injectionDate,
      confirmedAt: new Date().toISOString(),
    };
    await writeJson(FILE, [...all, link]);
    return link;
  });
}
