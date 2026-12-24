import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertPage } from './AlertPage';
import * as cattleApi from '../services/api';
import * as cattlePlanSnapshotService from '../services/cattlePlanSnapshot';
import * as scheduleApi from '../services/scheduleApi';
import * as breedingApi from '../services/breedingApi';
import * as vaccineApi from '../services/vaccineApi';
import * as treatmentApi from '../services/treatmentApi';
import * as salesApi from '../services/salesApi';
import * as calfApi from '../services/calfApi';
import * as alertSettings from '../services/alertSettings';

describe('calf treatment alert route', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(cattleApi, 'getCattleList').mockResolvedValue([] as any);
    vi.spyOn(scheduleApi, 'getScheduleList').mockResolvedValue([] as any);
    vi.spyOn(breedingApi, 'getBreedingList').mockResolvedValue([] as any);
    vi.spyOn(vaccineApi, 'getVaccineList').mockResolvedValue([] as any);
    vi.spyOn(salesApi, 'getSalesList').mockResolvedValue([] as any);
    vi.spyOn(alertSettings, 'getAlertSettings').mockResolvedValue({
      scheduleDays: 30,
      pregnancyCheckDays: 14,
      nextHeatDays: 14,
      recheckDays: 14,
      calvingDays: 60,
      vaccineDays: 30,
    } as any);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('shares market hoof completion and exact calf navigation with home', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 24, 12));
    const birthday = '2026-04-23';
    vi.mocked(salesApi.getSalesList).mockResolvedValue(['8765','9999'].map((number, i) => ({
      id: String(i), status: '出荷予定', targetType: '子牛', targetNumber: number, targetName: `架空牛${i}`,
      birthday, shippingPlanDate: '2027-01-20',
    })) as any);
    vi.spyOn(calfApi, 'getCalfList').mockResolvedValue(['8765','9999'].map((number, i) => ({
      id: 90 + i, calfNumber: number, name: `架空牛${i}`, birthday,
    })) as any);
    vi.spyOn(treatmentApi, 'getTreatmentList').mockResolvedValue([{
      id: 'hoof-actual', targetNumber: '8765', recordType: '削蹄', treatmentDate: '2026-12-23', progress: '回復',
    }] as any);
    render(<MemoryRouter><AlertPage /></MemoryRouter>);
    const link = await screen.findByRole('link', { name: '開く' });
    expect(link).toHaveAttribute('href', '/calves/91');
    expect(screen.queryByText(/8765/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/9999/).length).toBeGreaterThan(0);
  });

  it('opens the calf chart instead of the treatment history for an active calf treatment', async () => {
    vi.spyOn(treatmentApi, 'getTreatmentList').mockResolvedValue([{
      id: 10,
      targetNumber: '5754',
      targetName: '子牛A',
      treatmentDate: '2026-10-04',
      progress: '治療中',
      symptom: '下痢',
    }] as any);
    vi.spyOn(calfApi, 'getCalfList').mockResolvedValue([{
      id: 55,
      calfNumber: '5754',
      name: '子牛A',
      birthday: '2026-08-01',
    }] as any);

    render(<MemoryRouter><AlertPage /></MemoryRouter>);

    const link = await screen.findByRole('link', { name: '開く' });
    expect(link).toHaveAttribute('href', '/calves/55');
  });

  it('keeps the treatment history fallback when the treatment cannot be matched to a calf', async () => {
    vi.spyOn(treatmentApi, 'getTreatmentList').mockResolvedValue([{
      id: 11,
      targetNumber: '9999',
      targetName: '未特定',
      treatmentDate: '2026-10-04',
      progress: '治療中',
    }] as any);
    vi.spyOn(calfApi, 'getCalfList').mockResolvedValue([] as any);

    render(<MemoryRouter><AlertPage /></MemoryRouter>);

    const link = await screen.findByRole('link', { name: '開く' });
    expect(link).toHaveAttribute('href', '/treatments');
  });
  it('uses a unique calf name when an old treatment record has no ear tag', async () => {
    vi.spyOn(treatmentApi, 'getTreatmentList').mockResolvedValue([{
      id: 12,
      targetNumber: '',
      targetName: 'あいうえお',
      treatmentDate: '2026-10-04',
      progress: '治療中',
      symptom: '下痢',
    }] as any);
    vi.spyOn(calfApi, 'getCalfList').mockResolvedValue([{
      id: 89,
      calfNumber: '6891',
      name: 'あいうえお',
      birthday: '2026-07-21',
    }] as any);

    render(<MemoryRouter><AlertPage /></MemoryRouter>);

    const link = await screen.findByRole('link', { name: '開く' });
    expect(link).toHaveAttribute('href', '/calves/89');
  });

  it('does not guess by name when more than one calf has the same name', async () => {
    vi.spyOn(treatmentApi, 'getTreatmentList').mockResolvedValue([{
      id: 13,
      targetNumber: '',
      targetName: '同名',
      treatmentDate: '2026-10-04',
      progress: '治療中',
    }] as any);
    vi.spyOn(calfApi, 'getCalfList').mockResolvedValue([
      { id: 90, calfNumber: '7001', name: '同名', birthday: '2026-07-01' },
      { id: 91, calfNumber: '7002', name: '同名', birthday: '2026-07-02' },
    ] as any);

    render(<MemoryRouter><AlertPage /></MemoryRouter>);

    const link = await screen.findByRole('link', { name: '開く' });
    expect(link).toHaveAttribute('href', '/treatments');
  });

  it('uses a unique calf name when a stale target number remains on an old treatment record', async () => {
    vi.spyOn(treatmentApi, 'getTreatmentList').mockResolvedValue([{
      id: 14,
      targetNumber: 'OLD-123',
      targetName: 'あいうえお',
      treatmentDate: '2026-10-04',
      progress: '治療中',
      symptom: '下痢',
    }] as any);
    vi.spyOn(calfApi, 'getCalfList').mockResolvedValue([{
      id: 89,
      calfNumber: '6891',
      name: 'あいうえお',
      birthday: '2026-07-21',
    }] as any);

    render(<MemoryRouter><AlertPage /></MemoryRouter>);

    const link = await screen.findByRole('link', { name: '開く' });
    expect(link).toHaveAttribute('href', '/calves/89');
  });

  it('shows only breeding and calving alerts when opened from the home breeding-attention card', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const service = new Date();
    service.setDate(service.getDate() - 42);
    vi.spyOn(cattleApi, 'getCattleList').mockResolvedValue([{ id: 'cow-0254', earTag: '0254', name: 'おと' }] as any);
    vi.spyOn(cattlePlanSnapshotService, 'getCattlePlanSnapshot').mockResolvedValue({
      breedings: [{ id: 21, cowEarTag: '0254', cowName: 'おと', pregnancyResult: '未鑑定',
        inseminationDate: service.toISOString().slice(0, 10), pregnancyCheckExpectedDate: today }],
      calvings: [], sales: [], cycleDays: 21, unavailable: [],
    });

    vi.spyOn(breedingApi, 'getBreedingList').mockResolvedValue([{
      id: 21,
      cowEarTag: '0254',
      cowName: 'おと',
      pregnancyResult: '未鑑定',
      breedingStatus: '',
      pregnancyCheckExpectedDate: today,
    }] as any);
    vi.spyOn(treatmentApi, 'getTreatmentList').mockResolvedValue([{
      id: 22,
      targetNumber: '5754',
      targetName: '子牛A',
      treatmentDate: '2026-10-04',
      progress: '治療中',
      symptom: '下痢',
    }] as any);
    vi.spyOn(calfApi, 'getCalfList').mockResolvedValue([{
      id: 55,
      calfNumber: '5754',
      name: '子牛A',
      birthday: '2026-08-01',
    }] as any);

    render(
      <MemoryRouter initialEntries={['/alerts?scope=breeding']}>
        <AlertPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('繁殖要対応アラート')).toBeInTheDocument();
    // The heading exists before the asynchronous records have loaded.
    expect(await screen.findByText('0254 おと')).toBeInTheDocument();
    expect(screen.getByText('妊娠鑑定')).toBeInTheDocument();
    expect(screen.queryByText('子牛A')).not.toBeInTheDocument();
    expect(screen.queryByText('治療中')).not.toBeInTheDocument();

  });

  it('removes recovered treatment alerts but keeps an unexpired withdrawal warning', async () => {
    const future = new Date();
    future.setDate(future.getDate() + 5);
    const withdrawalEndDate = future.toISOString().slice(0, 10);
    vi.spyOn(treatmentApi, 'getTreatmentList').mockResolvedValue([
      { id: 1, targetNumber: 'OLD-123', targetName: 'あいうえお', treatmentDate: '2026-10-03', progress: '治療中', withdrawalEndDate },
      { id: 2, targetNumber: '6891', targetName: 'あいうえお', treatmentDate: '2026-10-04', progress: '回復', treatmentCourseId: 'treatment:1' },
    ] as any);
    vi.spyOn(calfApi, 'getCalfList').mockResolvedValue([] as any);

    render(<MemoryRouter><AlertPage /></MemoryRouter>);

    expect(await screen.findByText('休薬期間中')).toBeInTheDocument();
    expect(screen.queryByText('治療中')).not.toBeInTheDocument();
    expect(screen.queryByText('要再診')).not.toBeInTheDocument();
  });

  it('shows the computed pregnancy diagnosis date when the stored expected date is blank', async () => {
    const today = new Date();
    const service = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 43);
    const inseminationDate = [service.getFullYear(), String(service.getMonth() + 1).padStart(2, '0'), String(service.getDate()).padStart(2, '0')].join('-');
    vi.spyOn(cattleApi, 'getCattleList').mockResolvedValue([{ id: 901, earTag: 'TEST-901', name: 'テスト母牛' }] as any);
    vi.spyOn(breedingApi, 'getBreedingList').mockResolvedValue([{
      id: 'b901', cowEarTag: 'TEST-901', cowName: 'テスト母牛',
      breedingMethod: '人工授精', inseminationDate, pregnancyCheckExpectedDate: '',
      pregnancyCheckDate: '', pregnancyResult: '未鑑定',
    }] as any);
    vi.spyOn(treatmentApi, 'getTreatmentList').mockResolvedValue([] as any);
    vi.spyOn(calfApi, 'getCalfList').mockResolvedValue([] as any);

    render(<MemoryRouter><AlertPage /></MemoryRouter>);

    expect(await screen.findByText('妊娠鑑定')).toBeInTheDocument();
    expect(screen.getByText('テスト母牛')).toBeInTheDocument();
    expect(screen.getAllByText('1日超過').length).toBeGreaterThan(0);
  });

});
