import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { PaidPlanApplicationPage } from './PaidPlanApplicationPage';

vi.mock('../services/authClient', () => ({
  getStoredAuthUser: () => ({
    id: 'fixture-only-user', farmId: 'fixture-only-farm', plan: 'free',
    name: 'QA', email: 'qa@example.invalid',
  }),
  getAuthToken: () => null,
}));

afterEach(cleanup);

describe('isolated QA preview disables real payment actions', () => {
  it('shows Standard page and does not expose Stripe or bank submit controls', () => {
    expect(import.meta.env.VITE_FARMPRO_QA_PREVIEW).toBe('true');
    render(<MemoryRouter initialEntries={['/paid-plan?plan=standard']}><PaidPlanApplicationPage /></MemoryRouter>);
    expect(screen.getByText('検証専用環境のため、カード決済・銀行振込の申し込みはできません。実課金は発生しません。')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Stripeでカード払いへ進む' })).toBeNull();
    expect(screen.queryByRole('button', { name: '銀行振込で申し込む' })).toBeNull();
    expect(document.querySelector('a[href^="https://buy.stripe.com/"]')).toBeNull();
  });
});
