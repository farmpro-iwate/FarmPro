import { useEffect, useMemo, useRef, useState } from 'react';
import { Link as RouterLink, useSearchParams } from 'react-router-dom';
import {
  Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, Card, CardContent,
  Chip, Divider, MenuItem, Stack, Tab, Table, TableBody, TableCell, TableHead, TableRow,
  Tabs, TextField, ToggleButton, ToggleButtonGroup, Typography,
} from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { getMaternalSnapshot } from '../services/maternalAnalysisApi';
import { getMarketBenchmarkSnapshot, saveMarketBenchmark, type MarketBenchmarkSnapshot } from '../services/marketBenchmarkApi';
import { assertAnimalSyncContext, sameAnimalSyncRecord } from '../services/animalRecordSyncSafety';
import { referenceValues } from '../services/marketBenchmarkSync';
import { legacyMarketConfirmationCandidates, overlayMarketConfirmations, planMarketConfirmationSubmission, putMarketConfirmationSet } from '../services/marketConfirmationSync';
import { MarketBenchmarkEditor } from './MarketBenchmarkEditor';
import { buildMarketGroups, compareMarketSale, compareMarketWeight, summarizeMarketWeight, summarizeMarketComparison, type MarketBenchmark, type MarketBenchmarkInput, type MarketValueComparison, type MarketComparison, marketGroupId } from '../utils/marketComparison';
import { AnalysisBarChart } from '../components/AnalysisBarChart';
import { FarmPerformancePanel } from './FarmPerformancePanel';
import { MotherRenewalPanel } from './MotherRenewalPanel';
import { ReproductiveEfficiencyPanel } from './ReproductiveEfficiencyPanel';
import { buildReproductiveEfficiency } from '../utils/reproductiveEfficiency';
import {
  analysisDate, analysisMean, buildMaternalAnalysis, filterMaternalOffspringPeriod, offspringComparisonSex, offspringSaleDg, summarizeOffspringSales,
  type MaternalSnapshot, type MotherAnalysis, type MotherBasis, type AnalysisOffspring, type AnalysisRecord,
} from '../utils/maternalAnalysis';

const number = (n: number | null, unit = '') => n === null ? '記録不足' : `${Math.round(n).toLocaleString('ja-JP')}${unit}`;
const days = (n: number | null) => number(n, '日');
const yen = (n: number | null) => number(n, '円');
const kg = (n: number | null) => n === null ? '記録不足' : `${n.toLocaleString('ja-JP', { maximumFractionDigits: 1 })}kg`;
const dg = (n: number | null) => n === null ? '記録不足' : `${n.toFixed(2)}kg/日`;
const sexText = (metrics: ReturnType<typeof summarizeOffspringSales>) => metrics.sexCounts.filter(s => s.count > 0).map(s => `${s.sex}${s.count}頭`).join('・');
const signedKg = (n: number) => (n > 0 ? '+' : n < 0 ? '−' : '') + kg(Math.abs(n));
const signedYen = (n: number) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.round(Math.abs(n)).toLocaleString('ja-JP') + '円';
const percent = (n: number | null) => n === null ? '未比較' : n.toFixed(1) + '%';
type MarketSummary = ReturnType<typeof summarizeMarketComparison>;
function marketDifference(summary: Pick<MarketSummary, 'byTaxBasis'>, total = false) {
  return summary.byTaxBasis.map(p => signedYen(total ? p.totalDifference : p.averageDifference) + '（' + p.taxBasis + '）').join(' / ') || '未比較';
}
function MarketSummaryText({ summary, count }: { summary: MarketSummary; count: number }) {
  return <Stack spacing={0.25}>
    <Typography variant="body2" fontWeight={700}>{marketDifference(summary)}</Typography>
    <Typography variant="caption">同性別平均比 {percent(summary.averageRatio)} ／ {summary.count}/{count}頭・件</Typography>
    {summary.overall.count > 0 && <Typography variant="caption">全体参考 {marketDifference(summary.overall)} ／ {percent(summary.overall.averageRatio)}（{summary.overall.count}頭）</Typography>}
  </Stack>;
}
function MarketValue({ label, value }: { label: string; value: MarketValueComparison }) {
  return <Box><Typography fontWeight={700} variant="body2">{label}：{yen(value.averageYen)} ／ 差 {signedYen(value.difference)}（{value.taxBasis}）／ {percent(value.ratio)}</Typography>
    {value.source && <Typography variant="caption" color="text.secondary">出典：{value.source}</Typography>}</Box>;
}
function MarketSaleDetail({ comparison }: { comparison: MarketComparison }) {
  if (comparison.status === 'compared' || comparison.status === 'overall-only') return <Stack spacing={0.5}>
    {comparison.status === 'compared' ? <MarketValue label="同性別市場平均" value={comparison.sameSex} /> : <Typography variant="caption">同性別市場平均：未登録</Typography>}
    {comparison.overall && <MarketValue label="市場全体平均（参考）" value={comparison.overall} />}
    {comparison.overallConflict && <Alert severity="warning">市場全体平均に異なる金額が登録されています。全体比較から除外しました。</Alert>}
  </Stack>;
  const reasons = { 'missing-sale': '比較に必要な販売記録が不足、または記録の重複・矛盾があります。',
    'missing-reference': '当日の市場平均が未登録です。', 'unconfirmed': '販売価格と市場平均の税区分が未確認、または販売記録が更新されています。',
    'conflicting-reference': '市場平均の記録に確認が必要です。' };
  return <Typography variant="caption" color="text.secondary">{reasons[comparison.status]}</Typography>;
}
const date = (s: string) => s ? s.replace(/-/g, '/') : '記録なし';
function today() { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`; }
const motherLabel = (row: MotherAnalysis) => `${row.name}（耳標 ${row.earTag || '未登録'}）`;
function Metric({ label, value, note }: { label: string; value: string; note?: string }) {
  return <Box sx={{ minWidth: 0 }}><Typography variant="body2" color="text.secondary">{label}</Typography>
    <Typography fontWeight={800} sx={{ overflowWrap: 'anywhere' }}>{value}</Typography>
    {note && <Typography variant="caption" color="text.secondary">{note}</Typography>}</Box>;
}

/** Presentation-only filters: never change registration groups or the all-period mother analysis. */
function MarketComparisonPanel({ mothers, allMothers, observations, rawSales, basis, eligible, references, asOf, sex, query }: {
  mothers: MotherAnalysis[]; allMothers: MotherAnalysis[]; observations: AnalysisOffspring[]; rawSales: AnalysisRecord[];
  basis: MotherBasis; eligible: ReadonlySet<string>; references: MarketBenchmark[]; asOf: string; sex: string; query: string;
}) {
  const [dayFilter, setDayFilter] = useState('');
  const [motherFilter, setMotherFilter] = useState('');
  const [page, setPage] = useState(0);
  // The sales ledger owns the real sale dates, including records whose mother cannot be resolved.
  // Only a unique, previously verified observation is allowed to contribute to comparison arithmetic.
  const sales = useMemo(() => {
    const bySale = new Map<string, AnalysisOffspring[]>();
    for (const child of observations) {
      if (child.saleRecordId) bySale.set(child.saleRecordId, [...(bySale.get(child.saleRecordId) || []), child]);
    }
    const byMother = new Map(allMothers.map(m => [m.key, m]));
    const visible = new Set(mothers.map(m => m.key));
    const field = (v: unknown) => typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
    return rawSales.filter(sale => !sale.deletedAt && sale.status === '販売済み' && sale.targetType === '子牛').flatMap(sale => {
      const id = field(sale.id), matches = bySale.get(id) || [];
      const observed = matches.length === 1 ? matches[0] : undefined;
      const mom = observed ? byMother.get(basis === 'birth' ? observed.birthMother : observed.geneticMother) : undefined;
      if (query.trim() && (!mom || !visible.has(mom.key))) return [];
      const rawDate = analysisDate(sale.saleDate);
      const saleDate = rawDate && rawDate <= asOf ? rawDate : '';
      const rawPrice = field(sale.salePrice).replace(/,/g, '');
      const price = /^\d+(\.\d+)?$/.test(rawPrice) && Number.isFinite(Number(rawPrice)) ? Number(rawPrice) : null;
      const rawWeight = field(sale.saleWeight).replace(/,/g, '');
      const weight = /^\d+(\.\d+)?$/.test(rawWeight) && Number.isFinite(Number(rawWeight)) && Number(rawWeight) > 0 ? Number(rawWeight) : null;
      const child: AnalysisOffspring = observed || {
        key: 'unmatched-sale:' + id, number: field(sale.targetNumber), name: field(sale.targetName),
        birthday: analysisDate(sale.birthday), sex: '', sire: '', birthMother: '', geneticMother: '', et: false, sources: ['出荷販売'],
        shippingDate: '', shippingAge: null, saleDate, price, weight, saleConflict: false,
        marketName: field(sale.marketName), saleSex: field(sale.sex),
      };
      if (sex && offspringComparisonSex(child) !== sex) return [];
      return [{ id, mother: mom, recordedMother: field(sale.motherName), child: { ...child, saleDate, price, weight, marketName: field(sale.marketName) },
        comparable: Boolean(observed && eligible.has(observed.key)) }];
    }).sort((a, b) => b.child.saleDate.localeCompare(a.child.saleDate) || (a.mother?.earTag || '').localeCompare(b.mother?.earTag || '', 'ja', { numeric: true }) || a.child.number.localeCompare(b.child.number));
  }, [rawSales, observations, allMothers, mothers, basis, eligible, asOf, sex, query]);
  const dates = [...new Set(sales.map(({ child }) => child.saleDate).filter(Boolean))];
  const saleMotherKeys = new Set(sales.map(sale => sale.mother?.key).filter(Boolean));
  const saleMothers = mothers.filter(mother => saleMotherKeys.has(mother.key));
  const hasUnmatched = sales.some(s => !s.mother);
  const day = dates.includes(dayFilter) ? dayFilter : '';
  const motherKey = saleMothers.some(m => m.key === motherFilter) || (hasUnmatched && motherFilter === '__unmatched__') ? motherFilter : '';
  useEffect(() => { if (day !== dayFilter) setDayFilter(day); if (motherKey !== motherFilter) setMotherFilter(motherKey); }, [day, dayFilter, motherKey, motherFilter]);
  const filtered = sales.filter(s => (!day || s.child.saleDate === day) && (!motherKey || (s.mother?.key || '__unmatched__') === motherKey));
  const summary = summarizeMarketComparison(filtered.filter(s => s.comparable).map(s => s.child), references);
  const weightSummary = summarizeMarketWeight(filtered.filter(s => s.comparable).map(s => s.child), references);
  const pageSize = 10, pageCount = Math.max(1, Math.ceil(filtered.length / pageSize)), currentPage = Math.min(page, pageCount - 1);
  const differenceColor = (n: number | null) => n === null || n === 0 ? 'text.primary' : n > 0 ? 'success.main' : 'error.main';
  const mean = (value: MarketSummary | MarketSummary['overall'], label: string) => <Box sx={{ p: 1.5, border: '1px solid', borderColor: 'divider', borderRadius: 2, minWidth: 0 }}>
    <Typography fontWeight={700}>{label}</Typography>
    <Typography variant="caption" color="text.secondary">1頭当たりの平均差額</Typography>
    {value.byTaxBasis.length ? value.byTaxBasis.map(pair => <Typography key={pair.taxBasis} variant="h6" fontWeight={800} color={differenceColor(pair.averageDifference)}>
      {signedYen(pair.averageDifference)}（{pair.taxBasis}）
    </Typography>) : <Typography fontWeight={700}>未比較</Typography>}
    <Typography variant="body2" color={differenceColor(value.averageRatio === null ? null : value.averageRatio - 100)}>
      {value.averageRatio === null ? '市場平均比：未比較' : `市場平均比 ${percent(value.averageRatio)}（市場平均より${value.averageRatio > 100 ? (value.averageRatio - 100).toFixed(1) + '%高い' : value.averageRatio < 100 ? (100 - value.averageRatio).toFixed(1) + '%低い' : '同額'}）`}
    </Typography>
    <Typography variant="caption" color="text.secondary">比較済み {value.count}頭 / {filtered.length}頭</Typography>
    {value.count > 1 && <Typography variant="body2">差額合計：{marketDifference(value, true)}</Typography>}
  </Box>;
  const name = (child: AnalysisOffspring) => child.name && child.name !== '耳標未装着' ? child.name : '名号未登録';
  return <Card variant="outlined" component="section" aria-label="市場相場比較"><CardContent><Stack spacing={2}>
    <Typography component="h2" variant="h6" fontWeight={800}>販売日当日の市場相場との比較</Typography>
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
      <TextField select fullWidth label="市場開催日" value={day} onChange={e => { setDayFilter(e.target.value); setPage(0); }} SelectProps={{ displayEmpty: true }} InputLabelProps={{ shrink: true }}>
        <MenuItem value="">すべての開催日</MenuItem>
        {dates.map(d => <MenuItem key={d} value={d}>{date(d)}</MenuItem>)}
      </TextField>
      <TextField select fullWidth label="比較する母牛" value={motherKey} onChange={e => { setMotherFilter(e.target.value); setPage(0); }} SelectProps={{ displayEmpty: true }} InputLabelProps={{ shrink: true }}>
        <MenuItem value="">すべての母牛</MenuItem>
        {saleMothers.map(m => <MenuItem key={m.key} value={m.key}>{motherLabel(m)}</MenuItem>)}
        {hasUnmatched && <MenuItem value="__unmatched__">母牛未照合</MenuItem>}
      </TextField>
    </Stack>
    <Typography variant="body2" color="text.secondary">販売記録の実販売日を市場開催日として表示します。{basis === 'birth' ? '分娩母' : '血統上の母牛'}で集計。価格は同性別・同税区分の確認済み販売を比較し、体重は同日・同市場・同性別の記録で比較します。母牛未照合の販売も全期間・年別集計に表示します。</Typography>
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2,minmax(0,1fr))' }, gap: 1.5 }}>
      {mean(summary, '同性別の市場平均との比較')}
      {mean(summary.overall, '市場全体平均との比較（参考）')}
    </Box>
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2,minmax(0,1fr))' }, gap: 1.5 }}>
      {[['同性別市場平均体重との比較', weightSummary.sameSex], ['市場全体平均体重との比較（参考）', weightSummary.overall]].map(([label, result]) => {
        const weight = result as typeof weightSummary.sameSex;
        return <Box key={String(label)} sx={{ p: 1.5, border: '1px solid', borderColor: 'divider', borderRadius: 2 }}>
          <Typography fontWeight={700}>{String(label)}</Typography>
          <Typography variant="h6" fontWeight={800}>{weight.averageDifference === null ? '体重未比較' : signedKg(weight.averageDifference)}</Typography>
          <Typography variant="caption" color="text.secondary">1頭当たりの平均体重差 ／ 体重比較 {weight.count}頭 / {filtered.length}頭</Typography>
        </Box>;
      })}
    </Box>
    <Typography component="h3" fontWeight={800}>販売明細（{filtered.length}頭・件）</Typography>
    {!filtered.length && <Typography color="text.secondary">選択した条件に販売記録がありません。</Typography>}
    {filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map(({ id, mother, recordedMother, child, comparable }) => {
      const comparison: MarketComparison = comparable ? compareMarketSale(child, references) : { status: 'missing-sale' };
      const weightComparison = comparable ? compareMarketWeight(child, references) : {};
      const value = comparison.status === 'compared' ? comparison.sameSex : undefined;
      const overall = comparison.status === 'compared' || comparison.status === 'overall-only' ? comparison.overall : undefined;
      return <Box key={id} component="article" aria-label={(mother ? motherLabel(mother) : '母牛未照合') + 'の産子 ' + name(child)} sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 2, p: 1.5 }}>
        <Typography fontWeight={800}>市場開催日：{date(child.saleDate)} ／ 市場：{child.marketName || '未登録'}</Typography>
        <Typography variant="body2">母牛：{mother ? motherLabel(mother) : recordedMother ? `${recordedMother}（販売記録の記載名・台帳未照合）` : '未照合（母牛を特定できません）'}</Typography>
        <Typography variant="body2">産子：{name(child)}（耳標 {child.number.startsWith('TEMP-') ? '未装着' : child.number || '未登録'}） ／ 性別：{offspringComparisonSex(child)}</Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2,minmax(0,1fr))', sm: 'repeat(3,minmax(0,1fr))', md: 'repeat(5,minmax(0,1fr))' }, gap: 1, mt: 1 }}>
          <Metric label="実販売価格" value={yen(child.price)} note={value?.taxBasis || overall?.taxBasis || '税区分未確認'} />
          <Metric label="同性別市場平均" value={value ? yen(value.averageYen) : '未比較'} note={value?.taxBasis} />
          <Box><Typography variant="body2" color="text.secondary">市場平均との差額</Typography><Typography fontWeight={800} color={differenceColor(value?.difference ?? null)}>{value ? signedYen(value.difference) : '未比較'}</Typography></Box>
          <Metric label="市場平均比" value={value ? percent(value.ratio) : '未比較'} />
        </Box>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2,minmax(0,1fr))', sm: 'repeat(4,minmax(0,1fr))' }, gap: 1, mt: 1 }}>
          <Metric label="販売体重" value={kg(child.weight)} />
          <Metric label="同性別市場平均体重" value={weightComparison.sameSex ? kg(weightComparison.sameSex.averageKg) : '未登録・照合不可'} />
          <Metric label="市場平均体重との差" value={weightComparison.sameSex?.difference != null ? signedKg(weightComparison.sameSex.difference) : '体重未比較'} />
          <Metric label="市場平均体重比" value={weightComparison.sameSex?.ratio != null ? percent(weightComparison.sameSex.ratio) : '体重未比較'} />
        </Box>
        {weightComparison.overall && <Typography variant="caption" color="text.secondary">市場全体平均体重（参考）：{kg(weightComparison.overall.averageKg)} ／ 差 {weightComparison.overall.difference != null ? signedKg(weightComparison.overall.difference) : '体重未比較'}</Typography>}
        {weightComparison.overallConflict && <Typography variant="caption" color="warning.main">市場全体平均体重に異なる値が登録されているため全体比較から除外しました。</Typography>}
        {!value && (comparable ? <MarketSaleDetail comparison={comparison} /> : <Typography variant="caption" color="text.secondary">
          {(() => {
            const missing = [!child.saleDate && '販売日', !child.marketName && '市場名', !child.birthday && '生年月日', !child.number && '耳標番号', offspringComparisonSex(child) === '不明' && '販売時の性別', child.price === null && '販売価格'].filter(Boolean);
            return missing.length ? `未比較：${missing.join('・')}の記録を確認してください。` : '未比較：販売記録の照合状況・重複・矛盾を確認してください。';
          })()}
        </Typography>)}
        {value && overall && <Typography variant="caption" color="text.secondary">全体平均（参考）：{yen(overall.averageYen)} ／ 差 {signedYen(overall.difference)}（{overall.taxBasis}）／ {percent(overall.ratio)}</Typography>}
        {value && comparison.status === 'compared' && comparison.overallConflict && <Typography variant="caption" color="warning.main">市場全体平均は登録金額に矛盾があるため比較対象外です。</Typography>}
      </Box>;
    })}
    {pageCount > 1 && <Stack direction="row" spacing={1} justifyContent="space-between" alignItems="center">
      <Button disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>前へ</Button>
      <Typography variant="body2">{currentPage * pageSize + 1}–{Math.min((currentPage + 1) * pageSize, filtered.length)} / {filtered.length}頭</Typography>
      <Button disabled={currentPage === pageCount - 1} onClick={() => setPage(currentPage + 1)}>次へ</Button>
    </Stack>}
  </Stack></CardContent></Card>;
}

export function MaternalAnalysisPage() {
  const [params, setParams] = useSearchParams();
  const requestedScope = params.get('scope');
  const scope = requestedScope === 'renewal' ? 'renewal' : requestedScope === 'offspring' ? 'offspring' : ['mothers', 'efficiency'].includes(requestedScope || '') ? 'efficiency' : 'farm';
  const [snapshot, setSnapshot] = useState<MaternalSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [marketSnapshot, setMarketSnapshot] = useState<MarketBenchmarkSnapshot | null>(null);
  const [marketError, setMarketError] = useState('');
  const [marketLoading, setMarketLoading] = useState(false);
  const marketRequest = useRef(0);
  const sharingLock = useRef(false);
  const [sharingConfirmations, setSharingConfirmations] = useState(false);
  const [confirmationMessage, setConfirmationMessage] = useState('');
  const [basis, setBasis] = useState<MotherBasis>('birth');
  const [sex, setSex] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('name');
  const [presentation, setPresentation] = useState<'table' | 'chart'>('table');
  const [chartMetric, setChartMetric] = useState('price');
  const [selected, setSelected] = useState('');
  const [asOf, setAsOf] = useState(today);
  const [offspringPeriod, setOffspringPeriod] = useState('all');
  const [salesTrendOpen, setSalesTrendOpen] = useState(false);
  const [reproductionYear, setReproductionYear] = useState(() => today().slice(0, 4));
  const request = useRef(0);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const load = async () => {
    const version = ++request.current;
    setLoading(true); setError(''); setSnapshot(null);
    try {
      const value = await getMaternalSnapshot();
      if (version === request.current) { setSnapshot(value); setAsOf(today()); }
    } catch (err) {
      if (version === request.current) setError(err instanceof Error ? err.message : '分析用の記録を読み込めませんでした。');
    } finally { if (version === request.current) setLoading(false); }
  };
  useEffect(() => { void load(); return () => { request.current++; }; }, []);
  const refreshMarket = async (verifySession = false) => {
    const version = ++marketRequest.current;
    setMarketLoading(true); setMarketError('');
    try {
      const data = await getMarketBenchmarkSnapshot({ includeConfirmations:true, ...(verifySession ? { verifySession:true } : {}) });
      if (version === marketRequest.current) setMarketSnapshot(data);
    } catch (err) {
      if (version === marketRequest.current) setMarketError(err instanceof Error ? err.message : '市場平均を読み込めませんでした。');
    } finally { if (version === marketRequest.current) setMarketLoading(false); }
  };
  useEffect(() => {
    setMarketSnapshot(null); setMarketError(''); setMarketLoading(false); setConfirmationMessage('');
    if (scope !== 'offspring' && scope !== 'renewal' || !snapshot) return;
    void refreshMarket();
    return () => { marketRequest.current++; };
  }, [scope, snapshot]);
  const saveReference = async (input: MarketBenchmarkInput, revision: number | null) => {
    if (marketLoading || sharingLock.current) throw new Error('市場平均を確認中です。確認が完了してから保存してください。');
    if (!marketSnapshot) throw new Error('市場平均を再読み込みしてください。');
    const initial = marketSnapshot, context = initial.context, version = marketRequest.current;
    const visibleKeys = marketGroups.find(g=>g.id===marketGroupId(input))?.sales.map(s=>s.fingerprint)||[];
    if(context.cloudEnabled){sharingLock.current=true;setSharingConfirmations(true);setConfirmationMessage('');}
    let saved:MarketBenchmark;
    try{saved=await saveMarketBenchmark(input,revision,context);}
    catch(err){sharingLock.current=false;setSharingConfirmations(false);throw err;}
    setMarketSnapshot(old => old?.context === context ? { ...old, references: [...old.references.filter(r => r.id !== saved.id), saved] } : old);
    if (!context.cloudEnabled) return;
    // The local save has already committed. Share only an explicitly saved complete
    // selection against the pre-edit remote revision, never an inferred union.
    let latest:MarketBenchmarkSnapshot|undefined;
    try {
      latest=await getMarketBenchmarkSnapshot({includeConfirmations:true});
      assertAnimalSyncContext(context);
      const current=latest.references.find(r=>r.id===saved.id);
      const oldSet=initial.confirmationSets?.find(s=>s.id===saved.id);
      const newSet=latest.confirmationSets?.find(s=>s.id===saved.id);
      if(!initial.confirmationSets || !latest.confirmationSets || latest.syncError || latest.syncIssueCount ||
        !current || current.revision!==saved.revision ||
        !sameAnimalSyncRecord(referenceValues(current),referenceValues(saved)) ||
        !sameAnimalSyncRecord(current.confirmedSaleKeys,saved.confirmedSaleKeys) ||
        (oldSet?.revision??null)!==(newSet?.revision??null))
        throw new Error('端末に保存しましたが、共有状態が変わったため価格確認の共有を保留しました。再確認後に保存してください。');
      const freshSales=await getMaternalSnapshot();
      assertAnimalSyncContext(context);
      const children=buildMaternalAnalysis(freshSales,{today:asOf,basis:'birth',sex:''}).observations.offspring;
      const plan=planMarketConfirmationSubmission(current,initial.references.find(r=>r.id===saved.id),oldSet,children,freshSales.sales,visibleKeys);
      if(!plan)throw new Error('端末に保存しましたが、販売記録の共通IDや照合状況を確認できないため共有を保留しました。');
      const shared=await putMarketConfirmationSet(context,plan);
      latest={...latest,confirmationSets:[...latest.confirmationSets.filter(s=>s.id!==shared.id),shared]};
      if(version===marketRequest.current)setConfirmationMessage('価格比較の確認情報も共有しました。');
    } catch(err) {
      if(version===marketRequest.current)setConfirmationMessage(err instanceof Error?err.message:'価格比較の共有を保留しました。');
    } finally {
      if(version===marketRequest.current && latest)setMarketSnapshot({...latest,context});
      sharingLock.current=false;setSharingConfirmations(false);
    }
  };
  const shareExistingConfirmations = async () => {
    if(!marketSnapshot?.confirmationSets || !marketSnapshot.context.cloudEnabled || !legacyCandidates.length || sharingLock.current || marketLoading)return;
    const initial=marketSnapshot,context=initial.context,version=marketRequest.current;
    if(!window.confirm('この端末で確認済みの価格比較を、同じ農場の他端末で利用できるよう共有します。販売記録や経費は変更しません。続けますか？'))return;
    sharingLock.current=true;setSharingConfirmations(true);setConfirmationMessage('');
    let latest:MarketBenchmarkSnapshot|undefined;
    let completed=0;
    try {
      latest=await getMarketBenchmarkSnapshot({includeConfirmations:true});
      assertAnimalSyncContext(context);
      const fresh=await getMaternalSnapshot();
      assertAnimalSyncContext(context);
      const children=buildMaternalAnalysis(fresh,{today:asOf,basis:'birth',sex:''}).observations.offspring;
      const plans=legacyMarketConfirmationCandidates(latest.references,latest.confirmationSets,children,fresh.sales);
      if(!latest.confirmationSets || !sameAnimalSyncRecord(plans,legacyCandidates))throw new Error('価格比較の共有対象が変わりました。再確認してください。');
      for(const plan of plans){
        const shared=await putMarketConfirmationSet(context,plan);
        latest={...latest,confirmationSets:[...(latest.confirmationSets||[]).filter(s=>s.id!==shared.id),shared]};
        completed+=shared.proofs.length;
      }
      if(version===marketRequest.current)setConfirmationMessage('価格比較の確認情報 '+completed+'件を共有しました。');
    } catch(err) {
      if(version===marketRequest.current)setConfirmationMessage((completed ? completed+'件共有済み。残りは保留。' : '')+(err instanceof Error?err.message:'価格比較の共有を保留しました。'));
    } finally {
      if(version===marketRequest.current && latest)setMarketSnapshot({...latest,context});
      sharingLock.current=false;setSharingConfirmations(false);
    }
  };
  const activeBasis = scope === 'offspring' ? basis : 'birth';
  const activeSex = scope === 'offspring' ? sex : '';
  const fullAnalysis = useMemo(() => snapshot ? buildMaternalAnalysis(snapshot, { today: asOf, basis: activeBasis, sex: activeSex }) : null, [snapshot, asOf, activeBasis, activeSex]);
  const farmAnalysis = useMemo(() => snapshot && scope === 'offspring' && salesTrendOpen ? buildMaternalAnalysis(snapshot, { today: asOf, basis: 'birth', sex: '' }) : null, [snapshot, asOf, scope, salesTrendOpen]);
  const activePeriod = scope === 'offspring' ? offspringPeriod : 'all';
  const analysis = useMemo(() => fullAnalysis ? filterMaternalOffspringPeriod(fullAnalysis, activePeriod, activeBasis) : null, [fullAnalysis, activePeriod, activeBasis]);
  const offspringYears = useMemo(() => [...new Set([asOf.slice(0, 4), ...(snapshot?.sales || [])
    .filter(s => !s.deletedAt && s.targetType === '子牛' && ['販売済み', '出荷済み'].includes(String(s.status)))
    .map(s => analysisDate(s.status === '販売済み' ? s.saleDate : s.shippingDate))
    .filter(d => d && d <= asOf).map(d => d.slice(0, 4))])].sort().reverse(), [snapshot, asOf]);
  const periodLabel = activePeriod === 'all' ? '全期間' : activePeriod === 'recent3' ? '直近3産' : activePeriod + '年';
  const scopedRawSales = useMemo(() => {
    const sales = snapshot?.sales || [];
    if (activePeriod === 'all') return sales;
    if (activePeriod === 'recent3') {
      const ids = new Set((analysis?.observations.offspring || []).map(c => c.saleRecordId).filter(Boolean));
      return sales.filter(s => ids.has(String(s.id)));
    }
    return sales.filter(s => analysisDate(s.status === '販売済み' ? s.saleDate : s.shippingDate).startsWith(activePeriod + '-'));
  }, [snapshot, activePeriod, analysis]);
  const summaries = useMemo(() => new Map((analysis?.mothers || []).map(row => [row.key, summarizeOffspringSales(row.offspring)])), [analysis]);
  const allComparisonChildren = useMemo(() => snapshot ? buildMaternalAnalysis(snapshot,{today:asOf,basis:'birth',sex:''}).observations.offspring : [],[snapshot,asOf]);
  const sharedComparison = useMemo(() => overlayMarketConfirmations(marketSnapshot?.references||[],marketSnapshot?.confirmationSets,allComparisonChildren,snapshot?.sales||[]),[marketSnapshot,allComparisonChildren,snapshot]);
  const legacyCandidates = useMemo(() => legacyMarketConfirmationCandidates(marketSnapshot?.references||[],marketSnapshot?.confirmationSets,allComparisonChildren,snapshot?.sales||[]),[marketSnapshot,allComparisonChildren,snapshot]);
  const marketGroups = useMemo(() => buildMarketGroups(fullAnalysis?.observations.offspring || []), [fullAnalysis]);
  const marketEligible = useMemo(() => new Set(marketGroups.flatMap(group => group.sales.map(s => s.child.key))), [marketGroups]);
  const marketSummaries = useMemo(() => new Map((analysis?.mothers || []).map(row => [row.key, summarizeMarketComparison(row.offspring.filter(c => marketEligible.has(c.key)), sharedComparison.references)])), [analysis, sharedComparison, marketEligible]);
  const rows = useMemo(() => {
    const word = query.trim().toLocaleLowerCase();
    return (analysis?.mothers || []).filter(row => !word || `${row.name} ${row.earTag} ${row.identificationNumber}`.toLocaleLowerCase().includes(word))
      .sort((a, b) => {
        let av: number | null = null, bv: number | null = null;
        if (sort.startsWith('price')) { av = a.averagePrice; bv = b.averagePrice; }
        if (sort.startsWith('age')) { av = a.averageShippingAge; bv = b.averageShippingAge; }
        if (sort.startsWith('total')) { av = summaries.get(a.key)?.totalPrice ?? null; bv = summaries.get(b.key)?.totalPrice ?? null; }
        if (sort.startsWith('weight')) { av = summaries.get(a.key)?.averageWeight ?? null; bv = summaries.get(b.key)?.averageWeight ?? null; }
        if (sort.startsWith('dg')) { av = summaries.get(a.key)?.averageDg ?? null; bv = summaries.get(b.key)?.averageDg ?? null; }
        if (sort.startsWith('market')) { av = marketSummaries.get(a.key)?.averageRatio ?? null; bv = marketSummaries.get(b.key)?.averageRatio ?? null; }
        if (sort.startsWith('sold')) { av = summaries.get(a.key)?.saleCount ?? null; bv = summaries.get(b.key)?.saleCount ?? null; }
        if (sort !== 'name') {
          if (av === null && bv !== null) return 1;
          if (av !== null && bv === null) return -1;
          if (av !== null && bv !== null && av !== bv) return (av - bv) * (sort.endsWith('desc') ? -1 : 1);
        }
        return a.earTag.localeCompare(b.earTag, 'ja', { numeric: true }) || a.name.localeCompare(b.name, 'ja');
      });
  }, [analysis, query, sort, summaries, marketSummaries]);
  const selectedRow = analysis?.mothers.find(r => r.key === selected);
  const selectedEfficiency = useMemo(() => analysis && scope === 'efficiency' && selected
    ? buildReproductiveEfficiency(analysis, asOf, reproductionYear).mothers.find(row => row.key === selected)
    : undefined, [analysis, asOf, reproductionYear, scope, selected]);
  useEffect(() => {
    if (selectedRow) { detailHeading.current?.focus({ preventScroll: true }); detailHeading.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }); }
  }, [selected]);
  const allIntervals = rows.flatMap(r => r.intervals);
  const allPrices = rows.flatMap(r => r.offspring.flatMap(c => c.price !== null && !c.saleConflict ? [c.price] : []));
  const displayedChildren = rows.flatMap(r => r.offspring);
  // Keep the dated sales/shipping totals on the same observations as farm performance.
  // With no mother search, include unmatched sales as well. Imported undated prices are separate references.
  const scopedChildren = query.trim() ? displayedChildren : (analysis?.observations.offspring || [])
    .filter(c => !activeSex || offspringComparisonSex(c) === activeSex);
  const displayedMetrics = summarizeOffspringSales(scopedChildren.filter(c => Boolean(c.saleDate || c.shippingDate))
    .map(c => c.saleDate ? c : { ...c, price: null }));
  const historicalMetrics = summarizeOffspringSales(displayedChildren.filter(c => !c.saleDate && c.price !== null));
  const selectedMarket = selectedRow ? marketSummaries.get(selectedRow.key) : undefined;
  const selectedMetrics = selectedRow ? summaries.get(selectedRow.key) : undefined;
  const comparisonMetrics = [
    { key: 'price', label: '平均販売価格', unit: '円', get: (r: MotherAnalysis) => r.averagePrice, sample: (r: MotherAnalysis) => `${r.priceCount}頭・件` },
    { key: 'shipping', label: '平均出荷・販売日齢', unit: '日', get: (r: MotherAnalysis) => r.averageShippingAge, sample: (r: MotherAnalysis) => `${r.shippingCount}頭` },
    { key: 'weight', label: '平均出荷・販売体重', unit: 'kg', get: (r: MotherAnalysis) => summaries.get(r.key)?.averageWeight ?? null, sample: (r: MotherAnalysis) => `${summaries.get(r.key)?.weightCount ?? 0}頭` },
    { key: 'dg', label: '平均販売日基準DG', unit: 'kg/日', get: (r: MotherAnalysis) => summaries.get(r.key)?.averageDg ?? null, sample: (r: MotherAnalysis) => `${summaries.get(r.key)?.dgCount ?? 0}頭` },
    { key: 'total', label: '販売金額合計', unit: '円', get: (r: MotherAnalysis) => summaries.get(r.key)?.totalPrice ?? null, sample: (r: MotherAnalysis) => `${r.priceCount}頭・件の価格記録` },
    { key: 'sold', label: '販売実績数', unit: '頭・件', get: (r: MotherAnalysis) => summaries.get(r.key)?.saleCount ?? 0, sample: (r: MotherAnalysis) => sexText(summaries.get(r.key)!) },
    { key: 'market', label: '同性別市場平均比', unit: '%', get: (r: MotherAnalysis) => marketSummaries.get(r.key)?.averageRatio ?? null, sample: (r: MotherAnalysis) => (marketSummaries.get(r.key)?.count ?? 0) + '頭の比較実績' },
    { key: 'offspring', label: '産子の記録数', unit: '頭・件', get: (r: MotherAnalysis) => r.offspring.length, sample: () => '選択中の母牛区分・性別' },
  ];
  const comparisonMetric = comparisonMetrics.find(m => m.key === chartMetric) || comparisonMetrics[0];
  const allMothers = analysis?.mothers || [];
  const globalChildren = allMothers.flatMap(r => r.offspring).filter(c => !c.saleConflict);
  const globalMetrics = summarizeOffspringSales(globalChildren);
  const comparisonReference = comparisonMetric.key === 'price' ? globalMetrics.averagePrice
      : comparisonMetric.key === 'shipping' ? globalMetrics.averageShippingAge
      : comparisonMetric.key === 'weight' ? globalMetrics.averageWeight
      : comparisonMetric.key === 'dg' ? globalMetrics.averageDg : comparisonMetric.key === 'market' ? 100 : null;
  // A historical sale does not require an active mother ledger entry, and names are not unique.
  // Keep internal diagnostics for safe matching, but do not present these normal cases as warnings.
  const warningIssues = (analysis?.issues || []).filter(issue =>
    issue !== '母牛を一意に照合できない子牛があります。照合できた母牛の集計だけに含めています。' &&
    issue !== '母牛や産子台帳を照合できない子牛販売があります。農場全体には含め、母牛別には割り当てていません。');
  const fieldSx = { minWidth: 0, flex: 1, '& .MuiInputBase-root': { minHeight: 48 } };
  return <Stack spacing={2} sx={{ maxWidth: 1200, mx: 'auto', width: '100%', minWidth: 0 }}>
    <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" spacing={1} alignItems={{ sm: 'center' }}>
      <Box><Typography variant="h5" component="h1" fontWeight={900}>分析</Typography>
        <Typography color="text.secondary">農場全体の成績と母牛ごとの比較を、一覧表やグラフで確認できます。</Typography></Box>
      <Button variant="outlined" onClick={() => void load()} disabled={loading} sx={{ minHeight: 44, flexShrink: 0 }}>最新の記録で再集計</Button>
    </Stack>
    <Alert severity="info">この端末に保存された記録から集計します。</Alert>
    <Tabs value={scope} onChange={(_, v) => { const next = new URLSearchParams(params); next.set('scope', v); setParams(next); setSelected(''); setSort('name'); }} variant="fullWidth" aria-label="分析の対象" sx={{ '& .MuiTab-root': { minHeight: 48, minWidth: 0, fontWeight: 800, px: 1 } }}>
      <Tab value="farm" label="農場全体" /><Tab value="efficiency" label="繁殖成績" /><Tab value="offspring" label="産子・出荷・販売成績" wrapped id="maternal-offspring-tab" aria-controls="maternal-offspring-panel" /><Tab value="renewal" label="母牛更新・後継牛" wrapped />
    </Tabs>
    {loading && <Typography role="status">記録を集計しています…</Typography>}
    {error && <Alert severity="error">{error}</Alert>}
    {analysis && <>
      {(scope === 'offspring' || scope === 'renewal') && <Stack spacing={1}>
        <Alert severity={marketError || marketSnapshot?.syncError || marketSnapshot?.syncIssueCount ? 'warning' : 'info'}>
          {marketLoading ? '市場平均を確認しています…' : marketError ? '市場平均の読込を確認できません：' + marketError
            : marketSnapshot?.syncError ? '市場平均の同期を確認できません：' + marketSnapshot.syncError
            : marketSnapshot?.syncIssueCount ? '市場平均の同期に未確認の記録があります。端末の記録を保持しています。'
            : marketSnapshot?.context.cloudEnabled ? '市場平均：' + marketSnapshot.references.length + '件（クラウド同期確認済み）'
            : marketSnapshot ? '市場平均：' + marketSnapshot.references.length + '件（端末内のみ。複数端末同期はStandard / Proプラン）' : '市場平均を確認してください。'}
        </Alert>
        {marketSnapshot?.context.cloudEnabled && <>
          {marketSnapshot.confirmationSets ? <Typography variant="body2" color="text.secondary">価格比較の確認情報：共有照合済み {sharedComparison.matched}件{sharedComparison.held>0?'／要照合 '+sharedComparison.held+'件':''}。一致しない販売には適用しません。</Typography>
            : <Typography variant="body2" color="text.secondary">価格比較の共有状態は未確認です。端末で確認済みの内容を表示しています。</Typography>}
          {marketSnapshot.confirmationSyncError && <Alert severity="warning">{marketSnapshot.confirmationSyncError}</Alert>}
          {!!legacyCandidates.length && <Button variant="outlined" onClick={()=>void shareExistingConfirmations()} disabled={marketLoading||sharingConfirmations}>この端末で確認済みの価格比較 {legacyCandidates.reduce((n,p)=>n+p.proofs.length,0)}件を共有する</Button>}
          {confirmationMessage && <Alert severity="info">{confirmationMessage}</Alert>}
        </>}
        {(!marketSnapshot || !marketSnapshot.context.cloudEnabled || marketError || marketSnapshot.syncError ||
          marketSnapshot.syncIssueCount || marketSnapshot.confirmationSyncError || !marketSnapshot.confirmationSets || sharedComparison.held > 0) &&
          <Button variant="outlined" onClick={() => void refreshMarket(true)} disabled={marketLoading||sharingConfirmations} sx={{minHeight:44, alignSelf:'flex-start'}}>市場平均の同期を確認する</Button>}
      </Stack>}
      {scope === 'farm' && <FarmPerformancePanel analysis={analysis} asOf={asOf} />}
      {scope === 'renewal' && snapshot && <MotherRenewalPanel snapshot={snapshot} analysis={analysis} asOf={asOf} references={sharedComparison.references} marketError={marketError} />}
      {(scope === 'offspring' || scope === 'efficiency') && warningIssues.length > 0 && <Alert severity="warning">照合できない記録や集計から除外した記録があります。画面下の「確認が必要な記録」で内容を確認できます。</Alert>}
      {scope === 'efficiency' && <ReproductiveEfficiencyPanel analysis={analysis} asOf={asOf}
        year={reproductionYear} onYearChange={value => { setReproductionYear(value); setSelected(''); }}
        query={query} onQueryChange={value => { setQuery(value); setSelected(''); }}
        onSelectMother={setSelected} selectedMotherKey={selected} />}
      {scope === 'offspring' && <>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5}>
        <TextField label="母牛を検索" helperText="名号・耳標番号・個体識別番号" value={query} onChange={e => { setQuery(e.target.value); setSelected(''); }} sx={{ ...fieldSx, flex: 2 }} />
        <TextField select label="並び順" value={sort} onChange={e => setSort(e.target.value)} sx={fieldSx}>
          <MenuItem value="name">耳標番号順</MenuItem>
          <MenuItem value="price-desc">平均販売価格が高い順</MenuItem><MenuItem value="price-asc">平均販売価格が低い順</MenuItem>
          <MenuItem value="age-asc">出荷・販売日齢が若い順</MenuItem><MenuItem value="age-desc">出荷・販売日齢が高い順</MenuItem>
          <MenuItem value="weight-desc">平均体重が大きい順</MenuItem><MenuItem value="dg-desc">平均DGが高い順</MenuItem>
          <MenuItem value="market-desc">同性別市場平均比が高い順</MenuItem><MenuItem value="total-desc">販売金額合計が多い順</MenuItem><MenuItem value="sold-desc">販売実績数が多い順</MenuItem>
        </TextField>
      </Stack>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
        <TextField select label="産子をまとめる母牛" value={basis} onChange={e => { const next = e.target.value as MotherBasis; setBasis(next); if (next === 'genetic' && offspringPeriod === 'recent3') setOffspringPeriod('all'); setSelected(''); }} sx={fieldSx}>
          <MenuItem value="birth">分娩した母牛（代理母を含む）</MenuItem><MenuItem value="genetic">血統上の母牛（ET供卵母）</MenuItem>
        </TextField>
        <TextField select label="産子の性別" value={sex} onChange={e => setSex(e.target.value)} SelectProps={{ displayEmpty: true }} InputLabelProps={{ shrink: true }} sx={fieldSx}>
          <MenuItem value="">すべて</MenuItem><MenuItem value="雄">雄</MenuItem><MenuItem value="去勢">去勢</MenuItem><MenuItem value="雌">雌</MenuItem><MenuItem value="不明">不明</MenuItem>
        </TextField>
      </Stack>
      <TextField select label="集計期間" value={offspringPeriod} onChange={e => { setOffspringPeriod(e.target.value); setSelected(''); }} fullWidth
        helperText={offspringPeriod === 'recent3' ? '分娩日が確認できた直近3回の産子（双子は1産）。' : offspringPeriod === 'all' ? (basis === 'genetic' ? '直近3産は分娩母基準のみ選択できます。' : undefined) : '販売済みは販売年、出荷のみは実出荷年（1〜12月）。販売日不明の取込価格は含めません。'}>
        <MenuItem value="all">生涯成績（全期間）</MenuItem>
        <MenuItem value="recent3" disabled={basis !== 'birth'}>直近3産</MenuItem>
        {offspringYears.map(year => <MenuItem key={year} value={year}>{year}年</MenuItem>)}
      </TextField>
      <Typography component="h2" variant="h6" fontWeight={800}>出荷販売台帳の実績（{periodLabel}）</Typography>
      <Typography variant="body2" color="text.secondary">{date(asOf)}時点 ／ {query.trim() ? '検索した母牛のみ' : activePeriod === 'recent3' ? '母牛ごとの直近3産（分娩記録で確認できる産子）' : '農場全体（母牛未照合の販売も含む）'}。実販売日・実出荷日のある記録で集計します。</Typography>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' }, gap: 1.5 }}>
        {[
          ['販売実績', `${displayedMetrics.saleCount}頭・件`, sexText(displayedMetrics) || '販売記録なし'],
          ['販売金額合計（記録分）', yen(displayedMetrics.totalPrice), `${displayedMetrics.priceCount}頭・件の価格記録`],
          ['平均販売価格', yen(displayedMetrics.averagePrice), `${displayedMetrics.priceCount}頭・件の価格記録`],
          ['平均出荷・販売体重', kg(displayedMetrics.averageWeight), `${displayedMetrics.weightCount}頭の体重記録`],
          ['平均出荷・販売日齢', days(displayedMetrics.averageShippingAge), `${displayedMetrics.shippingCount}頭（出荷日 ${displayedMetrics.shippingCount - displayedMetrics.saleDateAgeCount}頭・販売日 ${displayedMetrics.saleDateAgeCount}頭）`],
          ['平均販売日基準DG', dg(displayedMetrics.averageDg), `${displayedMetrics.dgCount}頭の実測記録`],
        ].map(([label, value, note]) => <Card key={label} variant="outlined"><CardContent><Metric label={label} value={value} note={note} /></CardContent></Card>)}
      </Box>
      {historicalMetrics.priceCount > 0 && <Typography variant="body2" color="text.secondary">別枠：表示中の母牛の販売日不明の取込価格 {historicalMetrics.priceCount}件（合計 {yen(historicalMetrics.totalPrice)}）。上の台帳実績には含めません。</Typography>}
      <Accordion disableGutters expanded={salesTrendOpen} onChange={(_, expanded) => setSalesTrendOpen(expanded)}>
        <AccordionSummary expandIcon={<ExpandMoreIcon />}><Typography fontWeight={800}>農場全体の販売・出荷推移（月別・年別）</Typography></AccordionSummary>
        <AccordionDetails>
          {activePeriod === 'recent3' ? <Typography color="text.secondary">直近3産の絞り込みでは期間別推移を集計できません。全期間または年を選択してください。</Typography>
            : salesTrendOpen && farmAnalysis && <FarmPerformancePanel analysis={farmAnalysis} asOf={asOf} salesYear={activePeriod === 'all' ? '' : activePeriod} />}
        </AccordionDetails>
      </Accordion>
      {marketSnapshot && <>
        {marketSnapshot.invalidCount > 0 && <Alert severity="warning">市場平均に確認が必要な記録が{marketSnapshot.invalidCount}件あります。比較から除外しています。</Alert>}
        <MarketBenchmarkEditor groups={marketGroups} references={sharedComparison.references} onSave={saveReference} />
        <MarketComparisonPanel mothers={rows} allMothers={analysis.mothers} observations={analysis.observations.offspring} rawSales={scopedRawSales} basis={activeBasis} eligible={marketEligible} references={sharedComparison.references} asOf={asOf} sex={activeSex} query={query} />
      </>}
      {rows.length === 0 && <Alert severity="info">{query ? '検索条件に合う母牛がいません。' : '母牛の台帳記録がまだありません。牛台帳に登録されている母牛が分析の対象です。'}</Alert>}
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} alignItems={{ sm: 'center' }} justifyContent="space-between">
        <Box><Typography component="h2" variant="h6" fontWeight={800}>母牛ごとの産子・販売成績</Typography>
          <Typography variant="body2" color="text.secondary">母牛に照合できた台帳記録と過去の取込履歴を含む参考成績です。販売日不明の取込履歴は台帳記録と照合できない場合があります。</Typography></Box>
        <ToggleButtonGroup exclusive value={presentation} onChange={(_, v) => v && setPresentation(v)} aria-label="母牛比較の表示方法" sx={{ '& .MuiToggleButton-root': { minHeight: 44, px: 3 } }}>
          <ToggleButton value="table">一覧表</ToggleButton><ToggleButton value="chart">グラフ</ToggleButton>
        </ToggleButtonGroup>
      </Stack>
      <Box id="maternal-offspring-panel" role="tabpanel" aria-labelledby="maternal-offspring-tab">
        {presentation === 'chart' ? <Stack spacing={2}>
          <TextField select label="比較する指標" value={comparisonMetric.key} onChange={e => setChartMetric(e.target.value)} sx={{ maxWidth: 420 }}>
            {comparisonMetrics.map(m => <MenuItem key={m.key} value={m.key}>{m.label}</MenuItem>)}
          </TextField>
          <AnalysisBarChart title={`母牛別の${comparisonMetric.label}`} unit={comparisonMetric.unit} format={n => comparisonMetric.key === 'dg' ? dg(n) : comparisonMetric.key === 'weight' ? kg(n) : number(n, comparisonMetric.unit)}
            items={rows.map(r => ({ key: r.key, label: motherLabel(r), value: comparisonMetric.get(r), sample: comparisonMetric.sample(r) }))}
            reference={comparisonReference !== null ? { value: comparisonReference, label: comparisonMetric.key === 'market' ? '同性別市場平均（100%）' : '全母牛の実績平均（現在の産子条件）' } : undefined} onSelect={setSelected} />
        </Stack> : <>
        <Box sx={{ display: { xs: 'none', md: 'block' }, border: '1px solid', borderColor: 'divider', borderRadius: 2, bgcolor: 'background.paper' }}>
          <Table size="small" aria-label="母牛別の産子販売成績" sx={{ tableLayout: 'fixed', '& th, & td': { overflowWrap: 'anywhere', px: 1, py: 1.5 } }}>
            <TableHead><TableRow><TableCell sx={{ width: '18%' }}>母牛</TableCell>
              <TableCell sx={{ width: '16%' }}>販売実績</TableCell><TableCell>平均販売価格</TableCell><TableCell>平均体重</TableCell><TableCell>平均出荷・販売日齢</TableCell><TableCell>平均DG（販売日）</TableCell><TableCell>市場相場対比</TableCell>
              <TableCell sx={{ width: 64 }}>履歴</TableCell></TableRow></TableHead>
            <TableBody>{rows.map(row => {
              const metrics = summaries.get(row.key)!;
              return <TableRow key={row.key} selected={selected === row.key}>
              <TableCell><Typography fontWeight={800}>{row.name}</Typography><Typography variant="body2" color="text.secondary">耳標 {row.earTag || '未登録'}</Typography></TableCell>
              <TableCell>{metrics.saleCount}頭・件<Typography variant="caption" display="block">産子記録 {row.offspring.length}頭・件</Typography><Typography variant="caption" display="block">{sexText(metrics)}</Typography></TableCell>
              <TableCell>{yen(row.averagePrice)}<Typography variant="caption" display="block">{row.priceCount}頭・件</Typography><Typography variant="caption" display="block">合計：{yen(metrics.totalPrice)}</Typography></TableCell>
              <TableCell>{kg(metrics.averageWeight)}<Typography variant="caption" display="block">{metrics.weightCount}頭</Typography></TableCell>
              <TableCell>{days(row.averageShippingAge)}<Typography variant="caption" display="block">{row.shippingCount}頭</Typography></TableCell>
              <TableCell>{dg(metrics.averageDg)}<Typography variant="caption" display="block">{metrics.dgCount}頭</Typography></TableCell>
              <TableCell><MarketSummaryText summary={marketSummaries.get(row.key)!} count={metrics.saleCount} /></TableCell>
              <TableCell><Button onClick={() => setSelected(row.key)} aria-label={`${motherLabel(row)}の詳細`} sx={{ minHeight: 44 }}>詳細</Button></TableCell>
            </TableRow>})}</TableBody>
          </Table>
        </Box>
        <Stack spacing={1.5} sx={{ display: { xs: 'flex', md: 'none' } }}>{rows.map(row => { const metrics = summaries.get(row.key)!; return <Card key={row.key} variant="outlined"><CardContent>
          <Typography component="h2" fontWeight={900}>{row.name}</Typography><Typography color="text.secondary">耳標 {row.earTag || '未登録'}</Typography>
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 1.5, my: 2 }}>
            <Metric label="販売実績" value={`${metrics.saleCount}頭・件`} note={sexText(metrics) || '販売記録なし'} /><Metric label="産子記録" value={`${row.offspring.length}頭・件`} />
            <Metric label="平均販売価格" value={yen(row.averagePrice)} note={`${row.priceCount}頭・件`} /><Metric label="販売金額合計（記録分）" value={yen(metrics.totalPrice)} note={`${metrics.priceCount}頭・件`} />
            <Metric label="平均出荷・販売体重" value={kg(metrics.averageWeight)} note={`${metrics.weightCount}頭`} /><Metric label="平均出荷・販売日齢" value={days(row.averageShippingAge)} note={`${row.shippingCount}頭`} />
            <Metric label="平均販売日基準DG" value={dg(metrics.averageDg)} note={`${metrics.dgCount}頭`} />
            <Box><Typography variant="body2" color="text.secondary">市場相場対比</Typography><MarketSummaryText summary={marketSummaries.get(row.key)!} count={metrics.saleCount} /></Box>
          </Box><Button variant="outlined" fullWidth onClick={() => setSelected(row.key)} sx={{ minHeight: 44 }}>{motherLabel(row)}の詳細</Button>
        </CardContent></Card>})}</Stack>
        </>}
      </Box>
      </>}
      {(scope === 'offspring' || scope === 'efficiency') && selectedRow && <Card variant="outlined" sx={{ borderColor: 'primary.main', overflowWrap: 'anywhere' }}><CardContent><Stack spacing={2}>
        <Typography ref={detailHeading} tabIndex={-1} component="h2" variant="h6" fontWeight={900} sx={{ scrollMarginTop: 90 }}>{motherLabel(selectedRow)}の記録</Typography>
        <Button component={RouterLink} to={`/cattle/${encodeURIComponent(selectedRow.key)}`} variant="outlined" sx={{ alignSelf: 'flex-start', minHeight: 44 }}>牛台帳を見る</Button>
        <Box sx={{ bgcolor: 'action.hover', p: 2, borderRadius: 2 }}>
          <Typography fontWeight={800}>{scope === 'offspring' && activePeriod !== 'all' ? periodLabel + 'の産子・販売成績（分娩間隔は全期間）' : '全期間の記録から分かる特徴'}</Typography>
          <Typography>{selectedRow.intervals.length ? `分娩間隔は平均${days(selectedRow.averageInterval)}、最短${days(Math.min(...selectedRow.intervals))}〜最長${days(Math.max(...selectedRow.intervals))}（${selectedRow.intervals.length}間隔）。` : '分娩間隔を比較できる記録が不足しています。'}</Typography>
          <Typography>{selectedRow.priceCount ? `産子の平均販売価格は${yen(selectedRow.averagePrice)}（${selectedRow.priceCount}頭・件）。` : '比較できる産子の販売価格がまだありません。'}</Typography>
          <Typography>{selectedRow.shippingCount ? `平均出荷・販売日齢は${days(selectedRow.averageShippingAge)}（${selectedRow.shippingCount}頭）。` : '生年月日と実出荷日、または販売済みの販売日が揃った記録がまだありません。'}</Typography>
          <Typography variant="body2" color="text.secondary">表示中の母牛全体：分娩間隔 {days(analysisMean(allIntervals))} ／ 販売価格 {yen(analysisMean(allPrices))}。価格は市場・販売年・性別・父牛などでも変わります。母牛の優劣を自動判定するものではありません。</Typography>
        </Box>
        {selectedEfficiency && <>
          <Typography component="h3" fontWeight={800}>{reproductionYear ? `${reproductionYear}年` : '全期間'}の分娩後の経過</Typography>
          {!selectedEfficiency.episodes.length && <Typography color="text.secondary">選択期間の分娩記録がありません。</Typography>}
          {selectedEfficiency.episodes.map(episode => <Box key={episode.calvingDate} sx={{ borderBottom: '1px solid', borderColor: 'divider', pb: 1 }}>
            <Typography fontWeight={700}>分娩 {date(episode.calvingDate)}</Typography>
            <Typography variant="body2">初回の授精・移植 {date(episode.firstServiceDate)} {episode.firstServiceMethod === 'et' ? 'ET移植' : episode.firstServiceMethod === 'ai' ? '人工授精' : ''} ／ {days(episode.firstServiceDays)}</Typography>
            <Typography variant="body2">受胎成立 {episode.conceptionDate ? date(episode.conceptionDate) : '未確認・日付要確認'} {episode.conceptionMethod} ／ 空胎日数 {days(episode.daysOpen)}</Typography>
            {episode.elapsedUnconfirmedDays !== null && <Typography variant="body2" color="text.secondary">受胎未確認の経過：分娩から{episode.elapsedUnconfirmedDays}日（空胎日数の平均には含めません）</Typography>}
          </Box>)}
          <Divider />
        </>}
        <Typography component="h3" fontWeight={800}>全期間の分娩履歴</Typography>
        {!selectedRow.calvings.length && <Typography color="text.secondary">分娩日の記録がありません。</Typography>}
        {selectedRow.calvings.map(event => <Box key={event.date} sx={{ borderBottom: '1px solid', borderColor: 'divider', pb: 1 }}>
          <Typography fontWeight={700}>{date(event.date)} ／ {days(event.days)}</Typography>
          <Typography variant="body2" color="text.secondary">{event.previous ? `前回 ${date(event.previous)} からの日数` : event.days !== null ? '取込履歴に記載された分娩間隔' : '前回の分娩日がないため間隔は未計算'} ／ {event.source}</Typography>
        </Box>)}
        {scope === 'offspring' && selectedMetrics && selectedMarket && <Box sx={{ bgcolor: 'action.hover', p: 2, borderRadius: 2 }}><Stack spacing={1}>
          <Typography component="h3" fontWeight={800}>当日の市場相場との比較</Typography>
          <MarketSummaryText summary={selectedMarket} count={selectedMetrics.saleCount} />
          {selectedMarket.count > 0 && <Typography variant="body2">同性別相場との差額合計：{marketDifference(selectedMarket, true)}</Typography>}
          {selectedMarket.overall.count > 0 && <Typography variant="body2">市場全体相場との差額合計（参考）：{marketDifference(selectedMarket.overall, true)}</Typography>}
        </Stack></Box>}
        {scope === 'offspring' && selectedMetrics && <>
          <Divider /><Typography component="h3" fontWeight={800}>性別別の産子・販売成績</Typography>
          <Stack spacing={1}>
          {(['雄', '去勢', '雌', '不明'] as const).filter(group => !activeSex || activeSex === group).map(group => {
            const children = selectedRow.offspring.filter(child => offspringComparisonSex(child) === group);
            if (!children.length) return null;
            const m = summarizeOffspringSales(children);
            return <Box key={group} sx={{ p: 1.5, border: '1px solid', borderColor: 'divider', borderRadius: 2 }}>
              <Typography fontWeight={800}>{group} ／ 販売実績 {m.saleCount}頭・件</Typography>
              <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2,minmax(0,1fr))', sm: 'repeat(3,minmax(0,1fr))' }, gap: 1.5, mt: 1 }}>
                <Metric label="平均販売価格" value={yen(m.averagePrice)} note={`${m.priceCount}頭・件`} />
                <Metric label="販売金額合計（記録分）" value={yen(m.totalPrice)} note={`${m.priceCount}頭・件`} />
                <Metric label="平均体重" value={kg(m.averageWeight)} note={`${m.weightCount}頭`} />
                <Metric label="平均出荷・販売日齢" value={days(m.averageShippingAge)} note={`${m.shippingCount}頭`} />
                <Metric label="平均販売日基準DG" value={dg(m.averageDg)} note={`${m.dgCount}頭`} />
              </Box>
            </Box>;
          })}
          </Stack>
        </>}
        <Divider /><Typography component="h3" fontWeight={800}>過去の産子・出荷販売</Typography>
        <Typography variant="body2" color="text.secondary">{activeBasis === 'birth' ? '分娩した母牛（代理母を含む）' : '血統上の母牛（ET供卵母）'}で集計 ／ 性別：{activeSex || 'すべて'}。ETの母牛区分は「産子・出荷・販売成績」で切り替えられます。</Typography>
        {!selectedRow.offspring.length && <Typography color="text.secondary">照合できる産子の記録がありません。</Typography>}
        {selectedRow.offspring.map(child => <Box key={child.key} sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 2, p: 1.5 }}>
          <Stack direction="row" spacing={1} flexWrap="wrap"><Typography fontWeight={800} sx={{ overflowWrap: 'anywhere' }}>{child.name && child.name !== '耳標未装着' ? child.name : '子牛（名号未登録）'}</Typography>{child.et && <Chip label="ET" size="small" />}</Stack>
          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>耳標 {child.number.startsWith('TEMP-') ? '未装着' : child.number || '記録なし'} ／ {child.sources.join('・')}</Typography>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2,minmax(0,1fr))', sm: 'repeat(3,minmax(0,1fr))' }, gap: 1.5, mt: 1.5 }}>
            <Metric label="生年月日" value={date(child.birthday)} /><Metric label="性別" value={child.sex || '記録なし'} /><Metric label="父牛" value={child.sire || '記録なし'} />
            <Metric label="出荷日" value={date(child.shippingDate)} /><Metric label="出荷・販売日齢" value={days(child.shippingAge)} note={child.shippingAge === null ? undefined : child.shippingAgeBasis === 'sale' ? '販売日基準（出荷日未入力）' : '実出荷日基準'} /><Metric label="販売日" value={date(child.saleDate)} />
            <Metric label="販売価格" value={child.saleConflict ? '要確認・集計除外' : yen(child.price)} /><Metric label="出荷・販売体重" value={kg(child.weight)} />
            {scope === 'offspring' && <><Metric label="市場名" value={child.marketName || '記録なし'} /><Metric label="販売時の性別" value={child.saleSex || '記録なし'} /><Metric label="出生体重" value={kg(child.birthWeight ?? null)} /><Metric label="販売日基準DG" value={dg(offspringSaleDg(child))} /></>}
          </Box>
          {scope === 'offspring' && marketSnapshot && <Box sx={{ mt: 1.5, p: 1, bgcolor: 'action.hover', borderRadius: 1 }}>
            <MarketSaleDetail comparison={marketEligible.has(child.key) ? compareMarketSale(child, sharedComparison.references) : { status: 'missing-sale' }} />
          </Box>}
          {child.et && <Typography variant="body2" sx={{ mt: 1 }}>分娩母：{analysis.mothers.find(m => m.key === child.birthMother)?.name || '台帳照合なし'} ／ 血統上の母：{analysis.mothers.find(m => m.key === child.geneticMother)?.name || '台帳照合なし'}</Typography>}
        </Box>)}
      </Stack></CardContent></Card>}
      {scope === 'offspring' && <Accordion disableGutters><AccordionSummary expandIcon={<ExpandMoreIcon />}><Typography fontWeight={700}>産子・販売の集計方法</Typography></AccordionSummary><AccordionDetails><Stack spacing={1}>
        <Typography variant="body2">出荷・販売日齢＝実出荷日−生年月日（生まれた日は0日）。実出荷日が未入力の販売済み子牛のみ、販売日−生年月日で計算します。出荷予定日や不正な実出荷日は使用せず、実出荷日の記録は変更しません。価格は販売済みの販売額と取込産子履歴の記載額を使用し、同じ産子の販売記録があれば販売記録を優先します。未入力は0円にしません。</Typography>
        <Typography variant="body2">上部の台帳実績は実販売日のある記録、母牛ごとの参考成績は実販売日または取込販売価格を確認できる産子です。母牛が照合できない販売記録は農場全体の成績に含め、母牛別には割り当てません。販売金額合計は金額の記録がある分だけを合計します。出荷・販売体重の記録を平均し、DGは実販売日までの日数と記録された出生体重・販売体重から計算します。必要な記録がない場合は推測しません。性別は販売時の記録を優先し、雌と雄・去勢が矛盾する場合は不明に分類します。</Typography>
        <Typography variant="body2">価格は記録された金額の単純比較です。税込・税抜、市場、販売時期、性別などの条件を揃えて確認してください。経費控除後の利益とは異なります。</Typography>
      </Stack></AccordionDetails></Accordion>}
      {(scope === 'offspring' || scope === 'efficiency') && warningIssues.length > 0 && <Accordion disableGutters><AccordionSummary expandIcon={<ExpandMoreIcon />}><Typography fontWeight={700}>確認が必要な記録（{warningIssues.length}項目）</Typography></AccordionSummary><AccordionDetails><Stack spacing={1}>
        {warningIssues.map(issue => <Alert key={issue} severity="warning">{issue}</Alert>)}
      </Stack></AccordionDetails></Accordion>}
    </>}
  </Stack>;
}
