import { cleanup,fireEvent,render,screen } from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {UsageConsentCard} from './UsageConsentCard';
import {OperatorUsageSummaryCard} from './OperatorUsageSummaryCard';
import {getUsageConsent,setUsageConsent,getUsageSummary} from '../services/usageAnalyticsClient';
import {metricKeys,type UsageSummary,type UsageConsent} from '../services/usageAnalyticsResponse';
vi.mock('../services/usageAnalyticsClient',()=>({
  getUsageConsent:vi.fn(),setUsageConsent:vi.fn(),getUsageSummary:vi.fn(),
}));
const off:UsageConsent={available:true,enabled:false,version:1,generation:null};
const on:UsageConsent={...off,enabled:true,generation:'22222222-2222-4222-8222-222222222222'};
beforeEach(()=>vi.resetAllMocks());
afterEach(cleanup);
describe('optional consent card',()=>{
  it('does not grant on mount or checkbox alone; requires explicit save',async()=>{
    vi.mocked(getUsageConsent).mockResolvedValue(off);
    vi.mocked(setUsageConsent).mockResolvedValue(on);
    render(<UsageConsentCard accountId="fixture"/>);
    const button=await screen.findByRole('button',{name:'同意して協力する'});
    expect(button).toBeDisabled();
    expect(setUsageConsent).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(setUsageConsent).not.toHaveBeenCalled();
    fireEvent.click(button);
    await screen.findByText('現在の同意：同意済み');
    expect(setUsageConsent).toHaveBeenCalledTimes(1);
    expect(setUsageConsent).toHaveBeenCalledWith('fixture',true,expect.any(AbortSignal));
  });
  it('disabled collection cannot opt in',async()=>{
    vi.mocked(getUsageConsent).mockResolvedValue({...off,available:false});
    render(<UsageConsentCard accountId="fixture"/>);
    await screen.findByText(/新規同意は受け付けていません/);
    expect(screen.queryByRole('button',{name:'同意して協力する'})).toBeNull();
    expect(setUsageConsent).not.toHaveBeenCalled();
  });
  it('uncertain cancellation never claims success',async()=>{
    vi.mocked(getUsageConsent).mockResolvedValue(on);
    vi.mocked(setUsageConsent).mockRejectedValue(new Error('fixture'));
    render(<UsageConsentCard accountId="fixture"/>);
    fireEvent.click(await screen.findByRole('button',{name:'同意を取り消す'}));
    await screen.findByText('現在の同意：確認できません');
    expect(screen.queryByText('同意を取り消しました。')).toBeNull();
  });
});
describe('operator summary card',()=>{
  it('distinguishes zero from unknown and displays only aggregates',async()=>{
    const value:UsageSummary={available:true,startDay:20700,day:20800,periodDays:30,unknownFree:0,
      metrics:Object.fromEntries(metricKeys.map(k=>[k,{status:'unmeasured',value:null}])) as UsageSummary['metrics']};
    value.metrics.freeRegistered={status:'measured',value:0};
    vi.mocked(getUsageSummary).mockResolvedValue(value);
    render(<OperatorUsageSummaryCard accountId="fixture"/>);
    expect(getUsageSummary).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'集計を更新'}));
    await screen.findByText(/同意済みFree/);
    expect(screen.getAllByText('未計測・未確定').length).toBe(6);
    expect(screen.getByText('0',{exact:true})).toBeInTheDocument();
    expect(screen.queryByText('fixture')).toBeNull();
  });
  it('never replaces a fetch failure with a zero result',async()=>{
    vi.mocked(getUsageSummary).mockRejectedValue(new Error('fixture'));
    render(<OperatorUsageSummaryCard accountId="fixture"/>);
    fireEvent.click(screen.getByRole('button',{name:'集計を更新'}));
    await screen.findByText(/集計結果を取得できません/);
    expect(screen.getAllByText('取得できません').length).toBe(7);
  });
});

describe('consent reception while measurement is stopped',()=>{
  it('allows explicit user consent but clearly shows that collection has not started',async()=>{
    vi.mocked(getUsageConsent).mockResolvedValue({...off,available:false,consentAvailable:true});
    vi.mocked(setUsageConsent).mockResolvedValue({...on,available:false,consentAvailable:true,generation:null});
    render(<UsageConsentCard accountId="fixture"/>);
    await screen.findByText(/同意受付中です。利用状況の計測はまだ開始していません/);
    const button=screen.getByRole('button',{name:'同意して協力する'});
    expect(button).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(setUsageConsent).not.toHaveBeenCalled();
    fireEvent.click(button);
    await screen.findByText('現在の同意：同意済み');
    expect(setUsageConsent).toHaveBeenCalledTimes(1);
  });
  it('shows only the explicit consent count while every usage metric remains unmeasured',async()=>{
    const value:UsageSummary={available:false,startDay:null,day:20800,periodDays:30,unknownFree:0,consentReceptionCount:2,
      metrics:Object.fromEntries(metricKeys.map(k=>[k,{status:'unmeasured',value:null}])) as UsageSummary['metrics']};
    vi.mocked(getUsageSummary).mockResolvedValue(value);
    render(<OperatorUsageSummaryCard accountId="fixture"/>);
    fireEvent.click(screen.getByRole('button',{name:'集計を更新'}));
    await screen.findByText(/同意受付中（計測停止中）：同意済み一般Free 2 人/);
    expect(screen.getAllByText('未計測・未確定').length).toBe(7);
    expect(screen.queryByText('2',{exact:true})).toBeNull();
  });
});
