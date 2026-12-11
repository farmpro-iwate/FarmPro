import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnimalIdentityReviewPage } from './AnimalIdentityReviewPage';

const read = vi.fn();
vi.mock('../services/localAnimalIdentitySnapshot', () => ({
  readLocalAnimalIdentitySnapshot: (...args: unknown[]) => read(...args),
}));

const fixture = {
  snapshot: {
    farmId: 'fixture-farm',
    source: 'pc',
    calves: [{ id: 14, calfNumber: '6967' }, { id: 22, calfNumber: '6967' }],
    cattle: [{ id: 1, earTag: '1001' }],
  },
  rawCounts: { calves: 2, cattle: 1 },
  duplicateLocalKeys: [],
};

describe('Issue #947 opt-in readonly individual-device review screen', () => {
  beforeEach(() => read.mockReset());
  afterEach(() => cleanup());

  it('never performs an IndexedDB read until a user explicitly clicks the button', async () => {
    read.mockResolvedValue(fixture);
    render(<AnimalIdentityReviewPage />);
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'この端末の原本を読み取って確認' }));
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    expect(read).toHaveBeenCalledWith('pc');
    expect(screen.getByText('子牛台帳：2件')).toBeTruthy();
    expect(screen.getByText('牛台帳：1件')).toBeTruthy();
    expect(screen.getByText('合計：3記録')).toBeTruthy();
    expect(screen.getByText(/この端末だけの結果です/)).toBeTruthy();
  });

  it('shows a read error without inventing an identity result', async () => {
    read.mockImplementation(() => { throw new Error('既存の農場データベースが見つかりません。'); });
    render(<AnimalIdentityReviewPage />);
    fireEvent.click(screen.getByRole('button', { name: 'この端末の原本を読み取って確認' }));
    expect(await screen.findByText('既存の農場データベースが見つかりません。')).toBeTruthy();
    expect(screen.queryByText('この端末の診断結果')).toBeNull();
  });
});
