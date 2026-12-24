import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CalvingForm } from './CalvingForm';
import * as scheduleApi from '../services/scheduleApi';
import * as cattleApi from '../services/api';
import * as calfApi from '../services/calfApi';
import * as breedingApi from '../services/breedingApi';
import * as calvingsApi from '../services/calvingsApi';
import * as motherLink from '../services/motherCattleLink';

afterEach(() => {cleanup();vi.restoreAllMocks();});
const cow = {id:123,earTag:'9130',name:'はな'};
function setup(title:string, breedings:any[] = []) {
  vi.spyOn(scheduleApi,'getSchedule').mockResolvedValue({id:9,title,status:'未完了',targetNumber:'9130',dueDate:'2026-12-20'} as any);
  vi.spyOn(cattleApi,'getCattleList').mockResolvedValue([cow] as any);
  vi.spyOn(calfApi,'getCalfList').mockResolvedValue([]);
  vi.spyOn(breedingApi,'getBreedingList').mockResolvedValue(breedings);
  const save=vi.spyOn(calvingsApi,'createCalving').mockImplementation(async row=>({...row,id:'c1'}));
  vi.spyOn(motherLink,'ensureCalvingMotherCattle').mockImplementation(async row=>row);
  vi.spyOn(calvingsApi,'registerCalvingToCalfLedger').mockResolvedValue({calving:{id:'c1'}} as any);
  render(<MemoryRouter initialEntries={['/calvings/new?targetNumber=9130&targetName=はな&cattleId=123&plannedScheduleId=9&returnTo=/']}><CalvingForm/></MemoryRouter>);
  return save;
}
describe('calving from a schedule',()=>{
  it('links the actual calving and preserves the calf registration operation',async()=>{
    const save=setup('分娩予定');
    expect(screen.getByLabelText('母牛耳標番号')).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/実分娩日/),{target:{value:'2026-12-22'}});
    fireEvent.click(screen.getByRole('button',{name:'分娩記録を登録'}));
    await waitFor(()=>expect(save).toHaveBeenCalledWith(expect.objectContaining({sourceScheduleId:'schedule:9',cowId:'9130',actualCalvingDate:'2026-12-22'})));
    expect(await screen.findByText('登録が完了しました')).toBeInTheDocument();
    expect(calvingsApi.registerCalvingToCalfLedger).toHaveBeenCalledWith('c1');
    expect(screen.getByRole('button',{name:'元の画面へ戻る'})).toBeInTheDocument();
  });
  it('asks for a specific breeding record if there are several candidates',async()=>{
    const save=setup('分娩予定',[
      {id:'a',cowEarTag:'9130',cowName:'はな',pregnancyResult:'受胎',expectedCalvingDate:'2026-12-20'},
      {id:'b',cowEarTag:'9130',cowName:'はな',pregnancyResult:'受胎',expectedCalvingDate:'2026-12-30'},
    ]);
    expect(await screen.findByRole('combobox',{name:/受胎済み繁殖記録/})).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/実分娩日/),{target:{value:'2026-12-22'}});
    fireEvent.click(screen.getByRole('button',{name:'分娩記録を登録'}));
    expect(await screen.findByRole('dialog')).toHaveTextContent('分娩に対応する記録を選択してください');
    expect(save).not.toHaveBeenCalled();
  });
  it('rejects a schedule of a different action without writing calving',async()=>{
    const save=setup('発情確認');
    fireEvent.change(screen.getByLabelText(/実分娩日/),{target:{value:'2026-12-22'}});
    fireEvent.click(screen.getByRole('button',{name:'分娩記録を登録'}));
    expect(await screen.findByRole('dialog')).toHaveTextContent('予定と実施対象が一致しません');
    expect(save).not.toHaveBeenCalled();
  });
});
