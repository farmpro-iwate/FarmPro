import { useMemo, useState } from 'react';
import { Alert, Box, Button, Card, CardContent, Chip, Stack, TextField, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';

export type QrPenAnimal = {
  id: number;
  kind: 'cattle' | 'calf';
  earTag?: string;
  name?: string;
  birthday?: string;
  sex?: string;
};

function visibleEarTag(row: QrPenAnimal) {
  const tag = String(row.earTag || '').trim();
  return !tag || tag.startsWith('TEMP-') ? '' : tag;
}

/**
 * This selector receives only animals already authorized and linked to this pen
 * by the caller. It NEVER fetches all farm records or changes membership itself.
 */
export function filterQrPenAnimals(animals: readonly QrPenAnimal[], query: string): QrPenAnimal[] {
  const q = query.trim().normalize('NFKC').toLocaleLowerCase('ja-JP');
  if (!q) return [...animals];
  return animals.filter(row => [visibleEarTag(row), row.name || '']
    .some(value => value.normalize('NFKC').toLocaleLowerCase('ja-JP').includes(q)));
}

export function qrPenAnimalLabel(row: QrPenAnimal): string {
  const tag = visibleEarTag(row);
  const name = String(row.name || '').trim();
  return [tag ? `耳標 ${tag}` : '耳標未装着', name || '名号未登録'].join('　');
}

export function qrPenAnimalDetailPath(row: QrPenAnimal) {
  return row.kind === 'cattle' ? `/cattle/${row.id}` : `/calves/${row.id}`;
}

/** Open the cattle's existing activity choices, not an unverified action form. */
export function qrPenAnimalRecordPath(row: QrPenAnimal) {
  return row.kind === 'cattle' ? `/cattle/${row.id}?qrAction=record` : `/calves/${row.id}?qrAction=record`;
}

/**
 * Only render after the server has authorized the QR addon and pen membership.
 * Caller must supply actual pen members (never unfiltered cattle/calf ledgers).
 */
export function QrPenAnimalSelector({
  penName,
  animals, onOpen, busy = false,
}: {
  penName: string;
  animals: readonly QrPenAnimal[];
  onOpen?: (row: QrPenAnimal, record: boolean) => void;
  busy?: boolean;
}) {
  const [query, setQuery] = useState('');
  const matches = useMemo(() => filterQrPenAnimals(animals, query), [animals, query]);
  return (
    <Stack spacing={2}>
      <Box>
        <Typography variant="h5" fontWeight={900}>{penName} の牛一覧</Typography>
        <Typography color="text.secondary">所属 {animals.length}頭。耳標番号または名号で探してください。</Typography>
      </Box>
      <TextField
        label="耳標番号・名号で検索"
        value={query}
        onChange={event => setQuery(event.target.value)}
        fullWidth
        inputProps={{ 'aria-label': '耳標番号・名号で検索' }}
      />
      {matches.length === 0 && <Alert severity="info">{animals.length === 0 ? 'この牛房には牛が登録されていません。' : '該当する牛が見つかりません。'}</Alert>}
      {matches.map(row => (
        <Card variant="outlined" key={`${row.kind}:${row.id}`}>
          <CardContent sx={{ py: 1.5, '&:last-child': { pb: 1.5 } }}>
            <Stack direction={{ xs: 'column', sm: 'row' }} alignItems={{ xs: 'stretch', sm: 'center' }} justifyContent="space-between" spacing={1}>
              <Box>
                <Typography fontWeight={800}>{qrPenAnimalLabel(row)}</Typography>
                <Stack direction="row" spacing={1} mt={0.5}>
                  <Chip label={row.kind === 'calf' ? '子牛' : '牛台帳'} size="small" />
                  {row.birthday && <Typography variant="body2" color="text.secondary">生年月日 {row.birthday}</Typography>}
                  {row.sex && <Typography variant="body2" color="text.secondary">{row.sex}</Typography>}
                </Stack>
              </Box>
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                {onOpen ? <>
                  <Button disabled={busy} onClick={() => onOpen(row, false)} variant="outlined" size="large" aria-label={`${qrPenAnimalLabel(row)}のカルテを開く`}>カルテを開く</Button>
                  <Button disabled={busy} onClick={() => onOpen(row, true)} variant="contained" size="large" aria-label={`${qrPenAnimalLabel(row)}の活動を登録`}>活動を登録</Button>
                </> : <>
                <Button component={RouterLink} to={qrPenAnimalDetailPath(row)} variant="outlined" size="large" aria-label={`${qrPenAnimalLabel(row)}のカルテを開く`}>
                  カルテを開く
                </Button>
                <Button component={RouterLink} to={qrPenAnimalRecordPath(row)} variant="contained" size="large" aria-label={`${qrPenAnimalLabel(row)}の活動を登録`}>
                  活動を登録
                </Button>
                </>}
              </Stack>
            </Stack>
          </CardContent>
        </Card>
      ))}
    </Stack>
  );
}
