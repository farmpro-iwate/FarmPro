import { describe, expect, it } from 'vitest';
import { shouldShowFreeBreedingFemaleLimitNotice as show } from './freeBreedingFemaleLimitNotice';

const female = { sex: '雌' };
const male = { sex: '雄' };

describe('Free cattle register limit Standard notice', () => {
  it('does not show for 9 breeding females in Free', () => {
    expect(show('free', Array(9).fill(female))).toBe(false);
  });

  it('shows for exactly 10 breeding females in Free', () => {
    expect(show('free', Array(10).fill(female))).toBe(true);
  });

  it('does not count male cattle toward the Free female limit', () => {
    expect(show('free', [...Array(9).fill(female), male])).toBe(false);
    expect(show('free', [...Array(10).fill(female), male])).toBe(true);
  });

  it('does not count growing females toward the breeding female threshold', () => {
    const growingFemale = { sex: '雌', stage: '育成牛' };
    expect(show('free', [...Array(9).fill(female), growingFemale])).toBe(false);
    expect(show('free', [...Array(10).fill(female), growingFemale])).toBe(true);
  });

  it('does not show for Standard or Pro, even at 10 females', () => {
    expect(show('standard', Array(10).fill(female))).toBe(false);
    expect(show('pro', Array(10).fill(female))).toBe(false);
  });

  it('shows only at the exact threshold, not for anomalous over-limit ledgers', () => {
    expect(show('free', Array(11).fill(female))).toBe(false);
  });
});
