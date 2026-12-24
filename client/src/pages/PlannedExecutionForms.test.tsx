import {cleanup,render,screen,fireEvent,waitFor} from '@testing-library/react';
import {MemoryRouter,Routes,Route} from 'react-router-dom';
import {afterEach,describe,it,expect,vi} from 'vitest';
import {BreedingExecutionForm} from './BreedingExecutionForm';
import {PregnancyCheckEdit} from './PregnancyCheckEdit';
import {InseminationRegistrationForm} from './InseminationRegistrationForm';
import {EmbryoTransferPlanForm} from './EmbryoTransferPlanForm';
import {SalesForm} from './SalesForm';
import * as treatment from '../services/treatmentApi';
import {SalesEditForm} from './SalesEditForm';
import * as schedules from '../services/scheduleApi';
import * as cattle from '../services/api';
import * as calf from '../services/calfApi';
import * as breeding from '../services/breedingApi';
import * as settings from '../services/settingsApi';
import * as expenses from '../services/expensesApi';
import * as sales from '../services/salesApi';
import * as snapshot from '../services/saleCostSnapshot';
import * as supply from '../services/supplyInventoryApi';

vi.mock('../components/InseminatorSearchField',()=>({InseminatorSearchField:()=>null}));
vi.mock('../components/PartnerSearchField',()=>({PartnerSearchField:()=>null}));
vi.mock('../components/SireSearchField',()=>({SireSearchField:()=>null}));
afterEach(()=>{cleanup();vi.restoreAllMocks();});
const cow={id:55,earTag:'1234',name:'母牛'};
const child={id:89,calfNumber:'8765',name:'子牛',birthday:'2026-07-21'};
const base={id:'b1',cowEarTag:'1234',cowName:'母牛',heatDate:'2026-12-20',breedingStatus:'発情確認',breedingMethod:'未選択',
  inseminationDate:'',transferDate:'',transferPlannedDate:'',pregnancyResult:'未鑑定',pregnancyCheckDate:'',updatedAt:'2026-12-20T00:00:00Z',heatScheduleId:'schedule:8'};
function setup(title:string,number='1234') {
 vi.spyOn(schedules,'getSchedule').mockResolvedValue({id:9,title,targetNumber:number,status:'未完了',dueDate:'2026-12-22'} as any);
 vi.spyOn(cattle,'getCattleList').mockResolvedValue([cow] as any);
 vi.spyOn(calf,'getCalfList').mockResolvedValue([child] as any);
 vi.spyOn(breeding,'getBreedingList').mockResolvedValue([]);
 vi.spyOn(settings,'getFarmSettings').mockResolvedValue({estrousCycleDays:21} as any);
 vi.spyOn(supply,'getSupplyMovements').mockResolvedValue([]);
 vi.spyOn(expenses,'getExpensesList').mockResolvedValue([]);
 vi.spyOn(window,'alert').mockImplementation(()=>{});
}
const query='?plannedScheduleId=9&returnTo=/alerts';
function show(path:string,route:string,element:React.ReactElement,extra='') {
 return render(<MemoryRouter initialEntries={[path+query+extra]}><Routes><Route path={route} element={element}/><Route path="/alerts" element={<div>元のアラート</div>}/></Routes></MemoryRouter>);
}
describe('planned execution form saves',()=>{
 it('insemination links only its own plan and keeps the heat reference',async()=>{
  setup('種付');
  vi.spyOn(breeding,'getBreeding').mockResolvedValue(base as any);
  const save=vi.spyOn(breeding,'updateBreeding').mockResolvedValue(base as any);
  show('/breedings/b1/insemination','/breedings/:id/insemination',<BreedingExecutionForm kind="insemination"/>);
  fireEvent.change(await screen.findByLabelText(/種付・授精日/),{target:{value:'2026-12-23'}});
  fireEvent.click(screen.getByRole('button',{name:'種付を保存'}));
  await waitFor(()=>expect(save).toHaveBeenCalledWith('b1',expect.objectContaining({inseminationScheduleId:'schedule:9',heatScheduleId:'schedule:8',inseminationDate:'2026-12-23'})));
  expect(await screen.findByText('元のアラート')).toBeInTheDocument();
 });
 it('ET requires the actual date and preserves the existing cycle',async()=>{
  setup('受精卵移植');
  const row={...base,breedingMethod:'受精卵移植',breedingStatus:'移植予定',transferPlannedDate:'2026-12-22',embryoSource:'external'};
  vi.spyOn(breeding,'getBreeding').mockResolvedValue(row as any);
  const save=vi.spyOn(breeding,'updateBreeding').mockResolvedValue(row as any);
  show('/breedings/b1/transfer','/breedings/:id/transfer',<BreedingExecutionForm kind="transfer"/>);
  const date=await screen.findByLabelText(/移植実施日/);
  expect(date).toHaveValue('');
  fireEvent.change(date,{target:{value:'2026-12-23'}});
  fireEvent.click(screen.getByRole('button',{name:'受精卵移植を保存'}));
  await waitFor(()=>expect(save).toHaveBeenCalledWith('b1',expect.objectContaining({transferScheduleId:'schedule:9',heatScheduleId:'schedule:8',transferDate:'2026-12-23'})));
 });
 it('pregnancy diagnosis attaches to the selected serviced cycle',async()=>{
  setup('妊娠鑑定');
  const row={...base,breedingMethod:'種付',breedingStatus:'種付実施',inseminationDate:'2026-11-01',inseminationScheduleId:'schedule:7'};
  vi.spyOn(breeding,'getBreeding').mockResolvedValue(row as any);
  const save=vi.spyOn(breeding,'updateBreeding').mockResolvedValue(row as any);
  show('/pregnancy-checks/b1/edit','/pregnancy-checks/:id/edit',<PregnancyCheckEdit/>);
  fireEvent.click(await screen.findByRole('button',{name:'受胎'}));
  fireEvent.change(screen.getByLabelText(/妊娠鑑定実施日/),{target:{value:'2026-12-23'}});
  fireEvent.click(screen.getByRole('button',{name:'妊娠鑑定を保存'}));
  await waitFor(()=>expect(save).toHaveBeenCalledWith('b1',expect.objectContaining({pregnancyScheduleId:'schedule:9',inseminationScheduleId:'schedule:7',pregnancyResult:'受胎',pregnancyCheckDate:'2026-12-23'})));
 });
 it('shipment updates one existing record and does not mark it sold',async()=>{
  setup('出荷','8765');
  const row={...sales.emptySaleInput,id:'s1',targetType:'子牛',targetNumber:'8765',targetName:'子牛',birthday:child.birthday,calfId:'89',status:'出荷予定'};
  vi.spyOn(sales,'getSale').mockResolvedValue(row as any);
  vi.spyOn(sales,'getSalesList').mockResolvedValue([row] as any);
  const save=vi.spyOn(sales,'updateSale').mockResolvedValue(row as any);
  const sold=vi.spyOn(calf,'markCalfSold').mockResolvedValue(undefined as any);
  vi.spyOn(snapshot,'clearSaleCostSnapshot').mockResolvedValue(undefined as any);
  show('/sales/s1/edit','/sales/:id/edit',<SalesEditForm/>);
  fireEvent.change(await screen.findByLabelText(/^出荷日/),{target:{value:'2026-12-23'}});
  fireEvent.click(screen.getByRole('button',{name:'更新する'}));
  await waitFor(()=>expect(save).toHaveBeenCalledWith('s1',expect.objectContaining({sourceScheduleId:'schedule:9',status:'出荷済み',shippingDate:'2026-12-23'})));
  expect(sold).not.toHaveBeenCalled();
  expect(await screen.findByText('元のアラート')).toBeInTheDocument();
 });
});

const cattleQuery='&cattleId=55&targetNumber=1234&targetName=母牛';
it('new direct AI is linked to the confirmed animal and manual schedule',async()=>{
 setup('種付');
 const create=vi.spyOn(breeding,'createBreeding').mockResolvedValue(base as any);
 show('/breedings/ai/new','/breedings/ai/new',<InseminationRegistrationForm/>,cattleQuery);
 fireEvent.change(await screen.findByLabelText(/種付・授精日/),{target:{value:'2026-12-23'}});
 fireEvent.click(screen.getByRole('button',{name:'種付を保存'}));
 await waitFor(()=>expect(create).toHaveBeenCalledWith(expect.objectContaining({inseminationScheduleId:'schedule:9'}),'55'));
});
it('new ET preparation reuses the manual schedule instead of registering another plan',async()=>{
 setup('受精卵移植');
 const create=vi.spyOn(breeding,'createBreeding').mockResolvedValue(base as any);
 const duplicate=vi.spyOn(schedules,'createSchedule');
 show('/breedings/transfer-plan/new','/breedings/transfer-plan/new',<EmbryoTransferPlanForm/>,cattleQuery);
 fireEvent.change(await screen.findByLabelText(/発情確認日/),{target:{value:'2026-12-15'}});
 fireEvent.click(screen.getByRole('button',{name:'ET予定を保存'}));
 await waitFor(()=>expect(create).toHaveBeenCalledWith(expect.objectContaining({transferScheduleId:'schedule:9',breedingStatus:'移植予定'}),'55'));
 expect(duplicate).not.toHaveBeenCalled();
});
it('new shipment only writes if no other active sale exists',async()=>{
 setup('出荷','8765');
 vi.spyOn(treatment,'getTreatmentList').mockResolvedValue([]);
 const existing=vi.spyOn(sales,'getSalesList').mockResolvedValue([{...sales.emptySaleInput,id:'existing',status:'出荷予定',targetType:'子牛',targetNumber:'8765',birthday:child.birthday}] as any);
 const create=vi.spyOn(sales,'createSale').mockResolvedValue({id:'new'} as any);
 show('/sales/new','/sales/new',<SalesForm/>, '&source=calf&targetType=子牛&targetNumber=8765&targetName=子牛&calfId=89&birthday=2026-07-21');
 fireEvent.change(await screen.findByLabelText(/^出荷日/),{target:{value:'2026-12-23'}});
 fireEvent.click(screen.getByRole('button',{name:'登録する'}));
 expect(await screen.findByText(/関連する出荷・販売記録があります/)).toBeInTheDocument();
 expect(create).not.toHaveBeenCalled();
 existing.mockResolvedValue([]);
 fireEvent.click(screen.getByRole('button',{name:'登録する'}));
 await waitFor(()=>expect(create).toHaveBeenCalledWith(expect.objectContaining({sourceScheduleId:'schedule:9',shippingDate:'2026-12-23',status:'出荷済み'})));
});
