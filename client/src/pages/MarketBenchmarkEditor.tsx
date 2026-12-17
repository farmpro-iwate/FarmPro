import { useState } from 'react';
import { Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, Checkbox, FormControlLabel,
  MenuItem, Stack, TextField, Typography } from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { validateMarketBenchmarkInput, type MarketBenchmark, type MarketBenchmarkInput, type MarketGroup, type MarketTaxBasis } from '../utils/marketComparison';

type Props = { groups: MarketGroup[]; references: MarketBenchmark[]; onSave: (input: MarketBenchmarkInput, revision: number | null) => Promise<void> };

function ReferenceForm({ group, existing, onSave }: { group: MarketGroup; existing?: MarketBenchmark; onSave: Props['onSave'] }) {
  const [average, setAverage] = useState(existing?.averageYen?.toString() || '');
  const [overall, setOverall] = useState(existing?.overallAverageYen?.toString() || '');
  const [tax, setTax] = useState<MarketTaxBasis | ''>(existing?.taxBasis || '');
  const [source, setSource] = useState(existing?.source || '');
  const [selected, setSelected] = useState(() => group.sales.filter(s => existing?.confirmedSaleKeys.includes(s.fingerprint)).map(s => s.fingerprint));
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const amount = (value: string) => value.trim() === '' ? null : /^\d+$/.test(value.trim()) ? Number(value) : NaN;
  const input = { market: group.market, date: group.date, sex: group.sex, averageYen: amount(average),
    overallAverageYen: amount(overall), taxBasis: tax, source: source.trim(),
    confirmedSaleKeys: selected.filter(k => group.sales.some(s => s.fingerprint === k)) };
  const valid = validateMarketBenchmarkInput(input) && (!input.confirmedSaleKeys.length || confirmed);
  const save = async () => {
    if (busy || !valid || !validateMarketBenchmarkInput(input)) return;
    setBusy(true); setMessage('');
    try { await onSave(input, existing?.revision ?? null); }
    catch (error) { setMessage(error instanceof Error ? error.message : '市場平均を保存できませんでした。'); }
    finally { setBusy(false); }
  };
  return <Stack spacing={1.5}>
    <Alert severity="info">公表資料など利用可能な情報から、販売日・市場名・性別が一致する平均価格を入力してください。どちらか一方だけでも登録できます。</Alert>
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
      <TextField fullWidth label={group.sex + 'の平均価格（円）'} value={average} disabled={busy} inputProps={{ inputMode: 'numeric' }} onChange={e => { setAverage(e.target.value); setConfirmed(false); }} />
      <TextField fullWidth label="市場全体の平均価格（円）" value={overall} disabled={busy} inputProps={{ inputMode: 'numeric' }} onChange={e => { setOverall(e.target.value); setConfirmed(false); }} />
    </Stack>
    <TextField select fullWidth label="平均価格の税区分" value={tax} disabled={busy} onChange={e => { setTax(e.target.value as MarketTaxBasis); setConfirmed(false); }}>
      <MenuItem value="" disabled>選択してください</MenuItem><MenuItem value="税込">税込</MenuItem><MenuItem value="税抜">税抜</MenuItem>
    </TextField>
    <TextField fullWidth label="出典（資料名など）" value={source} disabled={busy} inputProps={{ maxLength: 200 }} onChange={e => { setSource(e.target.value); setConfirmed(false); }} />
    <Typography fontWeight={800}>同じ税区分で比較できる販売記録</Typography>
    <Typography variant="body2" color="text.secondary">販売価格の税区分は自動判定しません。資料と同じ税込・税抜であることを確認した子牛だけを選択してください。</Typography>
    <Stack spacing={0.5}>{group.sales.map(s => <FormControlLabel key={s.fingerprint} disabled={busy}
      control={<Checkbox checked={selected.includes(s.fingerprint)} onChange={(_, checked) => { setSelected(old => checked ? [...old, s.fingerprint] : old.filter(k => k !== s.fingerprint)); setConfirmed(false); }} />}
      label={(s.child.name && s.child.name !== '耳標未装着' ? s.child.name : '子牛') + ' ／ 耳標 ' + (s.child.number.startsWith('TEMP-') ? '未装着' : s.child.number) + ' ／ ' + s.price.toLocaleString('ja-JP') + '円'} />)}</Stack>
    <FormControlLabel disabled={busy || !input.confirmedSaleKeys.length} control={<Checkbox checked={confirmed} onChange={(_, checked) => setConfirmed(checked)} />}
      label="選択した販売価格と市場平均価格が同じ税区分であることを確認しました" />
    {!input.confirmedSaleKeys.length && <Typography variant="caption" color="text.secondary">販売記録を選択しない場合は平均価格のみ保存され、比較には使用しません。</Typography>}
    {message && <Alert severity="error">{message}</Alert>}
    <Button variant="contained" disabled={busy || !valid} onClick={() => void save()} sx={{ minHeight: 48 }}>{busy ? '保存中…' : '市場平均を保存'}</Button>
  </Stack>;
}

export function MarketBenchmarkEditor({ groups, references, onSave }: Props) {
  const [selectedGroup, setSelectedGroup] = useState('');
  const group = groups.find(g => g.id === selectedGroup) || groups[0];
  const existing = references.find(r => r.id === group?.id);
  return <Accordion disableGutters><AccordionSummary expandIcon={<ExpandMoreIcon />}><Typography fontWeight={800}>市場平均価格を登録・修正</Typography></AccordionSummary>
    <AccordionDetails><Stack spacing={2}>
      {!group ? <Alert severity="info">販売済みで、実販売日・市場名・販売時の性別・販売価格・生年月日が揃う子牛の記録が必要です。</Alert> : <>
        <TextField select fullWidth label="販売日・市場・性別" value={group.id} onChange={e => setSelectedGroup(e.target.value)}>
          {groups.map(g => <MenuItem key={g.id} value={g.id}><Box sx={{ whiteSpace: 'normal' }}>{g.date} ／ {g.market} ／ {g.sex}（{g.sales.length}頭）{references.some(r => r.id === g.id) ? '・登録済み' : ''}</Box></MenuItem>)}
        </TextField>
        <ReferenceForm key={group.id + ':' + (existing?.farmId || '') + ':' + (existing?.revision || 0)} group={group} existing={existing} onSave={onSave} />
      </>}
    </Stack></AccordionDetails>
  </Accordion>;
}
