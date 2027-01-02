import { useEffect, useMemo, useRef, useState } from 'react';
import { Link as RouterLink, useSearchParams } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Grid,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import {
  commitStocktake, prepareStocktakeCommit, stocktakeLedgerVersion, StocktakeRecheckRequired, assertStocktakeLedgerReady,
  getFeedInventoryList,
  type FeedInventoryInput,
  type FeedInventoryRecord,
} from '../services/feedInventoryApi';
import {
  feedCostQuantity,
  type FeedAllocationTargetType,
} from '../services/feedCostAllocation';
import { buildFeedCostingSnapshot } from '../services/feedCostingSnapshot';
import { getStocktakeIndividuals, selectStocktakeIndividuals, stocktakeAnimalTag, type StocktakeIndividual, type StocktakeIndividualAmounts } from '../services/feedStocktakeIndividuals';

import { QrCameraCapture } from '../components/QrCameraCapture';
import { useFeedQrAccess } from '../services/useFeedQrAccess';
import { resolveFeedQr, revalidateFeedQr, type FeedQrSelection } from '../services/feedQrApi';
import { getAuthToken, getStoredAuthUser } from '../services/authClient';

type GroupTarget = Exclude<FeedAllocationTargetType, 'farm' | 'individual'>;

export type FeedOption = {
  key: string;
  feedName: string;
  costUnit: string;
};

export type MonthSummary = {
  opening: number;
  inbound: number;
  recordedOutbound: number;
  adjustments: number;
  expectedBeforeStocktake: number;
  stocktakeUsage: number;
  totalMonthlyUsage: number;
};

const groupOptions: Array<{ value: GroupTarget; label: string }> = [
  { value: 'calfGroup', label: '子牛群' },
  { value: 'growingCattleGroup', label: '育成牛群' },
  { value: 'breedingCattleGroup', label: '繁殖牛群' },
];

function numberValue(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function previousMonthValue() {
  const date = new Date();
  date.setDate(1);
  date.setMonth(date.getMonth() - 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

export function monthRange(month: string) {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return { start: '', end: '' };

  const year = Number(match[1]);
  const monthNumber = Number(match[2]);
  const lastDay = new Date(year, monthNumber, 0).getDate();

  return {
    start: `${year}-${String(monthNumber).padStart(2, '0')}-01`,
    end: `${year}-${String(monthNumber).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
  };
}

function formatQuantity(value: number, unit: string) {
  return `${value.toLocaleString('ja-JP', { maximumFractionDigits: 3 })}${unit}`;
}

function normalizedQuantity(row: FeedInventoryRecord) {
  return feedCostQuantity({
    quantity: row.quantity,
    unit: row.unit,
    bagWeightKg: row.bagWeightKg,
    totalWeightKg: row.totalWeightKg,
  });
}

function signedInventoryDelta(row: FeedInventoryRecord, costUnit: string) {
  const normalized = normalizedQuantity(row);
  if (normalized.costUnit !== costUnit) return 0;
  if (row.transactionType === '入庫') return normalized.quantity;
  if (row.transactionType === '出庫') return -normalized.quantity;
  if (row.transactionType === '調整') return normalized.quantity;
  return 0;
}

function makeFeedOptions(rows: FeedInventoryRecord[]): FeedOption[] {
  const map = new Map<string, FeedOption>();

  for (const row of rows) {
    const feedName = row.feedName.trim();
    if (!feedName) continue;
    const normalized = normalizedQuantity(row);
    const costUnit = normalized.costUnit || row.unit || 'その他';
    const key = `${feedName}\u0000${costUnit}`;
    if (!map.has(key)) map.set(key, { key, feedName, costUnit });
  }

  return Array.from(map.values()).sort((a, b) => {
    const name = a.feedName.localeCompare(b.feedName, 'ja');
    return name !== 0 ? name : a.costUnit.localeCompare(b.costUnit, 'ja');
  });
}

export function summarizeMonth(
  rows: FeedInventoryRecord[],
  option: FeedOption | undefined,
  month: string,
  physicalInventory: string,
): MonthSummary | null {
  if (!option || !month || physicalInventory.trim() === '') return null;

  const actual = Number(physicalInventory);
  if (!Number.isFinite(actual) || actual < 0) return null;

  const { start, end } = monthRange(month);
  if (!start || !end) return null;

  let opening = 0;
  let inbound = 0;
  let recordedOutbound = 0;
  let adjustments = 0;

  for (const row of rows) {
    if (row.feedName.trim() !== option.feedName) continue;

    const normalized = normalizedQuantity(row);
    if (normalized.costUnit !== option.costUnit) continue;

    if (row.transactionDate < start) {
      opening += signedInventoryDelta(row, option.costUnit);
      continue;
    }

    if (row.transactionDate > end) continue;

    if (row.transactionType === '入庫') inbound += normalized.quantity;
    if (row.transactionType === '出庫') recordedOutbound += normalized.quantity;
    if (row.transactionType === '調整') adjustments += normalized.quantity;
  }

  const expectedBeforeStocktake = opening + inbound - recordedOutbound + adjustments;
  const stocktakeUsage = expectedBeforeStocktake - actual;
  const totalMonthlyUsage = recordedOutbound + Math.max(0, stocktakeUsage);

  return {
    opening,
    inbound,
    recordedOutbound,
    adjustments,
    expectedBeforeStocktake,
    stocktakeUsage,
    totalMonthlyUsage,
  };
}

export function classifyStocktakeDifference(difference: number, usage: string) {
  if (usage.trim() === '') return null;
  const amount=Number(usage);
  if (!Number.isFinite(amount) || amount<0 || amount>Math.max(0,difference)+0.001) return null;
  return {usage:amount, variance:difference-amount};
}

export function FeedInventoryStocktakePage() {
  const [searchParams] = useSearchParams();
  const cardRequested = searchParams.get('source') === 'inventory-card';
  const cardFeedName = searchParams.get('feedName')?.trim() || '';
  const cardUnit = searchParams.get('unit') || '';
  const cardKey = cardFeedName && ['kg','ロール','束','個'].includes(cardUnit)
    ? `${cardFeedName}\u0000${cardUnit}` : '';
  // Keep the old QR workflow available only for explicit legacy support links.
  const qrAccess=useFeedQrAccess();
  const legacyQr = !cardRequested && searchParams.get('legacyQr') === '1' && qrAccess.available;
  const [qrMode,setQrMode]=useState(false);
  const [qrSelection,setQrSelection]=useState<FeedQrSelection|null>(null);
  const [previousToken,setPreviousToken]=useState<string>();
  const [reading,setReading]=useState(false);
  const readingRef=useRef(false);
  const savingRef=useRef(false);
  const batchRef=useRef<ReturnType<typeof prepareStocktakeCommit>|null>(null);
  const [retryBatch,setRetryBatch]=useState(false);
  const [usage,setUsage]=useState('');
  const [confirmed,setConfirmed]=useState<string[]>([]);
  const [receiveError,setReceiveError]=useState('');
  const [owner]=useState(()=>({user:getStoredAuthUser(),token:getAuthToken()}));
  function requireOwner() {
    const current=getStoredAuthUser();
    if(current?.id!==owner.user?.id || current?.farmId!==owner.user?.farmId || current?.plan!==owner.user?.plan || getAuthToken()!==owner.token)
      throw new Error('ログイン先が変わりました。画面を開き直してください。');
  }
  const [rows, setRows] = useState<FeedInventoryRecord[]>([]);
  const [month, setMonth] = useState(previousMonthValue());
  const [feedKey, setFeedKey] = useState(() => cardRequested ? cardKey : '');
  const [physicalInventory, setPhysicalInventory] = useState('');
  const [groupQuantities, setGroupQuantities] = useState<Record<GroupTarget, string>>({
    calfGroup: '',
    growingCattleGroup: '',
    breedingCattleGroup: '',
  });
  const [individualMode,setIndividualMode]=useState(false);
  const [individualOptions,setIndividualOptions]=useState<StocktakeIndividual[]>([]);
  const [individualAmounts,setIndividualAmounts]=useState<StocktakeIndividualAmounts>({});
  const [individualLoading,setIndividualLoading]=useState(false);
  const [individualError,setIndividualError]=useState('');
  const [individualKey,setIndividualKey]=useState('');
  useEffect(()=>{
    if(!individualMode) return;
    let cancelled=false;
    setIndividualOptions([]);setIndividualLoading(true);setIndividualError('');
    getStocktakeIndividuals(monthRange(month).end).then(options=>{
      requireOwner();if(!cancelled)setIndividualOptions(options);
    }).catch(err=>{if(!cancelled)setIndividualError(err instanceof Error?err.message:'個体情報を取得できません。');})
      .finally(()=>{if(!cancelled)setIndividualLoading(false);});
    return ()=>{cancelled=true;};
  },[individualMode,month]);
  function resetIndividuals(){setIndividualAmounts({});setIndividualKey('');}
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  async function load() {
    setLoading(true);
    setError('');
    try {
      let incomplete='';
      const data = await getFeedInventoryList(message=>{incomplete=message;});
      requireOwner();
      setRows(data); setReceiveError(incomplete);
    } catch (err) {
      setError(err instanceof Error ? err.message : '飼料在庫記録を取得できませんでした。');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const options = useMemo(() => makeFeedOptions(rows), [rows]);
  const selected = options.find((item) => item.key === (cardRequested ? cardKey : feedKey));
  const summary = useMemo(
    () => summarizeMonth(rows, selected, month, physicalInventory),
    [rows, selected, month, physicalInventory],
  );

  const groupTotal = useMemo(
    () => groupOptions.reduce((sum, item) => sum + numberValue(groupQuantities[item.value]), 0),
    [groupQuantities],
  );

  const individualTotal=Object.values(individualAmounts).reduce((sum,amount)=>sum+numberValue(amount),0);
  let validIndividuals=true;
  try { selectStocktakeIndividuals(individualOptions,individualAmounts); } catch { validIndividuals=false; }
  const allocationTotal=groupTotal+individualTotal;
  const classification=summary ? classifyStocktakeDifference(summary.stocktakeUsage,summary.stocktakeUsage<=0.001?'0':usage):null;
  const usageToAllocate = classification?.usage ?? 0;
  const varianceResolved=!!classification && Math.abs(classification.variance)<=0.001;
  const validGroups=groupOptions.every(g=>groupQuantities[g.value].trim()==='' || (Number.isFinite(Number(groupQuantities[g.value])) && Number(groupQuantities[g.value])>=0));
  const ledger=useMemo(()=>summarizeMonth(rows,selected,month,'0'),[rows,selected,month]);
  const locked=saving || retryBatch || reading;
  const availableOptions=cardRequested ? options.filter(o=>o.key===cardKey) : qrSelection ? options.filter(o=>o.feedName===qrSelection.feed.name) : options;
  function resetEntry() {
    setPhysicalInventory(''); setUsage(''); resetIndividuals();
    setGroupQuantities({calfGroup:'',growingCattleGroup:'',breedingCattleGroup:''});
  }
  async function scanStocktake(token:string) {
    if(readingRef.current || savingRef.current || retryBatch) return;
    readingRef.current=true; setReading(true);setError('');setSuccess('');
    try {
      const selection=await resolveFeedQr(token); requireOwner();
      let incomplete='';
      const fresh=await getFeedInventoryList(message=>{incomplete=message;}); requireOwner();
      if(incomplete) throw new Error(incomplete);
      const matches=makeFeedOptions(fresh).filter(o=>o.feedName===selection.feed.name);
      if(!matches.length) throw new Error('帳簿在庫の記録がありません。ゼロ在庫として扱いません。');
      setRows(fresh);setReceiveError('');setQrSelection(selection);setFeedKey(matches.length===1?matches[0].key:'');resetEntry();
    } catch(err){setError(err instanceof Error?err.message:'QRを確認できません。');}
    finally{readingRef.current=false;setReading(false);}
  }
  function finishEntry() {
    if(selected) setConfirmed(current=>Array.from(new Set([...current,selected.key])));
    resetEntry();
    if(qrSelection){setPreviousToken(qrSelection.qrToken);setQrSelection(null);setFeedKey('');}
  }
  const allocationMatches = Math.abs(allocationTotal - usageToAllocate) <= 0.001;
  const { end: monthEnd } = monthRange(month);

  function updateGroup(target: GroupTarget, value: string) {
    setGroupQuantities((current) => ({ ...current, [target]: value }));
    setError('');
    setSuccess('');
  }

  async function confirmStocktake() {
    if (savingRef.current || readingRef.current) return;
    if (!selected || (cardRequested && selected.key !== cardKey) || !summary || !monthEnd || receiveError) {
      setError('棚卸する月・飼料・月末実在庫を入力してください。');
      return;
    }

    if (!varianceResolved || !validGroups || !validIndividuals || (individualMode && (individualLoading || !!individualError))) {
      setError('未記録使用量と実際の在庫差異を分け、残る差異は既存の在庫調整で確認してください。');
      return;
    }

    if (usageToAllocate <= 0.001) {
      savingRef.current=true;setSaving(true);
      try {
        if(qrSelection) await revalidateFeedQr(qrSelection);
        let incomplete='';
        const fresh=await getFeedInventoryList(message=>{incomplete=message;});requireOwner();
        if(incomplete || JSON.stringify(stocktakeLedgerVersion(fresh,selected.feedName,monthEnd))!==JSON.stringify(stocktakeLedgerVersion(rows,selected.feedName,monthEnd))) throw new Error('帳簿が変更されました。再確認してください。');
        assertStocktakeLedgerReady(fresh,selected.feedName,monthEnd);
        setSuccess('月末実在庫と帳簿在庫は一致しています。');finishEntry();
      }catch(err){setError(err instanceof Error?err.message:'帳簿を確認できません。');}
      finally{savingRef.current=false;setSaving(false);}
      return;
    }

    if (!allocationMatches) {
      setError(`牛群別・個体別の合計を棚卸で確定する使用量 ${formatQuantity(usageToAllocate, selected.costUnit)} に合わせてください。`);
      return;
    }

    const targets = groupOptions
      .map((item) => ({ ...item, quantity: numberValue(groupQuantities[item.value]) }))
      .filter((item) => item.quantity > 0);

    if (targets.length === 0 && individualTotal <= 0) {
      setError('使用した牛群または個体の数量を入力してください。');
      return;
    }

    savingRef.current=true;setSaving(true);
    setError('');
    setSuccess('');

    try {
      requireOwner();
      if (!batchRef.current) {
      if(qrSelection) await revalidateFeedQr(qrSelection);
      let incomplete='';
      const fresh=await getFeedInventoryList(message=>{incomplete=message;});requireOwner();
      if(incomplete || JSON.stringify(stocktakeLedgerVersion(fresh,selected.feedName,monthEnd))!==JSON.stringify(stocktakeLedgerVersion(rows,selected.feedName,monthEnd))) throw new Error('帳簿が変更されました。画面を開き直して再確認してください。');
      const prepared: FeedInventoryInput[] = [];
      const individuals=selectStocktakeIndividuals(individualOptions,individualAmounts);
      if(individuals.length){
        const freshIndividuals=await getStocktakeIndividuals(monthEnd);requireOwner();
        const rechecked=selectStocktakeIndividuals(freshIndividuals,individualAmounts);
        if(JSON.stringify(individuals)!==JSON.stringify(rechecked))
          throw new Error('個体の情報が変更されました。画面を開き直して確認してください。');
      }
      const excludedTags=new Set(individuals.map(stocktakeAnimalTag));
      const allTargets: Array<{value:GroupTarget|'individual';label:string;quantity:number}>=[...targets];
      if(individuals.length) allTargets.push({value:'individual',label:'個体別',quantity:individualTotal});

      // Validate every selected group before writing anything. This prevents a partial
      // stocktake when one group has no eligible cattle to allocate the usage to.
      for (const target of allTargets) {
        const input: FeedInventoryInput = {
          transactionDate: monthEnd,
          feedName: selected.feedName,
          transactionType: '出庫',
          quantity: String(target.quantity),
          unit: selected.costUnit,
          bagWeightKg: '',
          totalWeightKg: '',
          unitPrice: '',
          totalPrice: '',
          supplier: '',
          taxExcludedPrice: '',
          taxAmount: '',
          memo: `月末棚卸 ${month}｜${target.label}｜月末実在庫 ${formatQuantity(Number(physicalInventory), selected.costUnit)}`,
        };

        const costing = individuals.length
          ? await buildFeedCostingSnapshot(input,target.value,undefined,target.value==='individual'?{individuals}:{excludedTags})
          : await buildFeedCostingSnapshot(input,target.value);
        requireOwner();
        input.costing = costing;
        input.unitPrice = String(costing.averageUnitCost);
        input.totalPrice = String(costing.usedCost);
        prepared.push(input);
      }

      batchRef.current=prepareStocktakeCommit(prepared,fresh,selected.feedName,monthEnd,selected.costUnit,Number(physicalInventory));
      }
      await commitStocktake(batchRef.current,requireOwner);
      batchRef.current=null;setRetryBatch(false);

      await load();
      setSuccess(`${month}の棚卸を確定しました。未記録使用量 ${formatQuantity(usageToAllocate, selected.costUnit)} を${individualTotal>0?'個体別・牛群別':'牛群別'}の飼料使用として記録しました。`);
      finishEntry();
    } catch (err) {
      if (err instanceof StocktakeRecheckRequired) {
        // The server explicitly guarantees this operation wrote nothing.
        // Preserve the entered physical count, but require a new allocation
        // decision against the freshly received ledger.
        batchRef.current=null;setRetryBatch(false);
        setUsage('');resetIndividuals();
        setGroupQuantities({calfGroup:'',growingCattleGroup:'',breedingCattleGroup:''});
        await load();
      } else {
        // Unknown outcomes must retain the operation ID for exact replay.
        setRetryBatch(Boolean(batchRef.current));
      }
      setError(err instanceof Error ? err.message : '棚卸を確定できませんでした。');
    } finally {
      savingRef.current=false;setSaving(false);
    }
  }

  return (
    <Stack spacing={2}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ sm: 'center' }}>
        <Box sx={{ flexGrow: 1 }}>
          <Typography variant="h5" fontWeight={800}>飼料在庫 月末棚卸</Typography>
          <Typography variant="body2" color="text.secondary">{cardRequested ? '選択した飼料の棚卸月と月末実在庫を確認してください。' : '牛群管理の未記録使用量を月末在庫から確定します。'}</Typography>
        </Box>
        <Button component={RouterLink} to="/feed-inventory" variant="outlined">在庫管理へ戻る</Button>
      </Stack>

      <Alert severity="info">
        実際に数えた在庫を入力してください。帳簿との差があれば、使った分とその他の差異を分けて確認します。
      </Alert>

      {receiveError && <Alert severity="warning">{receiveError}</Alert>}
      {cardRequested && !loading && !options.some(o=>o.key===cardKey) && <Alert severity="warning">選択した飼料・単位の帳簿記録を確認できません。在庫管理へ戻って再確認してください。</Alert>}
      {legacyQr && <Button disabled={locked} variant="outlined" onClick={()=>{setQrMode(v=>!v);setQrSelection(null);setFeedKey('');resetEntry();}}>{qrMode?'手動選択に戻る':'QRで棚卸する'}</Button>}
      {qrMode && legacyQr && !qrSelection && <QrCameraCapture disabled={locked||loading} feedOnly autoStart previousToken={previousToken} onScan={scanStocktake}/>}
      {qrSelection && <Alert severity="success">QR照合済み：{qrSelection.feed.name}</Alert>}
      <Typography variant="body2">今回確認済み：{confirmed.length} / {options.length}品目・単位（未確認は変更しません）</Typography>
      {error && <Alert severity="error">{error}</Alert>}
      {success && <Alert severity="success">{success}</Alert>}

      <Card>
        <CardContent>
          <Typography variant="h6" fontWeight={800} sx={{ mb: 1.5 }}>1. 月末実在庫を入力</Typography>
          <Grid container spacing={1.5}>
            <Grid item xs={12} sm={4}>
              <TextField
                label="棚卸月"
                type="month"
                disabled={locked}
                value={month}
                onChange={(e) => {
                  setMonth(e.target.value);setConfirmed([]);resetEntry();
                  setError('');
                  setSuccess('');
                }}
                fullWidth
                InputLabelProps={{ shrink: true }}
              />
            </Grid>
            <Grid item xs={12} sm={4}>
              {cardRequested ? <TextField label="飼料" value={selected ? `${selected.feedName}（${selected.costUnit}）` : ''} disabled fullWidth /> : <TextField
                select
                label="飼料"
                value={feedKey}
                onChange={(e) => {
                  setFeedKey(e.target.value);setUsage('');resetIndividuals();
                  setPhysicalInventory('');
                  setGroupQuantities({ calfGroup: '', growingCattleGroup: '', breedingCattleGroup: '' });
                  setError('');
                  setSuccess('');
                }}
                fullWidth
                disabled={loading || locked || (qrMode && !qrSelection)}
              >
                <MenuItem value="">選択してください</MenuItem>
                {availableOptions.map((item) => (
                  <MenuItem key={item.key} value={item.key}>{item.feedName}（{item.costUnit}）</MenuItem>
                ))}
              </TextField>}
            </Grid>
            <Grid item xs={12} sm={4}>
              <TextField
                label={selected ? `月末実在庫（${selected.costUnit}）` : '月末実在庫'}
                value={physicalInventory}
                onChange={(e) => {
                  setPhysicalInventory(e.target.value);setUsage('');resetIndividuals();setGroupQuantities({calfGroup:'',growingCattleGroup:'',breedingCattleGroup:''});
                  setError('');
                  setSuccess('');
                }}
                type="number"
                inputProps={{ min: 0, step: 'any' }}
                fullWidth
                disabled={!selected || locked}
              />
            </Grid>
          </Grid>
          {ledger && selected && <Typography sx={{mt:1}}>帳簿在庫：{formatQuantity(ledger.expectedBeforeStocktake,selected.costUnit)}</Typography>}
          {qrSelection && <Button disabled={locked} onClick={()=>{setPreviousToken(qrSelection.qrToken);setQrSelection(null);setFeedKey('');resetEntry();}}>未確認のまま次へ</Button>}
        </CardContent>
      </Card>

      {summary && selected && (
        <Card>
          <CardContent>
            <Typography variant="h6" fontWeight={800} sx={{ mb: 1.5 }}>2. 帳簿との差を確認</Typography>
            <Typography fontWeight={900}>帳簿在庫 {formatQuantity(summary.expectedBeforeStocktake,selected.costUnit)} ／ 実在庫 {formatQuantity(Number(physicalInventory),selected.costUnit)}</Typography>
            <Typography fontWeight={800} color={summary.stocktakeUsage < -0.001 ? 'error.main' : 'primary.main'}>差：{formatQuantity(summary.stocktakeUsage,selected.costUnit)}</Typography>
            <details style={{marginTop:8}}>
              <summary style={{cursor:'pointer'}}>計算の内訳を見る</summary>
            <Grid container spacing={1} sx={{mt:0.5}}>
              <Grid item xs={6} md={2.4}>
                <Typography variant="caption" color="text.secondary">月初在庫</Typography>
                <Typography fontWeight={800}>{formatQuantity(summary.opening, selected.costUnit)}</Typography>
              </Grid>
              <Grid item xs={6} md={2.4}>
                <Typography variant="caption" color="text.secondary">当月入庫</Typography>
                <Typography fontWeight={800}>{formatQuantity(summary.inbound, selected.costUnit)}</Typography>
              </Grid>
              <Grid item xs={6} md={2.4}>
                <Typography variant="caption" color="text.secondary">記録済み使用</Typography>
                <Typography fontWeight={800}>{formatQuantity(summary.recordedOutbound, selected.costUnit)}</Typography>
              </Grid>
              <Grid item xs={6} md={2.4}>
                <Typography variant="caption" color="text.secondary">その他調整</Typography>
                <Typography fontWeight={800}>{formatQuantity(summary.adjustments, selected.costUnit)}</Typography>
              </Grid>
              <Grid item xs={12} md={2.4}>
                <Typography variant="caption" color="text.secondary">帳簿－実在庫の差</Typography>
                <Typography fontWeight={900} color={summary.stocktakeUsage < -0.001 ? 'error.main' : 'primary.main'}>
                  {formatQuantity(summary.stocktakeUsage, selected.costUnit)}
                </Typography>
              </Grid>
            </Grid>

            <Box sx={{ mt: 2, p: 1.5, borderRadius: 1.5, bgcolor: 'action.hover' }}>
              <Typography variant="body2" color="text.secondary">
                月初在庫 ＋ 当月入庫 ＋ 調整 － 記録済み使用 － 月末実在庫 ＝ 帳簿－実在庫の差
              </Typography>
              <Typography fontWeight={800} sx={{ mt: 0.5 }}>
                確認した使用量のみ加算：{formatQuantity(summary.recordedOutbound + usageToAllocate, selected.costUnit)}
              </Typography>
            </Box>
            </details>

            {summary.stocktakeUsage>0.001 && <Button type="button" variant="outlined" disabled={locked} sx={{mt:2}} onClick={()=>{setUsage(String(summary.stocktakeUsage));resetIndividuals();setGroupQuantities({calfGroup:'',growingCattleGroup:'',breedingCattleGroup:''});setError('');setSuccess('');}}>差のすべてを使った ({formatQuantity(summary.stocktakeUsage,selected.costUnit)})</Button>}
            {summary.stocktakeUsage>0.001 && <TextField sx={{mt:2}} fullWidth type="number" label={`確認した未記録使用量（${selected.costUnit}）`} value={usage} disabled={locked} inputProps={{min:0,step:'any'}} onChange={e=>{setUsage(e.target.value);resetIndividuals();setGroupQuantities({calfGroup:'',growingCattleGroup:'',breedingCattleGroup:''});setError('');setSuccess('');}} helperText="差のうち実際に使用したと確認できる量を入力してください。"/>}
            {classification && <Typography sx={{mt:1}}>残る在庫差異：{formatQuantity(classification.variance, selected.costUnit)}</Typography>}
            {classification && !varianceResolved && <Alert severity="warning">残る差異は使用量に含めません。在庫調整を確認してから確定してください。</Alert>}
            {summary.stocktakeUsage < -0.001 && (
              <Alert severity="warning" sx={{ mt: 1.5 }}>
                実在庫が帳簿在庫を {formatQuantity(Math.abs(summary.stocktakeUsage), selected.costUnit)} 上回っています。未登録の入庫などを確認してから棚卸を確定してください。
              </Alert>
            )}
          </CardContent>
        </Card>
      )}

      {summary && selected && usageToAllocate > 0.001 && (
        <Card>
          <CardContent>
            <Typography variant="h6" fontWeight={800}>3. 使用した牛群・個体へ分ける</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
              合計が {formatQuantity(usageToAllocate, selected.costUnit)} になるよう入力してください。同じ飼料を複数群で使った場合も分けて記録できます。
            </Typography>

            <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap sx={{mb:1.5}}>
              {groupOptions.map(item=><Button key={item.value} type="button" variant="outlined" disabled={locked}
                onClick={()=>{resetIndividuals();setGroupQuantities({calfGroup:'',growingCattleGroup:'',breedingCattleGroup:'',[item.value]:String(usageToAllocate)});setError('');setSuccess('');}}>すべて{item.label}</Button>)}
            </Stack>
            <Grid container spacing={1.5}>
              {groupOptions.map((item) => (
                <Grid item xs={12} sm={4} key={item.value}>
                  <TextField
                    label={`${item.label}（${selected.costUnit}）`}
                    value={groupQuantities[item.value]}
                    disabled={locked}
                    onChange={(e) => updateGroup(item.value, e.target.value)}
                    type="number"
                    inputProps={{ min: 0, step: 'any' }}
                    fullWidth
                  />
                </Grid>
              ))}
            </Grid>

            <Button sx={{mt:2}} variant="outlined" disabled={locked} onClick={()=>{
              if(individualMode) resetIndividuals();
              setIndividualMode(v=>!v);setError('');setSuccess('');
            }}>{individualMode?'個体別入力を閉じる':'個体別で使用量を記録する'}</Button>
            {individualMode && <Stack spacing={1.5} sx={{mt:1.5}}>
              <Typography variant="body2" color="text.secondary">個体別に入力した牛は、今回の牛群別配賦から除きます。現在在籍し、棚卸月末までに確認できる個体のみ選択できます。</Typography>
              {individualError && <Alert severity="warning">{individualError}</Alert>}
              {individualLoading && <Typography>個体情報を確認中です。</Typography>}
              <TextField select label="使用した個体" value={individualKey} disabled={locked||individualLoading||!!individualError}
                onChange={e=>setIndividualKey(e.target.value)} fullWidth>
                <MenuItem value="">選択してください</MenuItem>
                {individualOptions.filter(a=>!(a.key in individualAmounts)).map(a=>
                  <MenuItem key={a.key} value={a.key}>{a.groupLabel}｜{a.earTag} {a.animalName}</MenuItem>)}
              </TextField>
              <Button disabled={locked||!individualKey||individualKey in individualAmounts} onClick={()=>{
                setIndividualAmounts(current=>({...current,[individualKey]:''}));setIndividualKey('');
              }}>選んだ個体を追加</Button>
              {Object.entries(individualAmounts).map(([key,value])=>{
                const animal=individualOptions.find(a=>a.key===key);
                return <Stack key={key} direction={{xs:'column',sm:'row'}} spacing={1}>
                  <TextField type="number" fullWidth label={`${animal?.earTag||''} ${animal?.animalName||'個体'}（${selected.costUnit}）`}
                    value={value} disabled={locked} inputProps={{min:0,step:0.001}}
                    onChange={e=>setIndividualAmounts(current=>({...current,[key]:e.target.value}))}/>
                  <Button disabled={locked} onClick={()=>setIndividualAmounts(current=>Object.fromEntries(Object.entries(current).filter(([k])=>k!==key)))}>削除</Button>
                </Stack>;
              })}
              <Typography fontWeight={800}>個体別合計：{formatQuantity(individualTotal,selected.costUnit)}</Typography>
            </Stack>}
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ sm: 'center' }} sx={{ mt: 1.5 }}>
              <Typography fontWeight={800} sx={{ flexGrow: 1 }}>
                {individualMode?'牛群別・個体別合計：':'牛群別合計：'}{formatQuantity(allocationTotal, selected.costUnit)}
              </Typography>
              <Typography color={allocationMatches ? 'success.main' : 'text.secondary'} fontWeight={700}>
                {allocationMatches ? '使用量と一致' : `残り ${formatQuantity(usageToAllocate - allocationTotal, selected.costUnit)}`}
              </Typography>
            </Stack>
          </CardContent>
        </Card>
      )}

      <Stack direction="row" spacing={1}>
        <Button
          variant="contained"
          onClick={() => void confirmStocktake()}
          disabled={saving || reading || loading || !!receiveError || !selected || !summary || !varianceResolved || !validGroups || !validIndividuals || (individualMode && (individualLoading || !!individualError)) || (usageToAllocate > 0.001 && !allocationMatches)}
        >
          {saving ? '確定中...' : retryBatch ? '同じ棚卸の確定を再試行' : '棚卸を確定'}
        </Button>
        <Button component={RouterLink} to="/feed-inventory" variant="outlined" disabled={saving}>
          キャンセル
        </Button>
      </Stack>
    </Stack>
  );
}
