import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AnimalIdentityAuditFixturePreview, createFictionalAnimalIdentityReport } from './AnimalIdentityAuditFixturePreview';

describe('Issue #947 fictional-only isolated review preview', () => {
  it('creates clear review warnings from fabricated PC phone cloud rows', () => {
    const report = createFictionalAnimalIdentityReport();
    expect(report.rawCounts.pc.calves).toBe(2);
    expect(report.rawCounts.phone.calves).toBe(1);
    expect(report.rawCounts.cloud.calves).toBe(1);
    expect(report.counts.critical).toBeGreaterThan(0);
    expect(report.items.some(item => item.code === 'capture-time-gap')).toBe(true);
    expect(report.officialAnimalCount).toBeNull();
    expect(report.migrationAllowed).toBe(false);
  });

  it('renders the preview with no data mutation controls or real-world fetch', () => {
    render(<AnimalIdentityAuditFixturePreview />);
    expect(screen.getByText('正式な頭数：未確定')).toBeTruthy();
    expect(screen.getByText('個体識別の監査結果（確認用）')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
