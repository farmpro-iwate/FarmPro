import { useMemo, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Alert, Box, Button, Card, CardContent, Stack, TextField, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import type { MaternalAnalysis, MaternalSnapshot } from '../utils/maternalAnalysis';
import type { MarketBenchmark } from '../utils/marketComparison';
import { buildMotherRenewalSupport } from '../utils/motherRenewalSupport';

const amount = (n: number | undefined | null, unit: string, digits = 0) => n === null || n === undefined ? '記録不足' : n.toLocaleString('ja-JP', {maximumFractionDigits:digits}) + unit;
const sample = (n: number | undefined, unit = '頭') => n === undefined ? '' : n + unit;
function Info({label,value,note}: {label:string;value:string;note?:string}) {
  return <Box><Typography variant="caption" color="text.secondary">{label}</Typography><Typography fontWeight={700}>{value}</Typography>{note && <Typography variant="caption" color="text.secondary">{note}</Typography>}</Box>;
}
const grid = { display:'grid', gridTemplateColumns:{xs:'repeat(2,minmax(0,1fr))',md:'repeat(4,minmax(0,1fr))'}, gap:1.5 };
export function MotherRenewalPanel({snapshot, analysis, asOf, references, marketError}: {
  snapshot:MaternalSnapshot; analysis:MaternalAnalysis; asOf:string; references:readonly MarketBenchmark[]; marketError?:string;
}) {
  const result = useMemo(() => buildMotherRenewalSupport(snapshot, analysis, asOf, references), [snapshot,analysis,asOf,references]);
  const [view,setView] = useState<'mothers'|'candidates'>('mothers');
  const [query,setQuery] = useState('');
  const word = query.trim().toLocaleLowerCase();
  const visible = (r:{name:string;earTag:string}) => !word || (r.name+' '+r.earTag).toLocaleLowerCase().includes(word);
  const mothers = result.mothers.filter(visible), candidates = result.candidates.filter(visible);
  return <Stack spacing={2} role="region" aria-label="母牛更新・後継牛選定">
    <Typography component="h2" variant="h6" fontWeight={800}>母牛更新・後継牛選定</Typography>
    <Typography variant="body2" color="text.secondary">記録から比較できる判断材料を表示します。廃用・留保の判定や登録は自動で行いません。記録不足は不良成績ではありません。</Typography>
    <ToggleButtonGroup exclusive value={view} onChange={(_,v) => { if(v==='mothers'||v==='candidates') {setView(v);setQuery('');} }} aria-label="判断支援の対象" fullWidth>
      <ToggleButton value="mothers">母牛の成績（{result.mothers.length}頭）</ToggleButton>
      <ToggleButton value="candidates">後継牛の検討（{result.candidates.length}頭）</ToggleButton>
    </ToggleButtonGroup>
    <TextField label="名号・耳標番号で検索" value={query} onChange={e=>setQuery(e.target.value)} size="small" />
    {marketError && view==='mothers' && <Alert severity="info">市場平均を読み込めませんでした。その他の成績は表示できます。</Alert>}
    {view==='mothers' ? <>
      <Typography variant="body2" color="text.secondary">繁殖成績は全期間、産子の販売成績・市場相場対比は分娩日を確認できた直近3産を対象にします。</Typography>
      {!mothers.length && <Typography color="text.secondary">対象となる在籍繁殖牛がいません。</Typography>}
      {mothers.map(m=><Card key={m.id} variant="outlined"><CardContent><Stack spacing={1.5}>
        <Stack direction="row" justifyContent="space-between" alignItems="center">
          <Box><Typography fontWeight={800}>{m.name}（耳標 {m.earTag || '未登録'}）</Typography><Typography variant="body2" color="text.secondary">{m.birthday ? '生年月日 '+m.birthday.replace(/-/g,'/')+' ／ ' : ''}産次記録 {m.recordedParity ?? 'なし'} ／ 分娩記録 {m.calvingCount}回</Typography></Box>
          <Button component={RouterLink} to={'/cattle/'+encodeURIComponent(m.id)} size="small">牛台帳</Button>
        </Stack>
        <Typography fontWeight={700}>繁殖成績（全期間）</Typography>
        <Box sx={grid}>
          <Info label="平均分娩間隔" value={amount(m.averageInterval,'日')} note={sample(m.intervalCount,'間隔')}/>
          <Info label="平均空胎日数" value={amount(m.reproduction?.daysOpen,'日')} note={sample(m.reproduction?.openCount,'回')}/>
          <Info label="受胎率" value={amount(m.reproduction?.conceptionRate,'%',1)} note={m.reproduction ? m.reproduction.conceivedCount+'受胎 / '+m.reproduction.serviceCount+'回実施（未確認 '+m.reproduction.unresolvedCount+'回）' : undefined}/>
          <Info label="最終分娩日" value={m.latestCalving ? m.latestCalving.replace(/-/g,'/') : '記録不足'}/>
        </Box>
        <Typography fontWeight={700}>産子・販売成績（直近3産・確認済み{m.recentCalvingCount}産）</Typography>
        <Box sx={grid}>
          <Info label="平均販売価格" value={amount(m.recent.averagePrice,'円')} note={sample(m.recent.priceCount,'頭・件')}/>
          <Info label="平均販売体重" value={amount(m.recent.averageWeight,'kg',1)} note={sample(m.recent.weightCount)}/>
          <Info label="平均出荷・販売日齢" value={amount(m.recent.averageShippingAge,'日')} note={sample(m.recent.shippingCount)}/>
          <Info label="平均DG（販売日）" value={amount(m.recent.averageDg,'kg/日',2)} note={sample(m.recent.dgCount)}/>
          <Info label="同性別市場平均比" value={m.market.averageRatio === null ? '未比較' : amount(m.market.averageRatio,'%',1)} note={'比較済み '+m.market.count+'頭'}/>
        </Box>
      </Stack></CardContent></Card>)}
    </> : <>
      <Typography variant="body2" color="text.secondary">在籍中の雌の子牛・育成牛です。留保済みも含み、販売予定はそのまま表示します。母牛の成績だけで後継牛を決めません。</Typography>
      {!candidates.length && <Typography color="text.secondary">対象となる在籍雌牛がいません。</Typography>}
      {candidates.map(c=><Card key={c.key} variant="outlined"><CardContent><Stack spacing={1.5}>
        <Stack direction="row" justifyContent="space-between" alignItems="center">
          <Box><Typography fontWeight={800}>{c.name}（耳標 {c.earTag || '未装着'}）</Typography><Typography variant="body2" color="text.secondary">{c.status} ／ {c.birthday ? c.birthday.replace(/-/g,'/')+' 生' : '生年月日なし'}</Typography></Box>
          <Button component={RouterLink} to={(c.kind==='calf'?'/calves/':'/cattle/')+encodeURIComponent(c.id)} size="small">{c.kind==='calf'?'子牛カルテ':'牛台帳'}</Button>
        </Stack>
        <Box sx={grid}>
          <Info label="日齢" value={amount(c.ageDays,'日')}/>
          <Info label="記録体重" value={amount(c.weight,'kg',1)}/>
          <Info label="父牛" value={c.sire || '記録不足'}/>
          <Info label="血統上の母牛" value={c.geneticDam || c.recordedDam || '記録不足'} note={!c.geneticDam && c.recordedDam ? '販売・産子の成績との照合なし' : undefined}/>
        </Box>
        {c.birthDam && <Typography variant="body2">分娩母：{c.birthDam}</Typography>}
        <Typography fontWeight={700}>血統上の母牛の成績（全期間）</Typography>
        <Box sx={grid}>
          <Info label="平均分娩間隔" value={amount(c.geneticDamInterval,'日')} note={sample(c.geneticDamIntervalCount,'間隔')}/>
          <Info label="産子の平均販売価格" value={amount(c.geneticDamSales?.averagePrice,'円')} note={sample(c.geneticDamSales?.priceCount,'頭・件')}/>
          <Info label="産子の平均販売体重" value={amount(c.geneticDamSales?.averageWeight,'kg',1)} note={sample(c.geneticDamSales?.weightCount)}/>
          <Info label="産子の平均出荷・販売日齢" value={amount(c.geneticDamSales?.averageShippingAge,'日')} note={sample(c.geneticDamSales?.shippingCount)}/>
        </Box>
      </Stack></CardContent></Card>)}
    </>}
  </Stack>;
}
