import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AnimalIdentityAuditPreview } from './AnimalIdentityAuditPreview';
import type { IdentityAuditReviewReport } from '../services/animalIdentityReviewReport';

const example: IdentityAuditReviewReport = {
  farmId: 'fictional-farm', rawCounts: {
    pc: { calves: 5, cattle: 2 }, phone: { calves: 4, cattle: 2 },
    cloud: { calves: 5, cattle: 2 },
  }, captureTimes: {
    pc: '2026-12-02T00:00:00.000Z',
    phone: '2026-12-02T00:01:00.000Z',
    cloud: '2026-12-02T00:02:00.000Z',
  },
  items: [{
    code: 'uid-attribute-conflict', severity: 'critical', source: 'cross-snapshot',
    references: ['pc/calf/14', 'phone/calf/18'], evidence: 'fictional-uid',
  }],
  counts: { critical: 1, review: 0 },
  officialAnimalCount: null, requiresHumanReview: true, migrationAllowed: false,
};

describe('Issue #947 isolated audit review UI', () => {
  afterEach(() => cleanup());
  it('shows source-specific raw counts and clearly marks headcount unknown', () => {
    render(<AnimalIdentityAuditPreview report={example} />);
    expect(screen.getByText('正式な頭数：未確定')).toBeTruthy();
    const table = screen.getByRole('table', { name: '取得元別原本件数' });
    expect(within(table).getByText('PC')).toBeTruthy();
    expect(within(table).getByText('スマホ')).toBeTruthy();
    expect(within(table).getByText('クラウド')).toBeTruthy();
    expect(screen.getByText(/自動統合・同期・移行は行いません/)).toBeTruthy();
  });

  it('shows conflict priority and no edit, merge or download controls', () => {
    render(<AnimalIdentityAuditPreview report={example} />);
    expect(screen.getByText('同じ共通IDで個体情報が矛盾')).toBeTruthy();
    expect(screen.getByText('重大')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('shows that no findings still does not certify safety', () => {
    render(<AnimalIdentityAuditPreview report={{
      ...example, items: [], counts: { critical: 0, review: 0 },
    }} />);
    expect(screen.getByText(/安全性や頭数の確定ではありません/)).toBeTruthy();
  });
});
