import type { Breeding } from '../types/breeding';

type Treatment = {
  recordType?: string;
  breedingTreatmentType?: string;
  targetNumber?: string;
  targetName?: string;
  treatmentDate?: string;
  progress?: string;
  deletedAt?: string;
  treatmentSyncDeletePending?: boolean;
};

const day = (value: unknown): string => {
  const text = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return '';
  const parsed = Date.parse(text + 'T00:00:00Z');
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === text ? text : '';
};

/** Read-only evidence of recorded heat after a heat-induction procedure.
 * Never claims medical causation and never writes a reproductive-care status.
 * Require a matching ear tag; neither name alone nor a legacy numeric ID is enough.
 */
export function heatAfterBreedingTreatment(
  treatment: Treatment, breedings: readonly Pick<Breeding, 'cowEarTag' | 'cowName' | 'heatDate' | 'estrusType' | 'breedingStatus'>[],
): { date: string; induced: boolean } | null {
  if (treatment.recordType !== '繁殖治療' || treatment.breedingTreatmentType !== '発情誘起処置' ||
      treatment.deletedAt || treatment.treatmentSyncDeletePending || treatment.progress === '繁殖終了') return null;
  const earTag = String(treatment.targetNumber ?? '').trim();
  const sourceDate = day(treatment.treatmentDate);
  if (!earTag || !sourceDate || earTag.startsWith('TEMP-') || earTag.startsWith('仮-')) return null;

  const matches = breedings.flatMap(row => {
    if (String(row.cowEarTag ?? '').trim() !== earTag) return [];
    if (treatment.targetName && row.cowName &&
        String(treatment.targetName).trim() !== String(row.cowName).trim()) return [];
    const heat = day(row.heatDate);
    // Heat long after an induction may belong to a different cycle. Keep the
    // follow-up within 60 days; never treat temporal proximity as proof of cause.
    const daysLater = heat ? (Date.parse(heat + 'T00:00:00Z') - Date.parse(sourceDate + 'T00:00:00Z')) / 86400000 : -1;
    if (!heat || daysLater < 0 || daysLater > 60 || row.breedingStatus === '中止') return [];
    return [{ date: heat, induced: row.estrusType === '繁殖治療による発情' }];
  });
  if (!matches.length) return null;
  // Earliest ensuing heat, not a later event from another reproductive cycle.
  return matches.sort((a, b) => a.date.localeCompare(b.date))[0];
}

/**
 * Later breeding progress is independent of the induction's effectiveness.
 * A later breeding/pregnancy may be a different cycle, so never automatically
 * close or edit the treatment when this information is displayed.
 */
export function breedingProgressAfterInduction(
  treatment: Treatment,
  breedings: readonly Pick<Breeding,
    'cowEarTag' | 'cowName' | 'heatDate' | 'inseminationDate' | 'transferDate' | 'pregnancyResult' | 'breedingStatus'>[],
): { kind: 'pregnant' | 'serviced'; date: string; heatMissing: boolean } | null {
  if (treatment.recordType !== '繁殖治療' || treatment.breedingTreatmentType !== '発情誘起処置' ||
      treatment.deletedAt || treatment.treatmentSyncDeletePending || treatment.progress === '繁殖終了') return null;
  const earTag = String(treatment.targetNumber ?? '').trim();
  const treatmentDate = day(treatment.treatmentDate);
  if (!earTag || !treatmentDate || earTag.startsWith('TEMP-') || earTag.startsWith('仮-')) return null;

  const matches = breedings.flatMap(row => {
    if (String(row.cowEarTag ?? '').trim() !== earTag ||
        (treatment.targetName && row.cowName && String(treatment.targetName).trim() !== String(row.cowName).trim()) ||
        row.breedingStatus === '中止') return [];
    const service = day(row.inseminationDate) || day(row.transferDate);
    if (!service || service < treatmentDate) return [];
    const confirmed = String(row.pregnancyResult || '').trim() === '受胎';
    return [{
      kind: confirmed ? 'pregnant' as const : 'serviced' as const,
      date: service,
      heatMissing: !day(row.heatDate),
    }];
  });
  // Show latest available breeding progress, not evidence of induction success.
  return matches.sort((a, b) => b.date.localeCompare(a.date))[0] || null;
}
