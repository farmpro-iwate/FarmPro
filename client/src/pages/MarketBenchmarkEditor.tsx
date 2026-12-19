import { useRef, useState } from 'react';
import { Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, Checkbox, FormControlLabel,
  MenuItem, Stack, TextField, Typography } from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { validateMarketBenchmarkInput, type MarketBenchmark, type MarketBenchmarkInput, type MarketGroup, type MarketTaxBasis } from '../utils/marketComparison';

type Props = { groups: MarketGroup[]; references: MarketBenchmark[]; onSave: (input: MarketBenchmarkInput, revision: number | null) => Promise<void> };

function ReferenceForm({ group, existing, busy, onSave }: { group: MarketGroup; existing?: MarketBenchmark; busy: boolean; onSave: Props['onSave'] }) {
  const [average, setAverage] = useState(existing?.averageYen?.toString() || '');
  const [overall, setOverall] = useState(existing?.overallAverageYen?.toString() || '');
  const [averageWeight, setAverageWeight] = useState(existing?.averageWeightKg?.toString() || '');
  const [overallWeight, setOverallWeight] = useState(existing?.overallAverageWeightKg?.toString() || '');
  const [tax, setTax] = useState<MarketTaxBasis | ''>(existing?.taxBasis || '');
  const [selected, setSelected] = useState(() => group.sales.filter(s => existing?.confirmedSaleKeys.includes(s.fingerprint)).map(s => s.fingerprint));
  const [confirmed, setConfirmed] = useState(Boolean(existing?.confirmedSaleKeys.length));
  const amount = (value: string) => value.trim() === '' ? null : /^\d+$/.test(value.trim()) ? Number(value) : NaN;
  const weight = (value: string) => value.trim() === '' ? null : /^\d+(\.\d+)?$/.test(value.trim()) ? Number(value) : NaN;
  const hasPrice = average.trim() !== '' || overall.trim() !== '';
  const input = { market: group.market, date: group.date, sex: group.sex, averageYen: amount(average),
    overallAverageYen: amount(overall), taxBasis: hasPrice ? tax || null : null,
    averageWeightKg: weight(averageWeight), overallAverageWeightKg: weight(overallWeight),
    confirmedSaleKeys: hasPrice ? selected.filter(k => group.sales.some(s => s.fingerprint === k)) : [] };
  const valid = validateMarketBenchmarkInput(input) && (!input.confirmedSaleKeys.length || confirmed);
  const amountValid = (value: number | null) => value === null || (Number.isSafeInteger(value) && value > 0);
  const weightValid = (value: number | null) => value === null || (Number.isFinite(value) && value > 0);
  const reason = !amountValid(input.averageYen) || !amountValid(input.overallAverageYen)
    ? '平均価格は1円以上の整数で入力してください。'
    : !weightValid(input.averageWeightKg) || !weightValid(input.overallAverageWeightKg) ? '平均体重は0kgより大きい数値で入力してください。'
    : !hasPrice && input.averageWeightKg === null && input.overallAverageWeightKg === null ? '平均価格または平均体重を少なくとも一つ入力してください。'
    : hasPrice && !tax ? '平均価格の税区分を選択してください。'
    : input.confirmedSaleKeys.length && !confirmed ? '選択した販売価格と市場平均の税区分が同じことを確認してください。'
    : !valid ? '市場平均の入力内容を確認してください。' : '';
  const save = async () => {
    if (busy || !valid || !validateMarketBenchmarkInput(input)) return;
    await onSave(input, existing?.revision ?? null);
  };
  return <Stack spacing={1.5}>
    <Alert severity="info">公表資料など利用可能な情報から、販売日・市場名・性別が一致する平均価格・平均体重を入力してください。体重だけでも登録できます。</Alert>
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
      <TextField fullWidth label={group.sex + 'の平均価格（円）'} value={average} disabled={busy} inputProps={{ inputMode: 'numeric' }} onChange={e => { setAverage(e.target.value); setConfirmed(false); }} />
      <TextField fullWidth label="市場全体の平均価格（円）" value={overall} disabled={busy} inputProps={{ inputMode: 'numeric' }} onChange={e => { setOverall(e.target.value); setConfirmed(false); }} />
    </Stack>
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
      <TextField fullWidth label={group.sex + 'の平均体重（kg）'} value={averageWeight} disabled={busy} inputProps={{ inputMode: 'decimal' }} onChange={e => setAverageWeight(e.target.value)} />
      <TextField fullWidth label="市場全体の平均体重（kg）" value={overallWeight} disabled={busy} inputProps={{ inputMode: 'decimal' }} onChange={e => setOverallWeight(e.target.value)} />
    </Stack>
    {hasPrice && <>
    <TextField select fullWidth label="平均価格の税区分" value={tax} disabled={busy} onChange={e => { setTax(e.target.value as MarketTaxBasis); setConfirmed(false); }}>
      <MenuItem value="" disabled>選択してください</MenuItem><MenuItem value="税込">税込</MenuItem><MenuItem value="税抜">税抜</MenuItem>
    </TextField>
    <Typography fontWeight={800}>同じ税区分で比較できる販売記録</Typography>
    <Typography variant="body2" color="text.secondary">販売価格の税区分は自動判定しません。資料と同じ税込・税抜であることを確認した子牛だけを選択してください。</Typography>
    <Stack spacing={0.5}>{group.sales.map(s => <FormControlLabel key={s.fingerprint} disabled={busy}
      control={<Checkbox checked={selected.includes(s.fingerprint)} onChange={(_, checked) => { setSelected(old => checked ? [...old, s.fingerprint] : old.filter(k => k !== s.fingerprint)); setConfirmed(false); }} />}
      label={(s.child.name && s.child.name !== '耳標未装着' ? s.child.name : '子牛') + ' ／ 耳標 ' + (s.child.number.startsWith('TEMP-') ? '未装着' : s.child.number) + ' ／ ' + s.price.toLocaleString('ja-JP') + '円'} />)}</Stack>
    <FormControlLabel disabled={busy || !input.confirmedSaleKeys.length} control={<Checkbox checked={confirmed} onChange={(_, checked) => setConfirmed(checked)} />}
      label="選択した販売価格と市場平均価格が同じ税区分であることを確認しました" />
    {!input.confirmedSaleKeys.length && <Typography variant="caption" color="text.secondary">販売記録を選択しない場合は価格比較には使用しません。体重は税区分の確認なしで比較します。</Typography>}
    </>}
    {!busy && reason && <Typography variant="body2" color="text.secondary">{reason}</Typography>}
    <Button variant="contained" disabled={busy || !valid} onClick={() => void save()} sx={{ minHeight: 48 }}>{busy ? '保存中…' : '市場平均を保存'}</Button>
  </Stack>;
}

export function MarketBenchmarkEditor({ groups, references, onSave }: Props) {
  const [selectedGroup, setSelectedGroup] = useState('');
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ severity: 'success' | 'error'; text: string } | null>(null);
  const save: Props['onSave'] = async (input, revision) => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true); setFeedback(null);
    try {
      await onSave(input, revision);
      setFeedback({ severity: 'success', text: '市場平均を保存しました。比較結果を更新しました。' });
    } catch (error) {
      const reason = error instanceof Error && error.message ? error.message : 'もう一度お試しください。';
      setFeedback({ severity: 'error', text: '市場平均を保存できませんでした。' + reason });
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  const group = groups.find(g => g.id === selectedGroup) || groups[0];
  const existing = references.find(r => r.id === group?.id);
  return <Accordion disableGutters><AccordionSummary expandIcon={<ExpandMoreIcon />}><Typography fontWeight={800}>市場平均価格・体重を登録・修正</Typography></AccordionSummary>
    <AccordionDetails><Stack spacing={2}>
      {!group ? <Alert severity="info">販売済みで、実販売日・市場名・販売時の性別・販売価格・生年月日が揃う子牛の記録が必要です。</Alert> : <>
        <TextField select fullWidth label="販売日・市場・性別" value={group.id} disabled={busy} onChange={e => { setSelectedGroup(e.target.value); setFeedback(null); }}>
          {groups.map(g => <MenuItem key={g.id} value={g.id}><Box sx={{ whiteSpace: 'normal' }}>{g.date} ／ {g.market} ／ {g.sex}（{g.sales.length}頭）{references.some(r => r.id === g.id) ? '・登録済み' : ''}</Box></MenuItem>)}
        </TextField>
        <ReferenceForm key={group.id + ':' + (existing?.farmId || '') + ':' + (existing?.revision || 0) + ':' + JSON.stringify(existing?.confirmedSaleKeys||[])} group={group} existing={existing} busy={busy} onSave={save} />
        {feedback && <Alert severity={feedback.severity} onClose={() => setFeedback(null)}>{feedback.text}</Alert>}
      </>}
    </Stack></AccordionDetails>
  </Accordion>;
}
