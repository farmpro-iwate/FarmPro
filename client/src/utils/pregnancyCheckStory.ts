import type { FarmStoryItem } from './farmStoryTypes';

type PregnancyRecord = {
  id: string | number;
  cowEarTag?: string;
  cowName?: string;
  pregnancyCheckDate?: string;
  pregnancyDiagnosisDate?: string;
  pregnancyResult?: string;
  pregnancyMemo?: string;
  note?: string;
};
type Cow = { id: string | number; earTag?: string; name?: string };

function dateOnly(value?: string) {
  const text = String(value || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '';
}

/**
 * A pregnancy check is its own completed event, not an insemination event.
 * Never fall back to updatedAt, planned check dates or the breeding date.
 */
export function pregnancyCheckStoryItem(
  row: PregnancyRecord, cattle: Cow[], today: string,
): FarmStoryItem | null {
  const date = dateOnly(row.pregnancyCheckDate || row.pregnancyDiagnosisDate);
  if (!date || date > today) return null;
  const matching = cattle.filter(cow =>
    String(cow.earTag || '').trim() !== '' &&
    String(cow.earTag).trim() === String(row.cowEarTag || '').trim());
  const cow = matching.length === 1 ? matching[0] : undefined;
  const result = String(row.pregnancyResult || '').trim();
  const tag = String(row.cowEarTag || cow?.earTag || '').trim();
  const name = String(row.cowName || cow?.name || '').trim();
  return {
    id: `pregnancy-check-${row.id}`,
    date,
    categoryId: 'breeding',
    category: '妊娠鑑定',
    title: `${[tag, name].filter(Boolean).join(' ')}：妊娠鑑定`,
    detail: `結果：${result && result !== '未鑑定' ? result : '未登録'}`,
    ...(cow ? { animalKind: 'cattle', animalId: cow.id } : {}),
    animalName: name,
    earTag: tag,
    sourcePath: `/pregnancy-checks/${encodeURIComponent(String(row.id))}/edit`,
  };
}
