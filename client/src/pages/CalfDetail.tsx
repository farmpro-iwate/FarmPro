import { useEffect, useMemo, useState } from 'react';
import { Link as RouterLink, useParams } from 'react-router-dom';
import {
  Alert,
  Button,
  Card,
  CardContent,
  Chip,
  Grid,
  Divider,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import type { Calf } from '../types/calf';
import { getAllRecords, getRecordById } from '../storage/repository';
import type { StoredRecord } from '../storage/types';
import { registerCalfEarTag, registerCalfName } from '../services/calfApi';
import { getVaccineList } from '../services/vaccineApi';
import { getTreatmentList } from '../services/treatmentApi';
import { getSalesList } from '../services/salesApi';
import type { Vaccine } from '../types/vaccine';
import type { Treatment } from '../types/treatment';
import type { SaleRecord } from '../services/salesApi';
import { formatSex } from '../utils/sex';
import { formatTemporaryCalfNumber } from '../utils/temporaryCalfNumber';

type FeedingAlertAction = StoredRecord & {
  id: string;
  actionDate?: string;
  calfId?: string | number;
  calfName?: string;
  ageDays?: string | number;
  alertType?: string;
  actionType?: string;
  status?: string;
  nextCheckDate?: string;
  memo?: string;
};

type StoryItem = { id: string; date: string; title: string; description: string; category: string; to?: string };

type FeedingGuide = StoredRecord & {
  id: string | number;
  ageDays?: string | number;
  stageName?: string;
  starterKg?: string | number;
  growingFeedKg?: string | number;
  roughageKg?: string | number;
  memo?: string;
};

function day(v?: string) { return String(v || '').slice(0, 10); }

// Match by an actual individual number, not a possibly duplicated calf name.
function sameCalfNumber(target: string | undefined, calf: Calf) {
  const number = String(target || '').trim();
  return Boolean(number) && [calf.calfNumber, calf.identificationNumber, calf.temporaryCalfNumber]
    .some((candidate) => Boolean(candidate) && String(candidate).trim() === number);
}

function value(v: unknown) {
  if (v === null || v === undefined || v === '') return '-';
  return String(v);
}

function ageDaysFromBirthday(birthday?: string) {
  if (!birthday) return null;
  const birth = new Date(birthday);
  if (Number.isNaN(birth.getTime())) return null;
  const today = new Date();
  return Math.floor((today.getTime() - birth.getTime()) / (1000 * 60 * 60 * 24));
}

function calfNameOf(calf: Calf | null) {
  if (!calf) return '';
  return String(calf.name || calf.calfNumber || '');
}

function statusColor(status: string) {
  if (status.includes('済み')) return 'success';
  if (status.includes('対応中')) return 'warning';
  if (status.includes('様子見')) return 'info';
  if (status.includes('再確認')) return 'error';
  return 'default';
}

function alertColor(alertType: string) {
  if (alertType.includes('不足')) return 'warning';
  if (alertType.includes('多め')) return 'error';
  if (alertType.includes('実績なし')) return 'info';
  return 'default';
}

function nearestGuide(ageDays: number | null, guides: FeedingGuide[]) {
  if (ageDays === null || guides.length === 0) return null;
  return [...guides].sort((a, b) => {
    const da = Math.abs(Number(a.ageDays || 0) - ageDays);
    const db = Math.abs(Number(b.ageDays || 0) - ageDays);
    return da - db;
  })[0];
}

function newActionLink(calf: Calf | null, ageDays: number | null) {
  const params = new URLSearchParams();
  params.set('calfId', String(calf?.id || ''));
  params.set('calfName', calfNameOf(calf));
  params.set('ageDays', ageDays === null ? '' : String(ageDays));
  params.set('alertType', 'その他');
  params.set('memo', '子牛情報から登録');
  return `/feeding-alert-actions/new?${params.toString()}`;
}

export function CalfDetail() {
  const params = useParams();
  const calfId = String(params.id || '');
  const [calf, setCalf] = useState<Calf | null>(null);
  const [actions, setActions] = useState<FeedingAlertAction[]>([]);
  const [guides, setGuides] = useState<FeedingGuide[]>([]);
  const [vaccines, setVaccines] = useState<Vaccine[]>([]);
  const [treatments, setTreatments] = useState<Treatment[]>([]);
  const [sales, setSales] = useState<SaleRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [earTagInput, setEarTagInput] = useState('');
  const [earTagSaving, setEarTagSaving] = useState(false);
  const [earTagMessage, setEarTagMessage] = useState('');
  const [earTagError, setEarTagError] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [nameSaving, setNameSaving] = useState(false);
  const [nameMessage, setNameMessage] = useState('');
  const [nameError, setNameError] = useState('');

  async function load() {
    setLoading(true);
    setError('');
    try {
      const numericId = Number(calfId);
      const recordId = Number.isFinite(numericId) ? numericId : calfId;
      const [calfData, actionsData, guidesData, vaccineData, treatmentData, salesData] = await Promise.all([
        getRecordById<Calf>('calves', recordId),
        getAllRecords<FeedingAlertAction>('feedingAlertActions'),
        getAllRecords<FeedingGuide>('feedingGuide'),
        getVaccineList(),
        getTreatmentList(),
        getSalesList(),
      ]);
      if (!calfData) throw new Error('子牛台帳に該当する子牛が見つかりませんでした。');
      setCalf(calfData);
      setActions(actionsData);
      setGuides(guidesData);
      setVaccines(vaccineData);
      setTreatments(treatmentData);
      setSales(salesData);
    } catch (err) {
      setError(err instanceof Error ? err.message : '子牛情報を読み込めませんでした。');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, [calfId]);

  async function handleRegisterEarTag() {
    setEarTagMessage(''); setEarTagError('');
    try {
      setEarTagSaving(true);
      const updated = await registerCalfEarTag(calfId, earTagInput);
      setCalf(updated); setEarTagInput('');
      setEarTagMessage(`耳標番号 ${updated.calfNumber} を登録しました。`);
    } catch (err) {
      setEarTagError(err instanceof Error ? err.message : '耳標番号を登録できませんでした。');
    } finally { setEarTagSaving(false); }
  }

  async function handleRegisterName() {
    setNameMessage(''); setNameError('');
    try {
      setNameSaving(true);
      const updated = await registerCalfName(calfId, nameInput);
      setCalf(updated); setNameInput('');
      setNameMessage(`名号 ${updated.name} を登録しました。`);
    } catch (err) {
      setNameError(err instanceof Error ? err.message : '名号を登録できませんでした。');
    } finally { setNameSaving(false); }
  }

  const calfName = calfNameOf(calf);
  const isTemporaryCalfNumber = calf?.calfNumber?.startsWith('TEMP-') ?? false;
  const displayedEarTag = isTemporaryCalfNumber ? '未装着' : value(calf?.calfNumber);
  const displayedTemporaryNumber = isTemporaryCalfNumber ? formatTemporaryCalfNumber(calf?.calfNumber, calf?.birthday) : '';
  const nameMissing = !calf?.name || calf.name === '耳標未装着' || calf.name.startsWith('TEMP-');
  const displayedName = nameMissing ? '未登録' : calf?.name;
  const ageDays = ageDaysFromBirthday(calf?.birthday);
  const guide = nearestGuide(ageDays, guides);

  const calfActions = useMemo(() => actions
    .filter((item) => {
      const itemCalfId = String(item.calfId || '');
      const itemCalfName = String(item.calfName || '');
      return (calfId && itemCalfId === calfId) || (calfName && itemCalfName === calfName);
    })
    .sort((a, b) => String(b.actionDate || '').localeCompare(String(a.actionDate || ''))), [actions, calfId, calfName]);

  const vaccineHistory = useMemo(() => calf
    ? vaccines.filter((item) => sameCalfNumber(item.targetNumber, calf))
    : [], [calf, vaccines]);

  const undatedVaccines = useMemo(() => vaccineHistory.filter((item) => !day(item.vaccinationDate)), [vaccineHistory]);

  const requiredVaccineChecks = useMemo(() => [
    { label: '5種混合', found: vaccineHistory.some((item) => /5種|五種/.test(item.vaccineName)) },
    { label: 'ヘモフィルス', found: vaccineHistory.some((item) => /ヘモフィルス|ヘモフィラス|haemophilus/i.test(item.vaccineName)) },
  ], [vaccineHistory]);

  const story = useMemo<StoryItem[]>(() => {
    if (!calf) return [];
    const items: StoryItem[] = [];
    if (day(calf.birthday)) items.push({ id: 'birth', date: day(calf.birthday), category: '出生', title: '出生', description: `出生体重：${value(calf.startWeight)}kg` });
    if (day(calf.weaningDate)) items.push({ id: 'weaning', date: day(calf.weaningDate), category: '哺育', title: '離乳', description: `離乳時体重：${value(calf.weaningWeight)}kg` });
    if (day(calf.milkEndDate)) items.push({ id: 'milk-end', date: day(calf.milkEndDate), category: '哺育', title: '哺育終了', description: '' });
    for (const item of vaccines) {
      if (!sameCalfNumber(item.targetNumber, calf) || !day(item.vaccinationDate)) continue;
      items.push({ id: `vaccine-${item.id}`, date: day(item.vaccinationDate), category: 'ワクチン', title: item.vaccineName || 'ワクチン', description: [item.cost ? `費用：${Number(item.cost).toLocaleString('ja-JP')}円` : '', item.paymentMethod ? `支払方法：${item.paymentMethod}` : '', item.note].filter(Boolean).join(' / '), to: `/vaccines/${item.id}/edit` });
    }
    for (const item of treatments) {
      if (!sameCalfNumber(item.targetNumber, calf) || !day(item.treatmentDate)) continue;
      items.push({ id: `treatment-${item.id}`, date: day(item.treatmentDate), category: '治療', title: item.symptom || item.diagnosis || '治療・予防', description: [item.medicine, item.note].filter(Boolean).join(' / '), to: `/treatments/${item.id}/edit` });
    }
    for (const item of sales) {
      if (item.targetType !== '子牛' || !sameCalfNumber(item.targetNumber, calf)) continue;
      if (day(item.shippingDate)) items.push({ id: `shipping-${item.id}`, date: day(item.shippingDate), category: '販売', title: '出荷', description: item.marketName || '', to: `/sales/${item.id}/edit` });
      if (day(item.saleDate)) items.push({ id: `sale-${item.id}`, date: day(item.saleDate), category: '販売', title: '販売', description: item.salePrice ? `販売価格：${item.salePrice}円` : '', to: `/sales/${item.id}/edit` });
    }
    for (const item of calfActions) {
      if (!day(item.actionDate)) continue;
      items.push({ id: `feeding-${item.id}`, date: day(item.actionDate), category: '哺育', title: item.actionType || '給与対応', description: item.memo || '', to: `/feeding-alert-actions/${item.id}/edit` });
    }
    return items.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
  }, [calf, vaccines, treatments, sales, calfActions]);

  return (
    <Stack spacing={2}>
      <Stack direction="row" spacing={1} alignItems="center">
        <Typography variant="h5" fontWeight={800} sx={{ flexGrow: 1 }}>子牛情報</Typography>
        <Button component={RouterLink} to="/calves" variant="outlined">子牛台帳へ戻る</Button>
        <Button component={RouterLink} to="/feeding-alert-actions" variant="outlined">対応記録一覧</Button>
      </Stack>
      {loading && <Typography>読み込み中...</Typography>}
      {error && <Alert severity="warning">{error}</Alert>}
      {!loading && !error && (
        <>
          <Card><CardContent><Stack spacing={2}>
            <Typography variant="h6" fontWeight={800}>基本情報</Typography>
            <Grid container spacing={2}>
              <Grid item xs={12} md={3}><Typography color="text.secondary">耳標番号</Typography><Typography fontWeight={800}>{displayedEarTag}</Typography></Grid>
              {displayedTemporaryNumber && <Grid item xs={12} md={3}><Typography color="text.secondary">仮管理番号</Typography><Typography fontWeight={800}>{displayedTemporaryNumber}</Typography></Grid>}
              <Grid item xs={12} md={3}><Typography color="text.secondary">名号</Typography><Typography fontWeight={800}>{displayedName}</Typography></Grid>
              <Grid item xs={12} md={3}><Typography color="text.secondary">生年月日</Typography><Typography fontWeight={800}>{value(calf?.birthday)}</Typography></Grid>
              <Grid item xs={12} md={3}><Typography color="text.secondary">日齢</Typography><Typography fontWeight={800}>{ageDays === null ? '-' : `${ageDays}日`}</Typography></Grid>
              <Grid item xs={12} md={3}><Typography color="text.secondary">性別</Typography><Typography fontWeight={800}>{formatSex(calf?.sex)}</Typography></Grid>
              <Grid item xs={12} md={3}><Typography color="text.secondary">母牛</Typography><Typography fontWeight={800}>{value(calf?.motherName)}</Typography></Grid>
              <Grid item xs={12} md={6}><Typography color="text.secondary">備考</Typography><Typography fontWeight={800}>{value(calf?.note)}</Typography></Grid>
            </Grid>

            {isTemporaryCalfNumber && <Card variant="outlined"><CardContent><Stack spacing={1.25}>
              <Typography fontWeight={800}>耳標を装着したらここで登録</Typography>
              <Typography color="text.secondary">この子牛の記録・母牛との親子関係をそのまま維持して、正式な耳標番号へ切り替えます。</Typography>
              {earTagMessage && <Alert severity="success">{earTagMessage}</Alert>}
              {earTagError && <Alert severity="error">{earTagError}</Alert>}
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                <TextField label="正式な耳標番号" value={earTagInput} onChange={(e) => setEarTagInput(e.target.value)} fullWidth />
                <Button variant="contained" onClick={handleRegisterEarTag} disabled={earTagSaving || !earTagInput.trim()} sx={{ minWidth: 180 }}>{earTagSaving ? '登録中...' : '耳標番号を登録'}</Button>
              </Stack>
            </Stack></CardContent></Card>}

            {nameMissing && <Card variant="outlined"><CardContent><Stack spacing={1.25}>
              <Typography fontWeight={800}>名号を登録</Typography>
              <Typography color="text.secondary">決まった名号を、この子牛の情報にそのまま登録します。</Typography>
              {nameMessage && <Alert severity="success">{nameMessage}</Alert>}
              {nameError && <Alert severity="error">{nameError}</Alert>}
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                <TextField label="名号" value={nameInput} onChange={(e) => setNameInput(e.target.value)} fullWidth />
                <Button variant="contained" onClick={handleRegisterName} disabled={nameSaving || !nameInput.trim()} sx={{ minWidth: 180 }}>{nameSaving ? '登録中...' : '名号を登録'}</Button>
              </Stack>
            </Stack></CardContent></Card>}
          </Stack></CardContent></Card>

          <Card><CardContent><Stack spacing={2}>
            <Typography variant="h6" fontWeight={800}>個体ストーリー</Typography>
            <Typography color="text.secondary">出生から販売までの既存記録を日付順に表示します。表示するだけで、元の記録は変更しません。</Typography>
            {story.length === 0 ? <Alert severity="info">表示できる履歴はまだありません。</Alert> : story.map((item) => <Stack key={item.id} spacing={0.5}>
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ sm: 'center' }}>
                <Typography color="text.secondary" sx={{ minWidth: 100 }}>{item.date}</Typography>
                <Chip size="small" label={item.category} />
                <Typography fontWeight={700} sx={{ flexGrow: 1 }}>{item.title}</Typography>
                {item.to && <Button component={RouterLink} to={item.to} size="small" variant="outlined">記録を確認</Button>}
              </Stack>
              {item.description && <Typography color="text.secondary">{item.description}</Typography>}
              <Divider />
            </Stack>)}
            <Divider />
            <Typography fontWeight={800}>販売精算の注射代：接種履歴の照合</Typography>
            <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
              {requiredVaccineChecks.map((check) => <Chip key={check.label} size="small" color={check.found ? 'success' : 'warning'} variant="outlined" label={`${check.label}：${check.found ? '記録あり' : '記録未確認'}`} />)}
            </Stack>
            {undatedVaccines.length > 0 && <Alert severity="warning">接種日未登録のワクチン記録が{undatedVaccines.length}件あります。日付を推測せず元の記録で確認してください。</Alert>}
            {undatedVaccines.map((item) => <Stack key={item.id} direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ sm: 'center' }}>
              <Typography sx={{ flexGrow: 1 }}>{item.vaccineName || 'ワクチン'}（接種日未登録／{item.status || '状態不明'}）</Typography>
              <Button component={RouterLink} to={`/vaccines/${item.id}/edit`} size="small" variant="outlined">記録を確認</Button>
            </Stack>)}
            <Alert severity="info">個体番号が一致する既存記録だけを表示します。販売精算書の注射代との費用連動・経費計上は未実装で、この画面から自動登録は行いません。</Alert>
          </Stack></CardContent></Card>

          <Card><CardContent><Stack spacing={2}>
            <Typography variant="h6" fontWeight={800}>給与目安</Typography>
            {ageDays === null ? <Alert severity="info">生年月日がないため、日齢から給与目安を表示できません。</Alert> : !guide ? <Alert severity="info">給与目安が登録されていません。</Alert> : <Grid container spacing={2}>
              <Grid item xs={12} md={3}><Typography color="text.secondary">近い日齢</Typography><Typography fontWeight={800}>{value(guide.ageDays)}日</Typography></Grid>
              <Grid item xs={12} md={3}><Typography color="text.secondary">ステージ</Typography><Typography fontWeight={800}>{value(guide.stageName)}</Typography></Grid>
              <Grid item xs={12} md={2}><Typography color="text.secondary">スターター</Typography><Typography fontWeight={800}>{value(guide.starterKg)}kg</Typography></Grid>
              <Grid item xs={12} md={2}><Typography color="text.secondary">育成配合</Typography><Typography fontWeight={800}>{value(guide.growingFeedKg)}kg</Typography></Grid>
              <Grid item xs={12} md={2}><Typography color="text.secondary">粗飼料</Typography><Typography fontWeight={800}>{value(guide.roughageKg)}kg</Typography></Grid>
            </Grid>}
          </Stack></CardContent></Card>

          <Card><CardContent><Stack spacing={2}>
            <Stack direction="row" spacing={1} alignItems="center">
              <Typography variant="h6" fontWeight={800} sx={{ flexGrow: 1 }}>給与アラート対応履歴</Typography>
              <Button component={RouterLink} to={newActionLink(calf, ageDays)} variant="contained">対応記録を追加</Button>
            </Stack>
            <Alert severity="info">この子牛に対して登録された給与アラート対応記録を表示します。</Alert>
            {calfActions.length === 0 ? <Alert severity="success">この子牛の給与アラート対応記録はまだありません。</Alert> : <Table size="small">
              <TableHead><TableRow><TableCell>対応日</TableCell><TableCell>アラート</TableCell><TableCell>対応内容</TableCell><TableCell>状態</TableCell><TableCell>次回確認日</TableCell><TableCell>メモ</TableCell><TableCell>操作</TableCell></TableRow></TableHead>
              <TableBody>{calfActions.map((item) => <TableRow key={item.id}>
                <TableCell>{value(item.actionDate)}</TableCell><TableCell><Chip size="small" color={alertColor(String(item.alertType || '')) as any} label={value(item.alertType)} /></TableCell><TableCell>{value(item.actionType)}</TableCell><TableCell><Chip size="small" color={statusColor(String(item.status || '')) as any} label={value(item.status)} /></TableCell><TableCell>{value(item.nextCheckDate)}</TableCell><TableCell>{value(item.memo)}</TableCell><TableCell><Button component={RouterLink} to={`/feeding-alert-actions/${item.id}/edit`} size="small" variant="outlined">編集</Button></TableCell>
              </TableRow>)}</TableBody>
            </Table>}
            <Typography color="text.secondary">子牛IDまたは名号が一致する対応記録を表示しています。</Typography>
          </Stack></CardContent></Card>
        </>
      )}
    </Stack>
  );
}

export default CalfDetail;
