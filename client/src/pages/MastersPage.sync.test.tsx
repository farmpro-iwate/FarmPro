import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MastersPage } from './MastersPage';
import * as api from '../services/masterApi';
import type { Master } from '../types/master';

const fixture: Master = {
  id: 1, category: 'sire', name: '検証用マスター', active:true,
  createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z',
};
const candidate = { id:1, category:'sire' as const,name:fixture.name,syncId:'fixture-missing',signature:'fixture' };
const healthy = { candidates: [], held: 0 };
let review: api.MasterSyncReview;
const get = () => vi.mocked(api.getMasterListForPageOpen);
const repair = () => vi.mocked(api.restoreMissingMasters);

beforeEach(() => {
  review = healthy;
  vi.spyOn(api,'getMasterListForPageOpen').mockImplementation(async (_cat, notify) => {
    notify?.(review); return [fixture];
  });
  vi.spyOn(api,'restoreMissingMasters').mockImplementation(async () => {review=healthy;return 1;});
});
afterEach(() => {cleanup();vi.restoreAllMocks();});
const mount = () => render(<MemoryRouter><MastersPage /></MemoryRouter>);

describe('master sync status UI', () => {
  it('rechecks on window focus, and only displays a retry during a failed receipt', async () => {
    const user=userEvent.setup();
    mount();
    await screen.findByText('全登録 1件');
    expect(screen.queryByRole('button',{name:'再確認'})).not.toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'不足分を確認'})).not.toBeInTheDocument();
    review={...healthy,error:'同期の確認に失敗しました'};
    act(()=>{window.dispatchEvent(new Event('focus'));});
    await screen.findByRole('button',{name:'再確認'});
    review=healthy;
    await user.click(screen.getByRole('button',{name:'再確認'}));
    await waitFor(()=>expect(screen.queryByRole('button',{name:'再確認'})).not.toBeInTheDocument());
    expect(get()).toHaveBeenCalledTimes(3);
    expect(repair()).not.toHaveBeenCalled();
  });

  it('lists missing candidates for explicit confirmation and never resends automatically', async () => {
    const user=userEvent.setup();
    review={candidates:[candidate],held:2};
    mount();
    await screen.findByRole('button',{name:'不足分を確認'});
    expect(repair()).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button',{name:'不足分を確認'}));
    await screen.findByRole('dialog',{name:'クラウドに不足しているマスター'});
    expect(screen.getByText('種雄牛：検証用マスター')).toBeInTheDocument();
    await user.click(screen.getByRole('button',{name:'キャンセル'}));
    expect(repair()).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button',{name:'不足分を確認'}));
    await user.click(screen.getByRole('button',{name:'不足分のみ再送'}));
    await waitFor(()=>expect(repair()).toHaveBeenCalledWith([candidate]));
    await waitFor(()=>expect(screen.queryByRole('button',{name:'不足分を確認'})).not.toBeInTheDocument());
  });
});
