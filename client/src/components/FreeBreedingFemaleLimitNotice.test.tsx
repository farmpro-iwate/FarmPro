import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { FreeBreedingFemaleLimitNotice } from './FreeBreedingFemaleLimitNotice';
import { shouldShowFreeBreedingFemaleLimitNotice as visible } from '../utils/freeBreedingFemaleLimitNotice';

afterEach(cleanup);

function renderCattleNotice(plan: 'free' | 'standard', femaleCount: number) {
  return render(
    <MemoryRouter>
      {visible(plan, Array.from({ length: femaleCount }, () => ({ sex: '雌' })))
        ? <FreeBreedingFemaleLimitNotice /> : null}
    </MemoryRouter>,
  );
}

describe('Free cattle list inline Standard notice', () => {
  it('renders nothing at 9 females', () => {
    const view = renderCattleNotice('free', 9);
    expect(view.container).toBeEmptyDOMElement();
  });

  it('renders exact copy and navigates only to the existing Standard page at 10 females', () => {
    renderCattleNotice('free', 10);
    expect(screen.getByRole('note')).toHaveTextContent('11頭目も管理したい方へ。Standardなら繁殖雌牛50頭まで登録できます。');
    const link = screen.getByRole('link', { name: '［Standardを見る］' });
    expect(link).toHaveAttribute('href', '/paid-plan?plan=standard');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector('form')).toBeNull();
  });

  it('does not render at 9 breeding females plus a growing female', () => {
    const cattle = [...Array.from({ length: 9 }, () => ({ sex: '雌' })), { sex: '雌', stage: '育成牛' }];
    const view = render(<MemoryRouter>{visible('free', cattle) ? <FreeBreedingFemaleLimitNotice /> : null}</MemoryRouter>);
    expect(view.container).toBeEmptyDOMElement();
  });

  it('renders nothing for Standard at 10 females', () => {
    const view = renderCattleNotice('standard', 10);
    expect(view.container).toBeEmptyDOMElement();
  });
});
