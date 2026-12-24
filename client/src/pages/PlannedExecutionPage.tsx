import { canRegisterPregnancyRecheck } from '../../../server/src/shared/pregnancyCheckHistory';
import { useEffect, useState } from 'react';
import { Link as RouterLink, useParams, useSearchParams } from 'react-router-dom';
import { Alert, Button, Card, CardContent, Stack, Typography } from '@mui/material';
import { getBreedingList } from '../services/breedingApi';
import { getSalesList } from '../services/salesApi';
import { breedingExecutionCandidate, loadPlannedExecution, matchesPlannedRecord, plannedExecutionReturnTo, plannedBreedingAlreadyExecuted, possibleSaleConflict, saleExecutionCandidate, type PlannedContext, type BreedingAction } from '../services/plannedCattleExecution';
import { scheduleAction } from '../../../server/src/shared/scheduleCompletion';

type Choice = { label: string; detail?: string; url: string };
type View = { context: PlannedContext; choices: Choice[]; message?: string };

export function PlannedExecutionPage() {
  const {id=''} = useParams();
  const [params] = useSearchParams();
  const returnTo = plannedExecutionReturnTo(params.get('returnTo') || '', '/schedules');
  const [view,setView] = useState<View>();
  const [error,setError] = useState('');
  useEffect(()=>{
    let active=true;
    setView(undefined);setError('');
    async function load() {
      const context=await loadPlannedExecution(id);
      const {schedule,target}=context;
      const action=scheduleAction(schedule);
      const animal=target.animal;
      const number=String(target.kind==='calf'?animal.calfNumber:animal.earTag);
      const query=new URLSearchParams({plannedScheduleId:id,returnTo, targetNumber:number,targetName:String(animal.name||''),
        [target.kind==='calf'?'calfId':'cattleId']:String(animal.id)});
      const choices: Choice[]=[];
      let message: string|undefined;
      if (action==='shipping') {
        const rows=await getSalesList({requireCloudSync:true});
        const conflicts=rows.filter(row=>possibleSaleConflict(context,row));
        const pending=conflicts.filter(row=>saleExecutionCandidate(context,row));
        // Completed or uncertain records block the new-sale route; no automatic
        // transition of a sale that may already have been processed.
        if (conflicts.length!==pending.length || pending.length>1) {
          message='関連する出荷・販売記録が複数あるか、すでに実施済みの可能性があります。二重登録を防ぐため出荷・販売管理で確認してください。';
          for (const row of conflicts.filter(row=>matchesPlannedRecord(context,row))) {
            choices.push({label:'既存の出荷・販売記録を確認',detail:`${row.status}・${row.shippingDate||row.saleDate||row.shippingPlanDate||'日付未設定'}`,
              url:`/sales/${encodeURIComponent(row.id)}/edit`});
          }
          if(!choices.length) choices.push({label:'出荷・販売記録を確認',url:'/sales'});
        } else if(pending.length===1) {
          const row=pending[0];
          choices.push({label:'既存の出荷予定を実施',detail:row.shippingPlanDate||'予定日未設定',url:`/sales/${encodeURIComponent(row.id)}/edit?${query}`});
        } else {
          query.set('source',target.kind==='calf'?'calf':'cattle');
          query.set('targetType',target.kind==='calf'?'子牛':'成牛');
          for(const key of ['sex','birthday','motherName','calvingId','motherCowId']) query.set(key,String(animal[key]||''));
          choices.push({label:'出荷実績を登録',url:`/sales/new?${query}`});
        }
      } else if (target.kind==='cattle' && ['ai','et','pregnancy'].includes(action||'')) {
        const records=await getBreedingList({requireCloudSync:true});
        if (plannedBreedingAlreadyExecuted(context,records)) {
          if(active)setView({context,choices:[{label:'個体カルテを確認',url:`/cattle/${encodeURIComponent(animal.id)}`}],message:'この予定に対応する実施記録があります。再登録は不要です。'});
          return;
        }
        const rows=records.filter(row=>breedingExecutionCandidate(context,action as BreedingAction,row));
        for(const row of rows) {
          const date=row.transferDate||row.inseminationDate||row.transferPlannedDate||row.heatDate;
          const path=action==='pregnancy'?`/pregnancy-checks/${encodeURIComponent(row.id)}/edit`:
            `/breedings/${encodeURIComponent(row.id)}/${action==='ai'?'insemination':'transfer'}`;
          const recheck=action==='pregnancy' && canRegisterPregnancyRecheck(row);
          choices.push({label:action==='pregnancy'?(recheck?'再鑑定を登録':'妊娠鑑定を登録'):action==='ai'?'種付を実施':'受精卵移植を実施',
            detail:`${row.breedingMethod||'発情確認'}・${date||'日付未設定'}（発情日：${row.heatDate||'未設定'}）`,url:`${path}?${query}${recheck?'&recheck=1':''}`});
        }
        if (!rows.length) {
          if(action==='ai') choices.push({label:'発情記録を経由せず種付を登録',url:`/breedings/ai/new?${query}`});
          else if(action==='et') choices.push({label:'発情確認日を入力して移植を登録',url:`/breedings/transfer-plan/new?${query}`});
          else message='鑑定できる種付・移植記録が見つかりません。個体カルテから繁殖履歴を確認してください。';
        }
        if(rows.length!==1) choices.push({label:'個体カルテを確認',url:`/cattle/${encodeURIComponent(animal.id)}`});
      } else throw new Error('この予定は実施画面の対象外です。予定を開き直してください。');
      if(active)setView({context,choices,message});
    }
    void load().catch(err=>{if(active)setError(err instanceof Error?err.message:'予定を確認できませんでした。');});
    return ()=>{active=false;};
  },[id,returnTo]);

  return <Stack spacing={1.5}>
    <Typography variant="h5" fontWeight={800}>予定の実施</Typography>
    {error?<Alert severity="error">{error}</Alert>:!view?<Typography>対象と記録を照合中...</Typography>:<>
      <Card variant="outlined"><CardContent><Stack spacing={.5}>
        <Typography fontWeight={800}>{view.context.schedule.title}</Typography>
        <Typography>予定日：{view.context.schedule.dueDate}</Typography>
        <Typography>対象：{view.context.target.animal.name}（{view.context.target.animal.earTag||view.context.target.animal.calfNumber}）</Typography>
      </Stack></CardContent></Card>
      <Button component={RouterLink} to={`/schedules/${id}/evidence?returnTo=${encodeURIComponent(returnTo)}`} variant="outlined">既存の実施記録を紐付け</Button>
      {view.message&&<Alert severity="warning">{view.message}</Alert>}
      {view.choices.length>1&&<Typography color="text.secondary">実施する記録を選択してください。</Typography>}
      {view.choices.map(choice=><Card key={choice.url} variant="outlined"><CardContent><Stack spacing={1}>
        {choice.detail&&<Typography>{choice.detail}</Typography>}
        <Button component={RouterLink} to={choice.url} variant="contained" fullWidth>{choice.label}</Button>
      </Stack></CardContent></Card>)}
    </>}
    <Button component={RouterLink} to={returnTo} variant="outlined">元の画面へ戻る</Button>
  </Stack>;
}
