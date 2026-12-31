import {describe,expect,it} from 'vitest';
import {formatJstDay,formatMetric,metricKeys,parseConsent,parseSummary,type UsageSummary} from './usageAnalyticsResponse';
const summary=():UsageSummary=>({available:true,startDay:20700,day:20800,periodDays:30,unknownFree:0,
  metrics:Object.fromEntries(metricKeys.map(k=>[k,{status:'unmeasured',value:null}])) as UsageSummary['metrics']});
describe('analytics response validation',()=>{
  it('renders measured zero differently from unknown',()=>{
    expect(formatMetric({status:'measured',value:0})).toBe('0');
    expect(formatMetric({status:'unmeasured',value:null})).toBe('―');
    expect(formatMetric(undefined)).toBe('―');
    expect(formatJstDay(null)).toBe('未開始');
  });
  it('rejects contradictory measured results and missing fields',()=>{
    const value=summary();
    expect(parseSummary(value,30).metrics.freeRegistered.value).toBeNull();
    expect(()=>parseSummary(value,7)).toThrow();
    value.metrics.freeRegistered={status:'measured',value:0};
    expect(()=>parseSummary({...value,unknownFree:1},30)).toThrow();
    expect(()=>parseSummary({...value,available:false},30)).toThrow();
    expect(()=>parseSummary({...value,metrics:{}},30)).toThrow();
  });
  it('rejects invalid consent versions or generations',()=>{
    expect(parseConsent({available:false,enabled:true,version:1,generation:null}).enabled).toBe(true);
    expect(()=>parseConsent({available:true,enabled:true,version:1,generation:null})).toThrow();
    expect(()=>parseConsent({available:true,enabled:false,version:2,generation:null})).toThrow();
  });
});

describe('advance consent responses',()=>{
  it('permits consent reception without issuing a generation',()=>{
    const value={available:false,consentAvailable:true,enabled:true,version:1,generation:null};
    expect(parseConsent(value).consentAvailable).toBe(true);
    expect(()=>parseConsent({...value,generation:'22222222-2222-4222-8222-222222222222'})).toThrow();
    expect(()=>parseConsent({...value,available:true,consentAvailable:false})).toThrow();
  });
  it('accepts a consent-only count separately from unmeasured usage',()=>{
    const value={...summary(),available:false,startDay:null,consentReceptionCount:0};
    expect(parseSummary(value,30).consentReceptionCount).toBe(0);
    expect(()=>parseSummary({...value,consentReceptionCount:-1},30)).toThrow();
    expect(()=>parseSummary({...value,available:true},30)).toThrow();
  });
});
