import type { LocalAnimalLinkSnapshot, LocalCalfLink } from './localAnimalLinkSnapshot';

/**
 * Read-only human review queue. A repeated tag or calving reference is
 * evidence to inspect, NEVER permission to merge, delete or rewrite a calf.
 * IDs in findings are device-local and are not cross-device identity keys.
 */
export type CalfReviewFinding = {
  source: 'PC' | 'スマホ';
  reason: '耳標番号が重複' | '分娩参照が重複' | '分娩参照先がない' |
    '分娩と子牛の相互参照が異なる' | '同じ共通UIDが重複';
  label: string;
  localIds: number[];
};
export type CalfRecordReviewPlan = {
  pcRawCount: number;
  phoneRawCount: number;
  findings: CalfReviewFinding[];
  /** All calves are retained; no matching of uncertain legacy identities. */
  action: '確認のみ・自動修復禁止';
};

const key = (v: unknown) => typeof v === 'string' ? v.trim() : '';
const groups = (rows: readonly LocalCalfLink[], getKey: (row: LocalCalfLink) => string) => {
  const map = new Map<string, LocalCalfLink[]>();
  for (const row of rows) {
    const k = getKey(row);
    if (k) map.set(k, [...(map.get(k) ?? []), row]);
  }
  return map;
};
export function createCalfRecordReviewPlan(
  pc: LocalAnimalLinkSnapshot, phone: LocalAnimalLinkSnapshot,
): CalfRecordReviewPlan {
  const findings: CalfReviewFinding[] = [];
  const collect = (source: 'PC' | 'スマホ', snapshot: LocalAnimalLinkSnapshot) => {
    const calves = snapshot.calves;
    const add = (reason: CalfReviewFinding['reason'], label: string, rows: readonly LocalCalfLink[]) => {
      findings.push({ source, reason, label, localIds: rows.map(row => row.id).sort((a, b) => a - b) });
    };
    for (const [tag, rows] of groups(calves, calf => key(calf.calfNumber))) {
      if (rows.length > 1) add('耳標番号が重複', tag, rows);
    }
    for (const [uid, rows] of groups(calves, calf => key(calf.animalUid))) {
      if (rows.length > 1) add('同じ共通UIDが重複', uid, rows);
    }
    for (const [calvingId, rows] of groups(calves, calf => key(calf.calvingId))) {
      if (rows.length > 1) add('分娩参照が重複', calvingId, rows);
    }
    const calvingById = new Map<string, typeof snapshot.calvings>();
    for (const row of snapshot.calvings) {
      const id = key(row.id);
      calvingById.set(id, [...(calvingById.get(id) ?? []), row]);
    }
    const mismatches = new Set<string>();
    for (const calf of calves) {
      const id = key(calf.calvingId);
      if (!id) continue;
      const calvings = calvingById.get(id) ?? [];
      if (!calvings.length) add('分娩参照先がない', id, [calf]);
      else if (calvings.length !== 1 || key(calvings[0].calfId) !== String(calf.id)) {
        const token = `${id}:${calf.id}`;
        if (!mismatches.has(token)) {
          mismatches.add(token);
          add('分娩と子牛の相互参照が異なる', id, [calf]);
        }
      }
    }
    for (const calving of snapshot.calvings) {
      if (!calving.registeredToCalfLedger && !calving.calfId) continue;
      const linked = calves.filter(calf => String(calf.id) === key(calving.calfId));
      if (linked.length === 1 && key(linked[0].calvingId) === key(calving.id)) continue;
      // Warn even when the expected calf is missing; never recreate it.
      const token = `${key(calving.id)}:${linked[0]?.id ?? 'missing'}`;
      if (!mismatches.has(token)) {
        mismatches.add(token);
        add('分娩と子牛の相互参照が異なる', key(calving.id), linked);
      }
    }
  };
  collect('PC', pc);
  collect('スマホ', phone);
  return {
    pcRawCount: pc.calves.length,
    phoneRawCount: phone.calves.length,
    findings,
    action: '確認のみ・自動修復禁止',
  };
}
