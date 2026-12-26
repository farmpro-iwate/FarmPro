import { useEffect, useState } from 'react';
import { Link as RouterLink, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Alert, Button, Card, CardContent, Stack, Typography } from '@mui/material';
import { getScheduleList, saveHistoricalScheduleEvidence } from '../services/scheduleApi';
import { getCattleList, pullNewerCattleRecordsFromCloud } from '../services/api';
import { getCalfList } from '../services/calfApi';
import { getTreatmentList } from '../services/treatmentApi';
import { getVaccineList } from '../services/vaccineApi';
import { getBreedingList } from '../services/breedingApi';
import { getSalesList } from '../services/salesApi';
import { fetchCalvingsReadOnly, pullNewerCalvingRecordsFromCloud } from '../services/calvingsApi';
import { getAuthToken } from '../services/authClient';
import { getCurrentFarmProPlanId } from '../plans/current-plan';
import { getFarmProPlan } from '../plans/policy';
import { plannedExecutionReturnTo } from '../services/plannedCattleExecution';
import { historicalScheduleCandidates, isPendingSchedule, resolveScheduleAnimal, scheduleAction, type HistoricalScheduleEvidence, type ScheduleEvidence } from '../../../server/src/shared/scheduleCompletion';

function today() {
  const d = new Date();
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
}
async function load(id: string) {
  const token=getAuthToken(), planId=getCurrentFarmProPlanId();
  const schedules = await getScheduleList({requireCloudSync:true});
  const plan = schedules.find(s=>String(s.id)===id);
  if(!plan || !isPendingSchedule(plan) || plan.synchronizationProgramId) throw new Error('対象の未完了予定を確認できません。');
  await pullNewerCattleRecordsFromCloud();
  const [cattle,calves] = await Promise.all([getCattleList(),getCalfList({requireCloudSync:true})]);
  const ledger = {cattle,calves};
  const target = resolveScheduleAnimal(plan,ledger);
  if(!target) throw new Error('対象個体を一意に確認できません。');
  const action = scheduleAction(plan);
  const evidence: ScheduleEvidence = {};
  if(action && ['castration','hoof','treatment','medication'].includes(action)) evidence.treatments = await getTreatmentList({requireCloudSync:true});
  else if(action==='vaccine') evidence.vaccines = await getVaccineList({requireCloudSync:true});
  else if(action==='shipping') evidence.sales = await getSalesList({requireCloudSync:true});
  else if(action==='calving') { await pullNewerCalvingRecordsFromCloud(); evidence.calvings=await fetchCalvingsReadOnly(); }
  else if(action && ['heat','ai','et','pregnancy'].includes(action)) evidence.breedings=await getBreedingList({requireCloudSync:true});
  else throw new Error('この予定は実施記録の紐付け対象外です。');
  if(token!==getAuthToken() || planId!==getCurrentFarmProPlanId()) throw new Error('ログイン状態が変わりました。開き直してください。');
  if(getFarmProPlan(planId).multiDeviceSync) {
    for(const key of Object.keys(evidence) as Array<keyof ScheduleEvidence>) {
      evidence[key]=evidence[key]?.filter(row=>!row.cloudSyncPending && !row.calvingPortableSyncPending && !row.calvingSyncFreeEditPending);
    }
  }
  return { plan,target,candidates:historicalScheduleCandidates(plan,schedules,ledger,evidence,today()) };
}
type View = Awaited<ReturnType<typeof load>>;

export function HistoricalScheduleEvidencePage() {
  const {id=''} = useParams();
  const [params] = useSearchParams();
  const returnTo = plannedExecutionReturnTo(params.get('returnTo')||'', '/schedules');
  const navigate=useNavigate();
  const [view,setView]=useState<View>();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [selected,setSelected]=useState<HistoricalScheduleEvidence>();
  useEffect(()=>{
    let active=true;
    setView(undefined);setSelected(undefined);setError('');
    void load(id).then(v=>{if(active)setView(v);}).catch(e=>{if(active)setError(e instanceof Error?e.message:'記録を確認できません。');});
    return ()=>{active=false;};
  },[id]);
  async function save(reference: HistoricalScheduleEvidence|null) {
    if(!view || busy) return;
    setBusy(true);setError('');
    try {
      const fresh=await load(id);
      if((fresh.plan.updatedAt||'')!==(view.plan.updatedAt||'')) throw new Error('予定が変更されました。開き直してください。');
      if(reference && !fresh.candidates.some(c=>JSON.stringify(c.reference)===JSON.stringify(reference))) throw new Error('実施記録が変更されたか、別の予定に紐付けられました。開き直してください。');
      await saveHistoricalScheduleEvidence(fresh.plan.id,fresh.plan.updatedAt||'',reference);
      navigate(returnTo);
    } catch(e) {setError(e instanceof Error?e.message:'紐付けを保存できませんでした。');}
    finally {setBusy(false);}
  }
  return <Stack spacing={1.5}>
    <Typography variant="h5" fontWeight={800}>既存の実施記録を紐付け</Typography>
    {error&&<Alert severity="error">{error}</Alert>}
    {!view&&!error&&<Typography>予定と実施記録を照合中...</Typography>}
    {view&&<>
      <Card variant="outlined"><CardContent>
        <Typography fontWeight={800}>{view.plan.title}・{view.plan.dueDate}</Typography>
        <Typography>{view.target.animal.name}（{view.target.animal.earTag||view.target.animal.calfNumber}）</Typography>
        {view.plan.note&&<Typography>予定メモ：{view.plan.note}</Typography>}
      </CardContent></Card>
      <Alert severity="info">実施済みの記録を選択してください。実施記録の追加・変更は行いません。</Alert>
      {view.plan.historicalEvidence&&<Card variant="outlined"><CardContent><Stack spacing={1}>
        <Typography>現在の紐付け日：{view.plan.historicalEvidence.date}</Typography>
        <Button disabled={busy} variant="outlined" onClick={()=>void save(null)}>紐付けを解除</Button>
      </Stack></CardContent></Card>}
      {!view.candidates.length&&<Typography>安全に紐付けられる実施記録がありません。</Typography>}
      {view.candidates.map(({row, reference})=><Card key={reference.recordKey} variant="outlined"><CardContent><Stack spacing={1}>
        <Typography fontWeight={800}>実施日：{reference.date}</Typography>
        <Typography>{[row.vaccineName,row.recordType,row.pregnancyResult,row.bullName,row.embryoSireName,row.symptom,row.treatmentContent,row.note||row.memo].filter(Boolean).join('・') || view.plan.title}</Typography>
        <Button disabled={busy} variant={selected?.recordKey===reference.recordKey?'contained':'outlined'} onClick={()=>setSelected(reference)}>{selected?.recordKey===reference.recordKey?'選択済み':'この実施記録を選択'}</Button>
      </Stack></CardContent></Card>)}
      {selected&&<Button disabled={busy} variant="contained" onClick={()=>void save(selected)}>選択した記録で予定を完了</Button>}
    </>}
    <Button disabled={busy} component={RouterLink} to={returnTo} variant="outlined">元の画面へ戻る</Button>
  </Stack>;
}
