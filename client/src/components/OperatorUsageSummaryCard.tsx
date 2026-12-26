import {useEffect,useState} from 'react';
import {Alert,Button,Card,CardContent,Grid,MenuItem,Stack,TextField,Typography} from '@mui/material';
import {getUsageSummary} from '../services/usageAnalyticsClient';
import {formatJstDay,formatMetric,type MetricKey,type UsageSummary} from '../services/usageAnalyticsResponse';
const rows: {key:MetricKey;label:string;unit:string;fixed?:string}[]=[
  {key:'freeRegistered',label:'① Free登録数',unit:'人',fixed:'現在有効な一般アカウント'},
  {key:'cattleRegistered',label:'② 牛を1頭以上登録した利用者',unit:'人',fixed:'直近7日の端末判定'},
  {key:'recordedLast7Days',label:'③ 直近7日間に記録した利用者',unit:'人',fixed:'観測された保存成功'},
  {key:'atLimit',label:'④ 繁殖雌牛10頭上限到達者',unit:'人',fixed:'直近7日の端末判定'},
  {key:'standardViews',label:'⑤ Standard案内閲覧回数',unit:'回'},
  {key:'standardViewers',label:'⑤ Standard案内閲覧者数',unit:'人'},
  {key:'standardConversions',label:'⑥ 確認できたFreeからStandardへの移行',unit:'人'},
];
export function OperatorUsageSummaryCard({accountId}:{accountId:string}){
  const [period,setPeriod]=useState(30);
  const [revision,setRevision]=useState(0);
  const [summary,setSummary]=useState<UsageSummary|null>(null);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>{
    if(!revision) return;
    const controller=new AbortController();
    setLoading(true);setSummary(null);setError('');
    void getUsageSummary(accountId,period,controller.signal).then(value=>{
      if(!controller.signal.aborted) setSummary(value);
    }).catch(()=>{
      if(!controller.signal.aborted) setError('集計結果を取得できません。未計測や0件とは異なります。');
    }).finally(()=>{
      if(!controller.signal.aborted) setLoading(false);
    });
    return ()=>controller.abort();
  },[accountId,period,revision]);
  return <Card variant="outlined"><CardContent><Stack spacing={2}>
    <Typography variant="h6" fontWeight={800}>利用状況の集計</Typography>
    <Stack direction={{xs:'column',sm:'row'}} spacing={1} alignItems={{xs:'stretch',sm:'center'}}>
      <TextField select size="small" label="集計期間" value={period} disabled={loading} onChange={e=>setPeriod(Number(e.target.value))} sx={{minWidth:140}}>
        {[7,30,90].map(days=><MenuItem key={days} value={days}>直近{days}日間</MenuItem>)}
      </TextField>
      <Button variant="outlined" onClick={()=>setRevision(v=>v+1)} disabled={loading}>{loading?'集計中…':'集計を更新'}</Button>
    </Stack>
    {error && <Alert severity="error">{error}</Alert>}
    {summary && !summary.available && <Alert severity="info">計測は停止中です。未計測の項目は0件ではありません。</Alert>}
    {summary && !summary.available && typeof summary.consentReceptionCount==='number' && <Alert severity="info">同意受付中（計測停止中）：同意済み一般Free {summary.consentReceptionCount.toLocaleString('ja-JP')} 人。利用状況の計測は開始していません。</Alert>}
    {summary && summary.unknownFree>0 && <Alert severity="warning">区分未確認のFreeアカウントが{summary.unknownFree}件あります。登録総数は未確定です。</Alert>}
    <Grid container spacing={1.5}>
      {rows.map(row=>{
        const value=summary?.metrics[row.key];
        return <Grid item xs={12} sm={6} md={4} key={row.key}><Card variant="outlined" sx={{height:'100%'}}><CardContent>
          <Stack spacing={0.5}>
            <Typography variant="body2" color="text.secondary">{row.label}</Typography>
            <Typography variant="h5" fontWeight={800}>{formatMetric(value)}{value?.status==='measured'&&<Typography component="span" variant="body2"> {row.unit}</Typography>}</Typography>
            <Typography variant="caption" color="text.secondary">{loading?'取得中':error?'取得できません':!summary?'集計未取得':value?.status==='unmeasured'?'未計測・未確定':row.fixed||('直近'+period+'日間')}</Typography>
          </Stack>
        </CardContent></Card></Grid>;
      })}
    </Grid>
    {summary&&<Stack spacing={0.5}>
      <Typography variant="body2">計測開始：{formatJstDay(summary.startDay)}（日本時間）</Typography>
      <Typography variant="body2">連続観測期間の起点：{formatJstDay(summary.coverageStartDay??null)}（停止・再起動等でリセット）</Typography>
      <Typography variant="body2">同意済みFree：{formatMetric(summary.metrics.consentingFree)} 人／牛の登録状態の観測対象：{formatMetric(summary.metrics.snapshotCoverage)} 人</Typography>
      <Typography variant="body2">記録の集計対象：{formatMetric(summary.metrics.recordCohort)} 人／案内閲覧の集計対象：{formatMetric(summary.metrics.viewCohort)} 人</Typography>
    </Stack>}
    <Typography variant="caption" color="text.secondary">テスト・運営者・区分未確認アカウントを除外します。②〜⑤は現在Freeの同意済み利用者から観測できた情報であり、全登録者の実数ではありません。通信できない端末や未同期端末の情報は反映されない場合があります。停止や再起動後は期間が満了するまで③・⑤を未計測とします。⑥は同意済み利用者の確認できた移行者数（下限）です。契約更新・直接契約は含めず、欠測の可能性があるため0人とは判定しません。</Typography>
  </Stack></CardContent></Card>;
}
