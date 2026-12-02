import { describe, expect, it } from 'vitest';
import { selectCalfSummaryCloudRows } from './calfHomeSummarySelection';

const row = (id: string, calfNumber: string, extra: Record<string, string> = {}) =>
  ({ id, calfNumber, ...extra });

describe('Issue #947 home count preserves distinct cloud rows', () => {
  it('does not collapse 5 records into 4 because of a matching ear tag', () => {
    const cloud = [
      row('cloud-a', '6967'), row('cloud-b', '6967'),
      row('cloud-c', '1111'), row('cloud-d', '2222'), row('cloud-e', '3333'),
    ];
    const input = JSON.stringify(cloud);
    expect(selectCalfSummaryCloudRows(cloud, new Set())).toHaveLength(5);
    expect(JSON.stringify(cloud)).toBe(input);
  });

  it('does not transitively merge records sharing calving or identification fields', () => {
    const cloud = [
      row('calving:a', '6967', { calvingId: 'birth-x' }),
      row('calving:b', '1111', { calvingId: 'birth-x' }),
      row('calving:c', '2222', { identificationNumber: '123' }),
      row('calving:d', '3333', { identificationNumber: '123' }),
    ];
    expect(selectCalfSummaryCloudRows(cloud, new Set())).toHaveLength(4);
  });

  it('only replaces a cloud row when its explicit sync key belongs to a pending local row', () => {
    const cloud = [row('calving:a', '6967'), row('calving:b', '6967')];
    const out = selectCalfSummaryCloudRows(cloud, new Set(['calving:a']));
    expect(out.map(x => x.id)).toEqual(['calving:b']);
  });

  it('excludes cloud tombstones but keeps independent live rows', () => {
    const cloud = [
      row('a', '6967'), row('b', '1111'),
      row('c', '2222', { deletedAt: '2026-12-02T00:00:00.000Z' }),
    ];
    expect(selectCalfSummaryCloudRows(cloud, new Set()).map(x => x.id)).toEqual(['a', 'b']);
  });
});
