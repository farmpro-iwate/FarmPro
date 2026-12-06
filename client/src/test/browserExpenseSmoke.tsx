/**
 * Runs only at /browser-expense-smoke.html on the local Vite dev server in CI.
 * Not referenced by main.tsx; the production build does not expose this entrypoint.
 * Uses a clean, isolated browser profile and fictional records only.
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { CssBaseline, ThemeProvider, createTheme } from '@mui/material';
import { ExpenseList } from '../pages/ExpenseList';
import { createBreeding } from '../services/breedingApi';
import { createExpense, updateExpense, EXPENSE_SYNC_STATUS_EVENT, type ExpenseRecord } from '../services/expensesApi';
import { clearStore, getAllRecords } from '../storage/repository';
import type { BreedingInput } from '../types/breeding';

declare global {
  interface Window {
    smokeReady?: boolean;
    smokeError?: string;
    smokeChangeCost?: (amount: string) => Promise<void>;
    smokeLinkedExpenseId?: string;
  }
}

async function start() {
  // Never import or restore the owner's backup into this fixture.
  for (const name of ['breedings', 'expenses'] as const) await clearStore(name);
  const breeding: BreedingInput = {
    cowEarTag: 'TEST-901', cowName: '架空の母牛', heatDate: '2026-11-01',
    breedingMethod: '種付', breedingStatus: '受胎', inseminationDate: '2026-11-01',
    inseminationCost: '', bullName: '', inseminatorName: '',
    transferPlannedDate: '', transferDate: '', transferCancelReason: '', embryoNumber: '',
    collectionDate: '', embryoType: '', donorCowName: '', donorCowEarTag: '',
    embryoSireName: '', embryoGrade: '', strawNumber: '', supplierName: '',
    transferTechnician: '', nextHeatExpectedDate: '',
    pregnancyCheckExpectedDate: '2026-11-30', pregnancyCheckDate: '2026-12-05',
    pregnancyCheckCost: '', pregnancyResult: '受胎',
    recheckExpectedDate: '', expectedCalvingDate: '', note: 'CIの架空牛',
  };
  const saved = await createBreeding(breeding);
  const linked = (await getAllRecords<ExpenseRecord>('expenses'))
    .filter(row => row.sourceType === 'breeding' &&
      row.sourceId === String(saved.id) && row.sourceDetail === 'pregnancy-check');
  if (linked.length !== 1 || linked[0].amount !== '') {
    throw new Error('New pregnancy diagnosis did not create exactly one pending expense');
  }
  window.smokeLinkedExpenseId = linked[0].id;
  await createExpense({
    paymentDate: '2026-11-10', category: '飼料費',
    description: '架空の飼料購入', vendor: 'テスト販売店', amount: '5000',
    paymentMethod: '', target: '農場全体', sourceType: 'manual', memo: '',
  });
  window.smokeChangeCost = async (amount) => {
    const rows = await getAllRecords<ExpenseRecord>('expenses');
    const current = rows.find(row => row.id === window.smokeLinkedExpenseId);
    if (!current) throw new Error('Linked expense missing during browser edit');
    await updateExpense(current.id, { ...current, amount });
    window.dispatchEvent(new Event(EXPENSE_SYNC_STATUS_EVENT));
  };
  createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <ThemeProvider theme={createTheme()}>
        <CssBaseline />
        <MemoryRouter initialEntries={['/expenses']}><ExpenseList /></MemoryRouter>
      </ThemeProvider>
    </React.StrictMode>,
  );
  window.smokeReady = true;
}
start().catch(error => {
  window.smokeError = String(error?.stack || error);
  document.body.textContent = window.smokeError || 'Smoke setup failed';
});
