/** Reserve each received ID for the entire pull, even if its write is skipped. */
export function createMasterReceiveIdAllocator(existing: readonly number[]) {
  const used = new Set(existing.map(Number).filter(id => Number.isSafeInteger(id) && id > 0));
  let next = [...used].reduce((max, id) => Math.max(max, id), 0) + 1;
  return (preferred: unknown): number => {
    const id = Number(preferred);
    if (Number.isSafeInteger(id) && id > 0 && !used.has(id)) {
      used.add(id);
      return id;
    }
    while (used.has(next)) next++;
    if (!Number.isSafeInteger(next)) throw new Error('マスターの新しい内部番号を確保できません。');
    const allocated = next++;
    used.add(allocated);
    return allocated;
  };
}
