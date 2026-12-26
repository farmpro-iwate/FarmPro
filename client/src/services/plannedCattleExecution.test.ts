import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getSchedule } from './scheduleApi';
import { getCattleList } from './api';
import { getCalfList } from './calfApi';
import { plannedExecutionReturnTo, verifyPlannedCattleExecution } from './plannedCattleExecution';

vi.mock('./scheduleApi', () => ({ getSchedule: vi.fn() }));
vi.mock('./api', () => ({ getCattleList: vi.fn() }));
vi.mock('./calfApi', () => ({ getCalfList: vi.fn() }));

const cow = { id: 55, earTag: '1234', name: '母牛' };
const schedule = { id: 9, title: '発情確認', status: '未完了', targetNumber: '1234', targetName: '母牛' };

beforeEach(() => {
  vi.mocked(getSchedule).mockResolvedValue(schedule as any);
  vi.mocked(getCattleList).mockResolvedValue([cow] as any);
  vi.mocked(getCalfList).mockResolvedValue([]);
});

describe('planned cattle execution', () => {
  it('uses the exact source plan and verified animal', async () => {
    await expect(verifyPlannedCattleExecution('9', 'heat', '55', '1234', '母牛')).resolves.toBe('schedule:9');
  });
  it('rejects wrong action, changed target, ambiguity, closed or synchronization steps', async () => {
    await expect(verifyPlannedCattleExecution('9', 'calving', '55', '1234', '母牛')).rejects.toThrow('一致しません');
    await expect(verifyPlannedCattleExecution('9', 'heat', '56', '1234', '母牛')).rejects.toThrow('一致しません');
    vi.mocked(getCalfList).mockResolvedValue([{ id: 3, calfNumber: '1234' }] as any);
    await expect(verifyPlannedCattleExecution('9', 'heat', '55', '1234', '母牛')).rejects.toThrow('一致しません');
    vi.mocked(getCalfList).mockResolvedValue([]);
    for (const row of [{...schedule,status:'完了'}, {...schedule,synchronizationProgramId:'program'}]) {
      vi.mocked(getSchedule).mockResolvedValue(row as any);
      await expect(verifyPlannedCattleExecution('9', 'heat', '55', '1234', '母牛')).rejects.toThrow('一致しません');
    }
  });
  it('returns only to supported internal destinations', () => {
    expect(plannedExecutionReturnTo('/', '/breedings')).toBe('/');
    expect(plannedExecutionReturnTo('/calendar', '/breedings')).toBe('/calendar');
    expect(plannedExecutionReturnTo('https://external.invalid', '/breedings')).toBe('/breedings');
  });
});

it('does not overwrite executed or differently linked breeding operations',async()=>{
  const {loadPlannedExecution,breedingExecutionCandidate}=await import('./plannedCattleExecution');
  vi.mocked(getSchedule).mockResolvedValue({...schedule,title:'種付'} as any);
  const ctx=await loadPlannedExecution('9','ai');
  const heat={cowEarTag:'1234',heatDate:'2026-12-22',breedingMethod:'未選択'};
  expect(breedingExecutionCandidate(ctx,'ai',heat)).toBe(true);
  expect(breedingExecutionCandidate(ctx,'ai',{...heat,inseminationDate:'2026-12-23'})).toBe(false);
  expect(breedingExecutionCandidate(ctx,'ai',{...heat,inseminationScheduleId:'schedule:99'})).toBe(false);
  expect(breedingExecutionCandidate(ctx,'et',{...heat,breedingMethod:'種付'})).toBe(false);
  expect(breedingExecutionCandidate(ctx,'pregnancy',{...heat,inseminationDate:'2026-12-01',pregnancyResult:'未鑑定'})).toBe(true);
  expect(breedingExecutionCandidate(ctx,'pregnancy',{...heat,inseminationDate:'2026-12-01',pregnancyResult:'受胎'})).toBe(false);
});
