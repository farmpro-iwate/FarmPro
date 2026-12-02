import { getAllRecords } from '../storage/repository';
import type { CalvingRecord } from './calvingsApi';

export type AuditCalf = {
  id: number;
  calvingId?: string;
  calfNumber?: string;
  temporaryCalfNumber?: string;
  birthday?: string;
  birthDate?: string;
  recipientCowId?: string;
  motherCowId?: string;
};

export type CalvingLinkFinding = {
  calvingId: string;
  calfId: string;
  status: 'linked' | 'missing-calf' | 'reverse-mismatch' | 'unlinked' | 'multiple-references';
  candidateCalfIds: number[];
  note: string;
};

export type CalvingLinkAudit = {
  calvingCount: number;
  calfCount: number;
  findings: CalvingLinkFinding[];
  calvesWithoutCalving: number[];
};

const normalize = (value: unknown) => String(value ?? '').trim();

/**
 * Diagnostic only. Dates, names and ear tags are hints, never grounds to
 * rewrite or automatically merge animal identities.
 */
export function auditCalvingCalfLinks(
  calvings: ReadonlyArray<CalvingRecord>,
  calves: ReadonlyArray<AuditCalf>,
): CalvingLinkAudit {
  const byId = new Map(calves.map(calf => [normalize(calf.id), calf]));
  const used = new Set<number>();
  const findings: CalvingLinkFinding[] = calvings.map(calving => {
    const id = normalize(calving.id);
    const expectedId = normalize(calving.calfId);
    const reverse = calves.filter(calf => normalize(calf.calvingId) === id && id !== '');
    const exact = expectedId ? byId.get(expectedId) : undefined;
    const candidates = calves.filter(calf => {
      const birth = normalize(calf.birthday || calf.birthDate);
      const recipient = normalize(calf.recipientCowId || calf.motherCowId);
      return Boolean(calving.actualCalvingDate && calving.cowId) &&
        birth === normalize(calving.actualCalvingDate) &&
        recipient === normalize(calving.cowId);
    });
    const candidateCalfIds = [...new Set([...reverse, ...candidates].map(calf => calf.id))];
    const base = { calvingId: id, calfId: expectedId, candidateCalfIds };
    if ((expectedId && !exact && reverse.length > 0) || reverse.length > 1 ||
        (exact && reverse.some(calf => calf.id !== exact.id))) {
      return { ...base, status: 'multiple-references' as const,
        note: '分娩と子牛の参照IDが競合しています。自動統合しません。' };
    }
    if (expectedId && !exact) {
      return { ...base, status: 'missing-calf' as const,
        note: '登録済みの子牛IDが台帳に存在しません。' };
    }
    if (exact) {
      used.add(exact.id);
      if (normalize(exact.calvingId) !== id) {
        return { ...base, status: 'reverse-mismatch' as const,
          note: '分娩側IDと子牛側calvingIdが相互一致しません。' };
      }
      return { ...base, status: 'linked' as const, note: '内部IDで相互一致しています。' };
    }
    if (reverse.length === 1) {
      return { ...base, status: 'reverse-mismatch' as const,
        note: '子牛側からの参照はありますが、分娩側の子牛IDがありません。' };
    }
    return { ...base, status: 'unlinked' as const,
      note: '内部IDで結び付いていません。候補は参考情報のみです。' };
  });
  return {
    calvingCount: calvings.length,
    calfCount: calves.length,
    findings,
    calvesWithoutCalving: calves.filter(calf => !used.has(calf.id) &&
      (!calf.calvingId || !calvings.some(calving => normalize(calving.id) === normalize(calf.calvingId)) ||
       !calvings.some(calving => normalize(calving.id) === normalize(calf.calvingId) &&
         normalize(calving.calfId) === normalize(calf.id)))).map(calf => calf.id),
  };
}

/** Reads both IndexedDB stores without changing or repairing any record. */
export async function readCalvingCalfLinkAudit(): Promise<CalvingLinkAudit> {
  const [calvings, calves] = await Promise.all([
    getAllRecords<CalvingRecord & { id: string }>('calvings'),
    getAllRecords<AuditCalf>('calves'),
  ]);
  return auditCalvingCalfLinks(calvings, calves);
}
