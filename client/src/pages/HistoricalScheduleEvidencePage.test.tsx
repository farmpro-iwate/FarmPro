import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {MemoryRouter,Routes,Route} from 'react-router-dom';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {HistoricalScheduleEvidencePage} from './HistoricalScheduleEvidencePage';
import * as schedule from '../services/scheduleApi';
import * as cattle from '../services/api';
import * as calf from '../services/calfApi';
import * as treatment from '../services/treatmentApi';

const plan={id:9,title:'削蹄',targetNumber:'1234',status:'未完了',dueDate:'2020-06-06',note:'右後肢',updatedAt:'v1'};
const actual={id:10,targetNumber:'1234',recordType:'削蹄',treatmentDate:'2020-06-07',symptom:'右後肢'};
function setup(){
 vi.spyOn(schedule,'getScheduleList').mockResolvedValue([plan] as any);
 vi.spyOn(schedule,'saveHistoricalScheduleEvidence').mockResolvedValue(plan as any);
 vi.spyOn(cattle,'pullNewerCattleRecordsFromCloud').mockResolvedValue(0);
 vi.spyOn(cattle,'getCattleList').mockResolvedValue([{id:3,earTag:'1234',name:'母牛'}] as any);
 vi.spyOn(calf,'getCalfList').mockResolvedValue([]);
 vi.spyOn(treatment,'getTreatmentList').mockResolvedValue([actual,{...actual,id:11,targetNumber:'9999'}] as any);
 render(<MemoryRouter initialEntries={['/schedules/9/evidence?returnTo=/alerts']}><Routes><Route path="/schedules/:id/evidence" element={<HistoricalScheduleEvidencePage/>}/><Route path="/alerts" element={<span>アラートに戻った</span>}/></Routes></MemoryRouter>);
}
afterEach(()=>{cleanup();vi.restoreAllMocks();});
describe('historical schedule reconciliation',()=>{
 it('only offers the matching animal and dates; explicitly saves reference and returns',async()=>{
  setup();
  const choices=await screen.findAllByRole('button',{name:'この実施記録を選択'});
  expect(choices).toHaveLength(1);
  fireEvent.click(choices[0]);
  fireEvent.click(screen.getByRole('button',{name:'選択した記録で予定を完了'}));
  expect(await screen.findByText('アラートに戻った')).toBeInTheDocument();
  expect(schedule.saveHistoricalScheduleEvidence).toHaveBeenCalledWith(9,'v1',{action:'hoof',recordKey:'treatment:10',date:'2020-06-07',dueDate:'2020-06-06',note:'右後肢'});
  expect(treatment.getTreatmentList).toHaveBeenCalledTimes(2);
 });
 it('does not save if record disappears before the confirmation',async()=>{
  setup();
  fireEvent.click(await screen.findByRole('button',{name:'この実施記録を選択'}));
  vi.mocked(treatment.getTreatmentList).mockResolvedValue([]);
  fireEvent.click(screen.getByRole('button',{name:'選択した記録で予定を完了'}));
  await waitFor(()=>expect(screen.getByText(/実施記録が変更されたか/)).toBeInTheDocument());
  expect(schedule.saveHistoricalScheduleEvidence).not.toHaveBeenCalled();
 });
});
