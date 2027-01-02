import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsPage } from './SettingsPage';
import * as settingsApi from '../services/settingsApi';
import * as alertSettingsApi from '../services/alertSettings';
import * as authClient from '../services/authClient';
import * as notifications from '../services/deviceNotifications';
import * as workerHealth from '../services/pushWorkerHealth';

vi.mock('../components/AccountSecurityCard', () => ({
  AccountSecurityCard: () => <div>アカウントセキュリティ</div>,
}));

const baseSettings = {
  farmName: '関口農場',
  ownerName: '関口',
  staffName: '',
  phone: '',
  address: '岩手県',
  estrousCycleDays: 21,
  defaultTaxRate: '10',
  farmExpenseAllocation: 'none',
  farmExpenseAllocationTarget: 'calf',
  farmExpenseAllocationPeriod: 'monthly',
  farmExpenseAllocationMethod: 'headcount',
  breedingCattleAcquisitionAllocationParity: 7,
  productionCostSettingsConfirmed: true,
  bullMasters: [],
  supplierMasters: [],
  memo: '',
};

const baseAlerts = {
  scheduleDays: 3,
  pregnancyCheckDays: 7,
  nextHeatDays: 3,
  recheckDays: 3,
  calvingDays: 7,
  vaccineDays: 7,
};

describe('SettingsPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(settingsApi, 'getFarmSettingsForPageOpen').mockResolvedValue(baseSettings as any);
    vi.spyOn(alertSettingsApi, 'getAlertSettings').mockResolvedValue(baseAlerts as any);
    vi.spyOn(authClient, 'getStoredAuthUser').mockReturnValue({
      id: 'u1',
      email: 'test@example.com',
      name: '関口',
      farmName: '関口農場',
      plan: 'standard',
    } as any);
    vi.spyOn(notifications, 'getDeviceNotificationStatus').mockReturnValue('unsupported');
  });

  afterEach(() => cleanup());

  it('農場名と発情周期を編集して保存できる', async () => {
    const update = vi.spyOn(settingsApi, 'updateFarmSettings').mockImplementation(async (value: any) => value);
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>,
    );

    await screen.findByRole('heading', { name: '農場設定' });

    const farmName = screen.getByLabelText('農場名');
    await user.clear(farmName);
    await user.type(farmName, '新・関口農場');

    const cycle = screen.getByLabelText(/発情周期/);
    await user.clear(cycle);
    await user.type(cycle, '22');

    await user.click(screen.getByRole('button', { name: '設定を保存' }));

    expect(update).toHaveBeenCalledWith(expect.objectContaining({
      farmName: '新・関口農場',
      estrousCycleDays: 22,
      productionCostSettingsConfirmed: true,
    }));
    expect(await screen.findByText('農場設定を保存しました。')).toBeInTheDocument();
  });

  it('生産費設定未確認では設定保存ボタンを押せない', async () => {
    vi.spyOn(settingsApi, 'getFarmSettingsForPageOpen').mockResolvedValue({
      ...baseSettings,
      productionCostSettingsConfirmed: false,
    } as any);

    render(
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>,
    );

    await screen.findByRole('heading', { name: '農場設定' });

    expect(screen.getByRole('button', { name: '設定を保存' })).toBeDisabled();
    expect(screen.getByText('初回のみ確認が必要です。チェックすると「設定を保存」できるようになります。')).toBeInTheDocument();
  });

  it('確認チェック後に生産費設定を保存できる', async () => {
    vi.spyOn(settingsApi, 'getFarmSettingsForPageOpen').mockResolvedValue({
      ...baseSettings,
      productionCostSettingsConfirmed: false,
    } as any);
    const update = vi.spyOn(settingsApi, 'updateFarmSettings').mockImplementation(async (value: any) => value);
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>,
    );

    await screen.findByRole('heading', { name: '農場設定' });

    await user.click(screen.getByRole('checkbox', { name: '上記の生産費・経費設定を確認しました' }));
    await user.click(screen.getByRole('button', { name: '設定を保存' }));

    expect(update).toHaveBeenCalledWith(expect.objectContaining({
      productionCostSettingsConfirmed: true,
    }));
  });

  it('アラート通知日数を変更して保存できる', async () => {
    const saveAlerts = vi.spyOn(alertSettingsApi, 'saveAlertSettings').mockImplementation(async (value: any) => value);
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>,
    );

    await screen.findByRole('heading', { name: '農場設定' });

    const pregnancy = screen.getByLabelText(/妊娠鑑定（日前）/);
    await user.clear(pregnancy);
    await user.type(pregnancy, '10');

    const calving = screen.getByLabelText(/分娩予定（日前）/);
    await user.clear(calving);
    await user.type(calving, '14');

    await user.click(screen.getByRole('button', { name: 'アラート設定を保存' }));

    expect(saveAlerts).toHaveBeenCalledWith(expect.objectContaining({
      pregnancyCheckDays: 10,
      calvingDays: 14,
    }));
    expect(await screen.findByText('アラート通知日数を保存しました。')).toBeInTheDocument();
  });
  it('Freeはアプリ内アラート設定を維持し、プッシュ通知の許可ボタンは出さない', async () => {
    vi.spyOn(authClient, 'getStoredAuthUser').mockReturnValue({
      id: 'free-user', plan: 'free', email: 'free@example.invalid',
    } as any);
    render(<MemoryRouter><SettingsPage /></MemoryRouter>);
    await screen.findByRole('heading', { name: '農場設定' });
    expect(screen.getByText('端末への自動通知：Standard・Pro版の機能')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '端末通知を許可する' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '通知プログラムの状態確認' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'アラート設定を保存' })).toBeInTheDocument();
    expect(screen.getByLabelText(/妊娠鑑定（日前）/)).toHaveValue(7);
  });

  it('Standardでは通知許可ボタンを引き続き利用できる', async () => {
    vi.spyOn(notifications, 'getDeviceNotificationStatus').mockReturnValue('default');
    render(<MemoryRouter><SettingsPage /></MemoryRouter>);
    await screen.findByRole('heading', { name: '農場設定' });
    expect(screen.getByRole('button', { name: '端末通知を許可する' })).toBeEnabled();
    expect(screen.queryByText('端末への自動通知：Standard・Pro版の機能')).not.toBeInTheDocument();
  });

  it('端末単位の通知停止と再登録ができる', async () => {
    vi.spyOn(notifications, 'getDeviceNotificationStatus').mockReturnValue('granted');
    vi.spyOn(notifications, 'getDevicePushState').mockResolvedValue('active');
    const stop = vi.spyOn(notifications, 'stopDeviceNotifications').mockResolvedValue({
      stopped: true, browserStopped: true, serverStopped: true,
    });
    const register = vi.spyOn(notifications, 'registerServerPushSubscription').mockResolvedValue(true);
    const user = userEvent.setup();
    render(<MemoryRouter><SettingsPage /></MemoryRouter>);
    await screen.findByText('自動通知：有効');
    await user.click(screen.getByRole('button', { name: 'この端末の通知を停止する' }));
    expect(stop).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('自動通知：停止中・未登録')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'アラート設定を保存' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '端末通知を有効にする' }));
    expect(register).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('自動通知：有効')).toBeInTheDocument();
  });

  it.each(['granted', 'default', 'denied', 'unsupported'] as const)('Standardの通知状態%sで状態確認ボタンが表示され、通知を変更せず結果を確認できる', async (permission) => {
    vi.spyOn(notifications, 'getDeviceNotificationStatus').mockReturnValue(permission);
    vi.spyOn(notifications, 'getDevicePushState').mockResolvedValue('inactive');
    const register = vi.spyOn(notifications, 'registerServerPushSubscription');
    const request = vi.spyOn(notifications, 'requestDeviceNotificationPermission');
    const send = vi.spyOn(notifications, 'sendServerPushTest');
    const stop = vi.spyOn(notifications, 'stopDeviceNotifications');
    const check = vi.spyOn(workerHealth, 'checkPushWorkerHealth').mockResolvedValue({
      update: 'checked', worker: 'current', control: 'stopped', receipt: 'unknown',
    });
    render(<MemoryRouter><SettingsPage /></MemoryRouter>);
    await screen.findByRole('heading', { name: '農場設定' });
    await userEvent.setup().click(screen.getByRole('button', { name: '通知プログラムの状態確認' }));
    expect(check).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('通知プログラム：対応版が稼働中')).toBeInTheDocument();
    expect(screen.getByText('端末内設定：停止中')).toBeInTheDocument();
    for (const mutation of [register, request, send, stop]) expect(mutation).not.toHaveBeenCalled();
  });

  it('Proの通知プログラム確認で更新・通信失敗を表示できる', async () => {
    vi.spyOn(authClient, 'getStoredAuthUser').mockReturnValue({ id: 'pro-user', plan: 'pro', email: 'pro@example.invalid' } as any);
    vi.spyOn(workerHealth, 'checkPushWorkerHealth').mockResolvedValue({
      update: 'failed', worker: 'current', control: 'enabled', receipt: 'communication_failed',
    });
    render(<MemoryRouter><SettingsPage /></MemoryRouter>);
    await screen.findByRole('heading', { name: '農場設定' });
    await userEvent.setup().click(screen.getByRole('button', { name: '通知プログラムの状態確認' }));
    expect(await screen.findByText('更新確認に失敗しました。')).toBeInTheDocument();
    expect(screen.getByText('通知結果の通信に失敗しました。')).toBeInTheDocument();
  });

});

