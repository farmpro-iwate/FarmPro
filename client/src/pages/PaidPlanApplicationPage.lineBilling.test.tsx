import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { PaidPlanApplicationPage } from './PaidPlanApplicationPage';
import * as authClient from '../services/authClient';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const account: authClient.AuthUser = {
  id: 'fixture-account', farmId: 'fixture-farm', farmName: '試験農場', name: '試験利用者',
  active: true, role: 'owner', plan: 'free',
};

function show(user: authClient.AuthUser) {
  vi.spyOn(authClient,'getStoredAuthUser').mockReturnValue(user);
  vi.spyOn(authClient,'getAuthToken').mockReturnValue('fixture-token');
  const fetchMock = vi.fn().mockResolvedValue({ ok:true, json: async () => ({ plan:'free', subscription:null }) });
  vi.stubGlobal('fetch',fetchMock);
  render(<MemoryRouter><PaidPlanApplicationPage /></MemoryRouter>);
  return fetchMock;
}

async function confirm() {
  const user = userEvent.setup();
  for (const checkbox of screen.getAllByRole('checkbox')) {
    if (!(checkbox as HTMLInputElement).checked) await user.click(checkbox);
  }
  return user;
}

it.each([undefined,'line-fixture@example.invalid'])('LINE account (%s) cannot proceed to either payment method', async (email) => {
  const requests = show({ ...account, loginMethod:'line', email });
  const user = await confirm();
  expect(screen.getByText(/LINE登録の有料プラン申込みは準備中/)).toBeInTheDocument();
  expect(screen.getByText('Stripeでカード払いへ進む').closest('a')).not.toHaveAttribute('href');
  await user.click(screen.getByRole('combobox',{name:'支払方法'}));
  await user.click(screen.getByRole('option',{name:'銀行振込'}));
  await confirm();
  const bank = screen.getByRole('button',{name:'銀行振込で申し込む'});
  expect(bank).toBeDisabled();
  fireEvent.click(bank);
  expect(requests.mock.calls.every(([url]) => ['/api/auth/subscription','/api/auth/line/billing/availability'].includes(url))).toBe(true);
});

it('legacy email account retains both existing application paths', async () => {
  show({ ...account, email:'email-fixture@example.invalid' });
  const user = await confirm();
  const href = screen.getByText('Stripeでカード払いへ進む').closest('a')?.getAttribute('href');
  expect(href).toBeTruthy();
  const url = new URL(href!);
  expect(url.searchParams.get('client_reference_id')).toBe(account.id);
  expect(url.searchParams.get('locked_prefilled_email')).toBe('email-fixture@example.invalid');
  await user.click(screen.getByRole('combobox',{name:'支払方法'}));
  await user.click(screen.getByRole('option',{name:'銀行振込'}));
  await confirm();
  expect(screen.getByRole('button',{name:'銀行振込で申し込む'})).toBeEnabled();
});
