import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Card, CardContent, CircularProgress, Dialog, DialogActions, DialogContent,
  DialogTitle, Stack, TextField, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import { createQrManagementPen, getQrPenManagementSnapshot, isQrPenSessionCurrent, moveQrManagementAnimal,
  qrCandidateKey, type QrPenManagementSnapshot, type QrPlacementCandidate } from '../services/qrPenManagementApi';

const UNASSIGNED = '__unassigned';
function visibleId(animal: QrPlacementCandidate) {
  return animal.earTag && !/^TEMP-/i.test(animal.earTag) ? '耳標 ' + animal.earTag : '個体識別番号 ' + animal.identificationNumber;
}
function animalLabel(animal: QrPlacementCandidate) {
  return visibleId(animal) + ' ／ ' + animal.name + ' ／ ' + (animal.kind === 'cattle' ? animal.stage === '育成牛' ? '育成牛' : '繁殖牛' : '子牛') + '・' + animal.sex;
}
function penName(snapshot: QrPenManagementSnapshot, id: string | null) {
  return id === null ? '未配置' : snapshot.pens.find(p => p.id === id)?.name || '確認不能';
}
type Review = { type: 'create'; name: string } | { type: 'move'; animal: QrPlacementCandidate; toPenId: string | null };

/** Entitlement and the owner check are enforced by the server; this is the input/confirmation view. */
export function QrPenManagementPage() {
  const [snapshot, setSnapshot] = useState<QrPenManagementSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [currentFilter, setCurrentFilter] = useState('');
  const [selectedKey, setSelectedKey] = useState('');
  const [destination, setDestination] = useState('');
  const [review, setReview] = useState<Review | null>(null);
  const generation = useRef(0);
  const request = useRef<AbortController | null>(null);
  const saveInProgress = useRef(false);

  const reload = useCallback(async (clearNotice = true) => {
    const version = ++generation.current;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true); setError(''); setSnapshot(null); setReview(null); setName('');
    setSelectedKey(''); setDestination(''); setQuery(''); setCurrentFilter('');
    if (clearNotice) setNotice('');
    try {
      const data = await getQrPenManagementSnapshot(controller.signal);
      if (generation.current === version && !controller.signal.aborted) setSnapshot(data);
    } catch (cause) {
      if (generation.current === version && !controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : '牛房を確認できませんでした。');
    } finally {
      if (generation.current === version && !controller.signal.aborted) setLoading(false);
    }
  }, []);
  useEffect(() => { void reload(); return () => { generation.current++; request.current?.abort(); }; }, [reload]);
  useEffect(() => {
    if (!snapshot) return;
    const check = () => {
      if (!isQrPenSessionCurrent(snapshot.session)) {
        generation.current++; request.current?.abort(); saveInProgress.current = false;
        setSnapshot(null); setReview(null); setNotice(''); setSaving(false); setLoading(false);
        setError('ログイン先の農場が変わりました。最新の一覧を確認してください。');
      }
    };
    window.addEventListener('storage', check);
    window.addEventListener('focus', check);
    return () => { window.removeEventListener('storage', check); window.removeEventListener('focus', check); };
  }, [snapshot]);

  const activeOwner = snapshot?.session.role === 'owner';
  const disabled = loading || saving;
  const filtered = (snapshot?.animals || []).filter(a =>
    (!currentFilter || a.fromPenId === (currentFilter === UNASSIGNED ? null : currentFilter)) &&
    (!query.trim() || [a.name, a.earTag && !/^TEMP-/i.test(a.earTag) ? a.earTag : '', a.identificationNumber].some(v => v.includes(query.trim()))));
  const chosen = filtered.find(a => qrCandidateKey(a) === selectedKey);
  const validName = name.trim().length > 0 && name.trim().length <= 80 && !snapshot?.pens.some(p => p.name === name.trim());
  const target = destination === UNASSIGNED ? null : destination;
  const canReviewMove = Boolean(chosen && destination && chosen.fromPenId !== target &&
    (target === null || (chosen.canPlace && snapshot?.pens.some(p => p.id === target))));

  async function save() {
    if (!snapshot || !review || saveInProgress.current || !activeOwner) return;
    saveInProgress.current = true; setSaving(true); setError(''); setNotice('');
    const version = generation.current;
    try {
      if (review.type === 'create') await createQrManagementPen(snapshot, review.name);
      else await moveQrManagementAnimal(snapshot, review.animal, review.toPenId);
      if (version !== generation.current) return;
      setNotice(review.type === 'create' ? '牛房を登録しました。' : review.toPenId === null ? '牛房の配置を解除しました。' : '牛房の配置を保存しました。');
      setReview(null); setSaving(false); saveInProgress.current = false;
      await reload(false);
    } catch (cause) {
      if (version !== generation.current) return;
      // After any failed or ambiguous write, discard the stale revision. Never auto-retry.
      setReview(null); setSnapshot(null);
      setError(cause instanceof Error ? cause.message : '保存結果を確認できませんでした。最新の一覧を確認してください。');
      setSaving(false);
    } finally { saveInProgress.current = false; }
  }

  return <Stack spacing={2} sx={{ width: '100%', maxWidth: 900, mx: 'auto', minWidth: 0 }}>
    <Stack direction={{ xs: 'column', sm: 'row' }} alignItems={{ sm: 'center' }} justifyContent="space-between" spacing={1}>
      <Box><Typography variant="h5" component="h1" fontWeight={900}>QR牛房管理</Typography>
        <Typography variant="body2" color="text.secondary">牛房を登録し、個体の配置・移動を管理します。</Typography></Box>
      <Button variant="outlined" disabled={disabled} onClick={() => void reload()} sx={{ minHeight: 44 }}>最新の一覧を読み込む</Button>
    </Stack>
    {loading && <Stack direction="row" alignItems="center" spacing={1} role="status"><CircularProgress size={22} /><Typography>牛房と個体を確認中…</Typography></Stack>}
    {error && <Alert severity="warning">{error}</Alert>}
    {notice && <Alert severity="success">{notice}</Alert>}
    {snapshot && <>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
        <Button variant="outlined" component={RouterLink} to="/qr-management/scan" sx={{ minHeight: 44 }}>QRを読み取る</Button>
        {activeOwner && <Button variant="outlined" component={RouterLink} to="/qr-management/labels?batch=1" sx={{ minHeight: 44 }}>QR一括発行・印刷</Button>}
      </Stack>
      {!activeOwner && <Alert severity="info">牛房の確認・QR読み取りができます。牛房の作成と配置変更は農場の代表者のみ行えます。</Alert>}
      {activeOwner && <Card variant="outlined"><CardContent><Stack spacing={1.5}>
        <Typography component="h2" variant="h6" fontWeight={800}>牛房を新規作成</Typography>
        <TextField fullWidth label="牛房名" placeholder="例：第1牛房" value={name} disabled={disabled}
          inputProps={{ maxLength: 80 }} onChange={e => setName(e.target.value)} />
        {name.trim() && snapshot.pens.some(p => p.name === name.trim()) && <Typography color="error" variant="body2">同じ名前の牛房が登録されています。</Typography>}
        <Button variant="contained" disabled={disabled || !validName} onClick={() => setReview({ type: 'create', name: name.trim() })} sx={{ minHeight: 48 }}>作成内容を確認</Button>
      </Stack></CardContent></Card>}
      <Typography component="h2" variant="h6" fontWeight={800}>登録済みの牛房（{snapshot.pens.length}件）</Typography>
      {!snapshot.pens.length && <Alert severity="info">牛房はまだ登録されていません。</Alert>}
      <Stack spacing={1}>{snapshot.pens.map(p => <Card variant="outlined" key={p.id}><CardContent>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ sm: 'center' }} justifyContent="space-between">
          <Box sx={{ minWidth: 0 }}><Typography fontWeight={800} sx={{ overflowWrap: 'anywhere' }}>{p.name}</Typography>
            <Typography variant="body2" color="text.secondary">配置記録 {p.placementCount}件</Typography>
            {p.unverifiedCount > 0 && <Typography color="warning.dark" variant="body2">照合できない配置 {p.unverifiedCount}件（自動で変更しません）</Typography>}</Box>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
            <Button component={RouterLink} to={'/qr-management/pens/' + encodeURIComponent(p.id)} variant="outlined" sx={{ minHeight: 44 }}>個体一覧を開く</Button>
            {activeOwner && <Button component={RouterLink} to="/qr-management/labels" state={{ qrLabelTarget: { kind: 'pen', id: p.id, name: p.name } }} variant="outlined" sx={{ minHeight: 44 }}>QR発行・印刷</Button>}
          </Stack>
        </Stack>
      </CardContent></Card>)}</Stack>
      {activeOwner && snapshot.pens.length > 0 && <Card variant="outlined"><CardContent><Stack spacing={1.5}>
        <Typography component="h2" variant="h6" fontWeight={800}>個体の配置・移動</Typography>
        {snapshot.excludedCount > 0 && <Alert severity="warning">{snapshot.excludedCount}件は端末・サーバーで照合できない、または管理状態が確認できないため対象外です。台帳をご確認ください。</Alert>}
        <TextField label="耳標番号・名号・個体識別番号で検索" value={query} fullWidth disabled={disabled}
          onChange={e => { setQuery(e.target.value); setSelectedKey(''); setDestination(''); }} />
        <TextField select fullWidth label="現在の牛房で絞り込む" value={currentFilter} disabled={disabled}
          SelectProps={{ native: true }} InputLabelProps={{ shrink: true }}
          onChange={e => { setCurrentFilter(e.target.value); setSelectedKey(''); setDestination(''); }}>
          <option value="">すべて</option><option value={UNASSIGNED}>未配置</option>
          {snapshot.pens.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}
        </TextField>
        <TextField select fullWidth label="移動する個体" value={chosen ? selectedKey : ''} disabled={disabled || !filtered.length}
          SelectProps={{ native: true }} InputLabelProps={{ shrink: true }}
          onChange={e => { setSelectedKey(e.target.value); setDestination(''); }}>
          <option value="">個体を選択（{filtered.length}件）</option>
          {filtered.map(a => <option key={qrCandidateKey(a)} value={qrCandidateKey(a)}>{animalLabel(a)} ／ {penName(snapshot, a.fromPenId)}{!a.canPlace ? '（配置解除のみ）' : ''}</option>)}
        </TextField>
        {!filtered.length && <Typography variant="body2" color="text.secondary">条件に合う、照合済みの個体がいません。</Typography>}
        {chosen && <Box sx={{ p: 1.5, bgcolor: 'action.hover', borderRadius: 1 }}>
          <Typography fontWeight={800}>{animalLabel(chosen)}</Typography>
          <Typography variant="body2">生年月日：{chosen.birthday} ／ 現在：{penName(snapshot, chosen.fromPenId)}</Typography>
          {!chosen.canPlace && <Typography variant="body2" color="warning.dark">管理状態により、新しい牛房への配置はできません。</Typography>}
        </Box>}
        <TextField select fullWidth label="移動先" value={destination} disabled={disabled || !chosen}
          SelectProps={{ native: true }} InputLabelProps={{ shrink: true }} onChange={e => setDestination(e.target.value)}>
          <option value="">移動先を選択</option>
          {chosen?.fromPenId && <option value={UNASSIGNED}>配置を解除（未配置）</option>}
          {chosen?.canPlace && snapshot.pens.filter(p => p.id !== chosen.fromPenId).map(p => <option value={p.id} key={p.id}>{p.name}</option>)}
        </TextField>
        <Button variant="contained" disabled={disabled || !canReviewMove} sx={{ minHeight: 48 }}
          onClick={() => { if (chosen && canReviewMove) setReview({ type: 'move', animal: chosen, toPenId: target }); }}>配置・移動内容を確認</Button>
      </Stack></CardContent></Card>}
      <Typography variant="body2" color="text.secondary">牛房の配置だけを変更します。牛台帳・子牛台帳や活動記録は削除・更新しません。</Typography>
    </>}
    <Button component={RouterLink} to="/" variant="outlined" sx={{ minHeight: 44 }}>ホームへ戻る</Button>
    <Dialog open={!!review && !!snapshot} onClose={() => { if (!saving) setReview(null); }} fullWidth maxWidth="xs" aria-labelledby="qr-pen-confirm-title">
      <DialogTitle id="qr-pen-confirm-title">{review?.type === 'create' ? '牛房の作成を確認' : '配置・移動を確認'}</DialogTitle>
      <DialogContent>
        {review?.type === 'create' && <Typography>牛房名：{review.name}</Typography>}
        {review?.type === 'move' && snapshot && <Stack spacing={1}>
          <Typography fontWeight={800}>{animalLabel(review.animal)}</Typography>
          <Typography variant="body2">生年月日：{review.animal.birthday}</Typography>
          <Typography>現在：{penName(snapshot, review.animal.fromPenId)}</Typography>
          <Typography fontWeight={800}>変更後：{penName(snapshot, review.toPenId)}</Typography>
          <Typography variant="body2" color="text.secondary">選択した個体と移動先が正しいことをご確認ください。</Typography>
        </Stack>}
      </DialogContent>
      <DialogActions><Button disabled={saving} onClick={() => setReview(null)}>取り消し</Button>
        <Button variant="contained" disabled={saving} onClick={() => void save()}>{saving ? '保存中…' : '確認して保存'}</Button></DialogActions>
    </Dialog>
  </Stack>;
}
export default QrPenManagementPage;
