import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TodayTasks } from './TodayTasks';
import * as schedules from '../services/scheduleApi';
import * as treatments from '../services/treatmentApi';
import * as calves from '../services/calfApi';
import * as cattle from '../services/api';
import * as vaccines from '../services/vaccineApi';
import * as blv from '../services/blvApi';
import * as sales from '../services/salesApi';
import * as breeding from '../services/breedingApi';
import * as calving from '../services/scheduleCalvingEvidence';

describe('planned work vs actual execution', () => {
  const today = '2026-12-24';
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026,11,24,12));
    vi.spyOn(schedules,'getScheduleList').mockResolvedValue([
      { id: 1, title: '去勢', targetNumber: '8765', targetName: '旧名号', status: '未完了', dueDate: '2026-12-22' },
      { id: 2, title: '去勢', targetNumber: '9999', targetName: '別の牛', status: '未完了', dueDate: '2026-12-22' },
    ] as any);
    vi.spyOn(calves,'getCalfList').mockResolvedValue([
      { id: 89, calfNumber: '8765', name: '現在の名号', birthday: '2026-07-21' },
      { id: 90, calfNumber: '9999', name: '別の牛', birthday: '2026-07-21' },
    ] as any);
    vi.spyOn(cattle,'getCattleList').mockResolvedValue([]);
    vi.spyOn(vaccines,'getVaccineList').mockResolvedValue([]);
    vi.spyOn(blv,'getBlvTestList').mockResolvedValue([]);
    vi.spyOn(sales,'getSalesList').mockResolvedValue([]);
    vi.spyOn(breeding,'getBreedingList').mockResolvedValue([]);
    vi.spyOn(calving,'getScheduleCalvingEvidence').mockResolvedValue([]);
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });
  const show = () => render(<MemoryRouter><TodayTasks /></MemoryRouter>);
  it('removes only the completed animal, opens the pending animal directly, and restores if evidence is deleted', async () => {
    const read = vi.spyOn(treatments,'getTreatmentList').mockResolvedValue([
      { id: 9, recordType: '去勢', progress: '回復', targetNumber: '8765', targetName: '現在の名号', treatmentDate: '2026-12-22' },
    ] as any);
    const view = show();
    expect(await screen.findByText('別の牛')).toBeInTheDocument();
    expect(screen.queryByText('旧名号')).not.toBeInTheDocument();
    const open = screen.getByText('開く →').closest('a')!;
    const url = new URL(open.getAttribute('href')!, 'http://localhost');
    expect(url.pathname).toBe('/treatments/new');
    expect(url.searchParams.get('calfId')).toBe('90');
    expect(url.searchParams.get('recordType')).toBe('去勢');
    view.unmount();
    read.mockResolvedValue([]);
    show();
    expect(await screen.findByText('旧名号')).toBeInTheDocument();
    expect(screen.getByText('別の牛')).toBeInTheDocument();
  });
});
