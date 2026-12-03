import { auditFromFarmProBackup } from './backupAnimalAudit';
import { createCalfRecordReviewPlan } from './calfRecordReviewPlan';
import { inspectSoldCalvesFromBackup } from './backupSoldCalfReview';
import type { LocalCalfLink } from './localAnimalLinkSnapshot';

/**
 * Read-only PC-master preflight for issue #947.
 * This is not a repair script: it never chooses a duplicate to discard, rewrites
 * references, creates UIDs, or sends backup contents to a server.
 */
export type PcMasterRepairCandidate = {
  pcLocalId: number;
  phoneLocalId?: number;
  pcEarTag: string;
  phoneEarTag?: string;
  status: '個体UIDで対応候補' | '対応未確定・修正禁止' | '個体情報矛盾・修正禁止';
  reasons: string[];
};
export type PcMasterRepairPlan = {
  pcRawCount: number;
  phoneRawCount: number;
  candidates: PcMasterRepairCandidate[];
  phoneUnmatchedLocalIds: number[];
  calvingReviewCount: number;
  saleReviewCount: { pc: number; phone: number };
  automaticChangesPermitted: false;
};
const clean = (v: unknown) => typeof v === 'string' ? v.trim() : '';
const validUid = (uid: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uid);
const oneUid = (rows: readonly LocalCalfLink[], uid: string) =>
  rows.filter(row => clean(row.animalUid).toLowerCase() === uid);

export function planPcMasterCalfRepair(pcJson: string, phoneJson: string): PcMasterRepairPlan {
  const pc = auditFromFarmProBackup(pcJson);
  const phone = auditFromFarmProBackup(phoneJson);
  if (!pc.farmId || pc.farmId === 'local-farm' || pc.farmId !== phone.farmId)
    throw new Error('農場IDが異なるため正本照合を中止しました。');
  const localReview = createCalfRecordReviewPlan(pc.snapshot, phone.snapshot);
  const pcSales = inspectSoldCalvesFromBackup(pcJson);
  const phoneSales = inspectSoldCalvesFromBackup(phoneJson);
  const usedPhone = new Set<number>();
  const candidates = pc.snapshot.calves.map(row => {
    const uid = clean(row.animalUid).toLowerCase();
    const matching = validUid(uid) ? oneUid(phone.snapshot.calves, uid) : [];
    const repeated = validUid(uid) && oneUid(pc.snapshot.calves, uid).length !== 1;
    const exactlyOne = !repeated && matching.length === 1;
    const phoneRow = exactlyOne ? matching[0] : undefined;
    const issues: string[] = [];
    if (!validUid(uid)) issues.push('共通個体UIDが未設定または不正');
    else if (repeated || matching.length > 1) issues.push('共通個体UIDが重複');
    else if (!phoneRow) issues.push('スマホに同じ共通個体UIDがない');
    let contradiction = false;
    if (phoneRow) {
      for (const field of ['identificationNumber', 'calfNumber'] as const) {
        const a = clean(row[field]), b = clean(phoneRow[field]);
        if (a && b && a !== b) {
          issues.push(field === 'calfNumber' ? '耳標番号に矛盾' : '個体識別番号に矛盾');
          contradiction = true;
        }
      }
      if (row.milkEndDate !== phoneRow.milkEndDate)
        issues.push('哺乳終了日に差異（正本を確認）');
      if (row.managementStatus !== phoneRow.managementStatus)
        issues.push('管理状態・販売済み状態に差異（正本を確認）');
      if (row.calvingId !== phoneRow.calvingId)
        issues.push('分娩参照に差異（端末内参照のため自動変更禁止）');
      usedPhone.add(phoneRow.id);
    }
    // Even with the same UUID, shadow rows or disputed birth/sale links
    // require human reconciliation. No automatic change is suggested.
    const suspiciousTags = [row.calfNumber, phoneRow?.calfNumber].filter(Boolean);
    const relevantFindings = localReview.findings.filter(item =>
      item.localIds.includes(item.source === 'PC' ? row.id : (phoneRow?.id ?? -1)) ||
      suspiciousTags.includes(item.label));
    if (relevantFindings.length) issues.push('子牛・分娩の重複または相互参照を要確認');
    // Sale review findings on either device are evidence that the calf
    // must not be treated as ready for migration, even with matching UID.
    const saleDispute = pcSales.findings.some(f => f.calfId === String(row.id)) ||
      (phoneRow && phoneSales.findings.some(f => f.calfId === String(phoneRow.id)));
    if (saleDispute) issues.push('販売記録との関連付けに要確認事項あり');
    return {
      pcLocalId: row.id,
      ...(phoneRow ? { phoneLocalId: phoneRow.id } : {}),
      pcEarTag: row.calfNumber,
      ...(phoneRow ? { phoneEarTag: phoneRow.calfNumber } : {}),
      status: (contradiction ? '個体情報矛盾・修正禁止' :
        phoneRow && !relevantFindings.length && !saleDispute &&
        row.milkEndDate === phoneRow.milkEndDate &&
        row.managementStatus === phoneRow.managementStatus &&
        row.calvingId === phoneRow.calvingId ? '個体UIDで対応候補' :
          '対応未確定・修正禁止') as PcMasterRepairCandidate['status'],
      reasons: issues,
    };
  });
  return {
    pcRawCount: pc.snapshot.calves.length,
    phoneRawCount: phone.snapshot.calves.length,
    candidates,
    phoneUnmatchedLocalIds: phone.snapshot.calves
      .filter(row => !usedPhone.has(row.id)).map(row => row.id),
    calvingReviewCount: localReview.findings.length,
    saleReviewCount: { pc: pcSales.findings.length, phone: phoneSales.findings.length },
    automaticChangesPermitted: false,
  };
}
