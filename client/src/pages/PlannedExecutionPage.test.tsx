import {render,screen,cleanup} from '@testing-library/react';
import {MemoryRouter,Routes,Route} from 'react-router-dom';
import {describe,it,expect,vi,afterEach} from 'vitest';
import {PlannedExecutionPage} from './PlannedExecutionPage';
import * as schedule from '../services/scheduleApi';
import * as cattle from '../services/api';
import * as calf from '../services/calfApi';
import * as breeding from '../services/breedingApi';
import * as sales from '../services/salesApi';
afterEach(()=>{cleanup();vi.restoreAllMocks();});
function setup(title:string,target='1234'){
 vi.spyOn(schedule,'getSchedule').mockResolvedValue({id:9,title,targetNumber:target,status:'未完了',dueDate:'2026-12-22'} as any);
 vi.spyOn(cattle,'getCattleList').mockResolvedValue([{id:55,earTag:'1234',name:'母牛'}] as any);
 vi.spyOn(calf,'getCalfList').mockResolvedValue([{id:89,calfNumber:'8765',name:'子牛'}] as any);
 return ()=>render(<MemoryRouter initialEntries={['/schedules/9/execute?returnTo=/alerts']}><Routes><Route path="/schedules/:id/execute" element={<PlannedExecutionPage/>}/></Routes></MemoryRouter>);
}
describe('planned execution routing',()=>{
 it('lists only eligible existing breeding cycles without guessing between them',async()=>{
  const show=setup('種付');
  vi.spyOn(breeding,'getBreedingList').mockResolvedValue([
    {id:'heat-1',cowEarTag:'1234',heatDate:'2026-12-21',breedingMethod:'未選択'},
    {id:'heat-2',cowEarTag:'1234',heatDate:'2026-12-22',breedingMethod:'未選択'},
    {id:'done',cowEarTag:'1234',heatDate:'2026-12-20',inseminationDate:'2026-12-20'},
    {id:'other',cowEarTag:'9999',heatDate:'2026-12-22'},
  ] as any);
  show();
  const links=await screen.findAllByRole('link',{name:'種付を実施'});
  expect(links).toHaveLength(2);
  expect(links[0]).toHaveAttribute('href',expect.stringContaining('/breedings/heat-1/insemination?plannedScheduleId=9'));
  expect(links[1]).toHaveAttribute('href',expect.stringContaining('/breedings/heat-2/insemination?plannedScheduleId=9'));
  expect(screen.queryByRole('link',{name:'発情記録を経由せず種付を登録'})).not.toBeInTheDocument();
 });
 it('reuses an existing shipping record and blocks a duplicate creation',async()=>{
  const show=setup('出荷','8765');
  vi.spyOn(sales,'getSalesList').mockResolvedValue([{id:'ship',targetType:'子牛',targetNumber:'8765',status:'出荷予定',shippingPlanDate:'2026-12-22'}] as any);
  const view=show();
  expect(await screen.findByRole('link',{name:'既存の出荷予定を実施'})).toHaveAttribute('href',expect.stringContaining('/sales/ship/edit?plannedScheduleId=9'));
  expect(sales.getSalesList).toHaveBeenCalledWith({requireCloudSync:true});
  view.unmount();
  vi.mocked(sales.getSalesList).mockResolvedValue([{id:'done',targetType:'子牛',targetNumber:'8765',status:'販売済み'}] as any);
  show();
  expect(await screen.findByText(/二重登録を防ぐため/)).toBeInTheDocument();
  expect(screen.queryByRole('link',{name:'出荷実績を登録'})).not.toBeInTheDocument();
 });
});
