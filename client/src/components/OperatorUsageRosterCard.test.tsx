import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {OperatorUsageRosterCard} from './OperatorUsageRosterCard';
import {getUsageRoster,setUsageClassification,type UsageRosterEntry} from '../services/usageAnalyticsClient';
vi.mock('../services/usageAnalyticsClient',()=>({getUsageRoster:vi.fn(),setUsageClassification:vi.fn()}));
const users=['new','operator'].map(id=>({id,farmName:'架空農場',name:id,email:id+'@example.invalid',active:true}));
const entries:UsageRosterEntry[]=[
  {accountId:'new',kind:'unreviewed',locked:false},
  {accountId:'operator',kind:'test',locked:true},
];
beforeEach(()=>vi.resetAllMocks());
afterEach(cleanup);
describe('operator roster management',()=>{
  it('requires explicit loading and saving; refreshes summary after confirmation',async()=>{
    const changed=vi.fn();
    vi.mocked(getUsageRoster).mockResolvedValue(entries);
    vi.mocked(setUsageClassification).mockResolvedValue([{...entries[0],kind:'general'},entries[1]]);
    render(<OperatorUsageRosterCard accountId="fixture" users={users} onChanged={changed}/>);
    expect(getUsageRoster).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'集計区分を確認'}));
    const selector=await screen.findByLabelText('区分を変更する利用者');
    fireEvent.change(selector,{target:{value:'new'}});
    const button=screen.getByRole('button',{name:'集計区分を保存'});
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText('変更後の集計区分'),{target:{value:'general'}});
    expect(setUsageClassification).not.toHaveBeenCalled();
    fireEvent.click(button);
    await screen.findByText('集計区分を変更しました。集計を更新してください。');
    expect(setUsageClassification).toHaveBeenCalledWith('fixture','new','general','unreviewed',expect.any(AbortSignal));
    expect(changed).toHaveBeenCalledTimes(1);
  });
  it('fixed accounts cannot be edited and uncertain saves invalidate previous state',async()=>{
    const changed=vi.fn();
    vi.mocked(getUsageRoster).mockResolvedValue(entries);
    vi.mocked(setUsageClassification).mockRejectedValue(Error('fixture'));
    render(<OperatorUsageRosterCard accountId="fixture" users={users} onChanged={changed}/>);
    fireEvent.click(screen.getByRole('button',{name:'集計区分を確認'}));
    const selector=await screen.findByLabelText('区分を変更する利用者');
    fireEvent.change(selector,{target:{value:'operator'}});
    expect(screen.queryByRole('button',{name:'集計区分を保存'})).toBeNull();
    fireEvent.change(selector,{target:{value:'new'}});
    fireEvent.change(screen.getByLabelText('変更後の集計区分'),{target:{value:'test'}});
    fireEvent.click(screen.getByRole('button',{name:'集計区分を保存'}));
    await screen.findByText('変更結果を確認できません。集計区分を再確認してください。');
    expect(screen.queryByLabelText('区分を変更する利用者')).toBeNull();
    expect(changed).toHaveBeenCalledTimes(1);
  });
});
