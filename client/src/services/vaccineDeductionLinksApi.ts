import { getAuthToken } from './authClient';
import { getCloudSettlementDetails } from './cloudSettlementStatus';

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

function headers() {
  const token = getAuthToken();
  if (!token) throw new Error('ログインしてから精算と接種記録を確認してください');
  return { Authorization: `Bearer ${token}` };
}

export async function getVaccineDeductionLinks(saleId: string): Promise<VaccineDeductionLink[]> {
  if (!saleId.trim()) throw new Error('販売記録を確認してください');
  const response = await fetch(`/api/expenses/settlement-sync/${encodeURIComponent(saleId)}/vaccine-links`, {
    headers: headers(), cache: 'no-store',
  });
  if (!response.ok) throw new Error('接種履歴との照合結果を読み込めませんでした');
  const result: unknown = await response.json();
  if (!Array.isArray(result) || !result.every(row =>
    row && row.saleId === saleId && Number.isSafeInteger(row.deductionIndex) &&
    typeof row.vaccineSyncId === 'string' && typeof row.deductionLabel === 'string' &&
    typeof row.confirmedAt === 'string')) throw new Error('照合結果の形式を確認できません');
  return result as VaccineDeductionLink[];
}

/** Submit only after the person selects the exact deduction and vaccine record. */
export async function confirmVaccineDeductionLink(
  saleId: string, deductionIndex: number, vaccineSyncIds: string[],
): Promise<VaccineDeductionLink[]> {
  if (!Number.isSafeInteger(deductionIndex) || deductionIndex < 0 || !Array.isArray(vaccineSyncIds) || vaccineSyncIds.length === 0 || vaccineSyncIds.some(id => !id.trim())) {
    throw new Error('注射代と接種記録を選択してください');
  }
  // Fail closed if authoritative cloud settlement cannot be checked.
  const details = await getCloudSettlementDetails(saleId);
  if (!details?.settlement.deductions?.[deductionIndex]) throw new Error('正式な精算明細を確認できません');
  const response = await fetch(`/api/expenses/settlement-sync/${encodeURIComponent(saleId)}/vaccine-links`, {
    method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirmed: true, deductionIndex, vaccineSyncIds }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { message?: string } | null;
    throw new Error(body?.message || '照合結果を保存できませんでした。再確認してください');
  }
  return response.json() as Promise<VaccineDeductionLink[]>;
}
