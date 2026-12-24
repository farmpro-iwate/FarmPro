import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {MemoryRouter,Routes,Route} from 'react-router-dom';
import {afterEach,describe,it,expect,vi} from 'vitest';
import {PregnancyCheckEdit} from './PregnancyCheckEdit';
import * as breeding from '../services/breedingApi';
import * as expenses from '../services/expensesApi';
import * as schedule from '../services/scheduleApi';
import * as cattle from '../services/api';
import * as calf from '../services/calfApi';
const row={id:'b1',cowEarTag:'1234',cowName:'母牛',inseminationDate:'2020-10-01',breedingMethod:'種付',breedingStatus:'種付実施',
 pregnancyCheckDate:'2020-11-01',pregnancyCheckExpectedDate:'2020-11-01',pregnancyResult:'再鑑定予定',recheckExpectedDate:'2020-11-15',
 pregnancyScheduleId:'schedule:8',pregnancyCheckCost:'2000',updatedAt:'2020-11-01T00:00:00Z',note:'前回の備考'};
function setup(q='?recheck=1&plannedScheduleId=9&returnTo=/alerts'){
  vi.spyOn(breeding,'getBreeding').mockResolvedValue(row as any);
  vi.spyOn(breeding,'getBreedingList').mockResolvedValue([row] as any);
  vi.spyOn(breeding,'updateBreeding').mockResolvedValue(row as any);
  vi.spyOn(expenses,'getExpensesList').mockResolvedValue([]);
  vi.spyOn(schedule,'getSchedule').mockResolvedValue({id:9,title:'再鑑定',targetNumber:'1234',status:'未完了',dueDate:'2020-11-15'} as any);
  vi.spyOn(cattle,'getCattleList').mockResolvedValue([{id:1,earTag:'1234',name:'母牛'}] as any);
  vi.spyOn(calf,'getCalfList').mockResolvedValue([]);
  render(<MemoryRouter initialEntries={['/pregnancy-checks/b1/edit'+q]}><Routes><Route path="/pregnancy-checks/:id/edit" element={<PregnancyCheckEdit/>}/><Route path="/alerts" element={<p>元のアラート</p>}/></Routes></MemoryRouter>);
}
afterEach(()=>{cleanup();vi.restoreAllMocks();});
describe('pregnancy recheck form',()=>{
 it('starts with empty actual fields, archives first check and links only the new plan',async()=>{
  setup();
  expect(await screen.findByRole('heading',{name:'再鑑定を登録'})).toBeInTheDocument();
  expect(screen.getByLabelText(/妊娠鑑定実施日/)).toHaveValue('');
  expect(screen.getByText(/2020-11-01.*前回/)).toBeInTheDocument();
  expect(screen.queryByLabelText('妊娠鑑定費（円）')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'受胎'}));
  fireEvent.change(screen.getByLabelText(/妊娠鑑定実施日/),{target:{value:'2020-11-16'}});
  fireEvent.click(screen.getByRole('button',{name:'再鑑定を保存'}));
  await waitFor(()=>expect(breeding.updateBreeding).toHaveBeenCalledWith('b1',expect.objectContaining({
    pregnancyCheckDate:'2020-11-16',pregnancyResult:'受胎',pregnancyScheduleId:'schedule:9',
    pregnancyCheckId:expect.stringMatching(/^recheck-/),pregnancyCheckHistory:[expect.objectContaining({date:'2020-11-01',result:'再鑑定予定',scheduleId:'schedule:8',cost:'2000'})],
  }),row.updatedAt));
  expect(await screen.findByText('元のアラート')).toBeInTheDocument();
 });
 it('blocks save when prior examination changed after opening',async()=>{
  setup();
  fireEvent.click(await screen.findByRole('button',{name:'受胎'}));
  vi.mocked(breeding.getBreeding).mockResolvedValue({...row,pregnancyResult:'受胎',updatedAt:'other'} as any);
  fireEvent.change(screen.getByLabelText(/妊娠鑑定実施日/),{target:{value:'2020-11-16'}});
  fireEvent.click(screen.getByRole('button',{name:'再鑑定を保存'}));
  await waitFor(()=>expect(screen.getByText(/対象の繁殖記録が変更された/)).toBeInTheDocument());
  expect(breeding.updateBreeding).not.toHaveBeenCalled();
 });
});
