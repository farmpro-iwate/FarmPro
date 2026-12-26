import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import SearchIcon from '@mui/icons-material/Search';
import MicIcon from '@mui/icons-material/Mic';
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  InputAdornment,
  List,
  ListItemButton,
  ListItemText,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { getCattleList } from '../services/api';
import { getCalfList } from '../services/calfApi';
import { formatSex } from '../utils/sex';
import { formatTemporaryCalfNumber } from '../utils/temporaryCalfNumber';
import { getAnimalLifecycleLabel, isAnimalBreedingInactive, isAnimalDeceased } from '../utils/animalLifecycle';
import type { AnimalLifecycle } from '../types/animalLifecycle';
import { getAnimalActivityItems } from '../utils/activityRegistration';

type SearchItem = {
  id: string | number;
  kind: '繁殖牛' | '子牛';
  primaryNumber: string;
  rawNumber?: string;
  identificationNumber?: string;
  name: string;
  sex?: string;
  managementStatus?: string;
  lifecycle?: AnimalLifecycle;
  weaningStatus?: string;
  weaningDate?: string;
  birthday?: string;
  motherName?: string;
  path: string;
};

type SpeechRecognitionResultLike = {
  0?: { transcript?: string };
};

type SpeechRecognitionEventLike = {
  results?: ArrayLike<SpeechRecognitionResultLike>;
};

type SpeechRecognitionLike = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
};

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

type SpeechRecognitionWindow = Window & {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
};

function normalize(value: unknown) {
  return String(value ?? '').trim().toLowerCase();
}

function extractSpokenNumber(value: string) {
  return value
    .replace(/[０-９]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/[^0-9]/g, '');
}

export function GlobalAnimalSearch() {
  const navigate = useNavigate();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [activityTarget, setActivityTarget] = useState<SearchItem | null>(null);
  const [activityLoading, setActivityLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<SearchItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [listening, setListening] = useState(false);
  const [speechError, setSpeechError] = useState('');

  const isAnimalDetailPage = /^\/cattle\/[^/]+$/.test(location.pathname) || /^\/calves\/[^/]+$/.test(location.pathname);

  useEffect(() => {
    if (!open) return;

    let active = true;
    setLoading(true);
    setError('');

    Promise.all([
      getCattleList().catch(() => []),
      getCalfList().catch(() => []),
    ]).then(([cattle, calves]) => {
      if (!active) return;

      const cattleItems: SearchItem[] = cattle.map((row) => ({
        id: row.id,
        kind: '繁殖牛',
        primaryNumber: row.earTag || '',
        rawNumber: row.earTag || '',
        identificationNumber: row.identificationNumber || '',
        name: row.name || '',
        lifecycle: row.lifecycle,
        path: `/cattle/${row.id}`,
      }));

      const calfItems: SearchItem[] = calves.map((row) => ({
        id: row.id,
        kind: '子牛',
        primaryNumber: formatTemporaryCalfNumber(row.calfNumber, row.birthday),
        rawNumber: row.calfNumber || '',
        name: row.name || '',
        sex: row.sex || '',
        managementStatus: String(row.managementStatus || ''),
        lifecycle: row.lifecycle,
        weaningStatus: String(row.weaningStatus || ''),
        weaningDate: String(row.weaningDate || ''),
        birthday: String(row.birthday || ''),
        motherName: String(row.motherName || ''),
        path: `/calves/${row.id}`,
      }));

      setItems([...cattleItems, ...calfItems]);
      setLoading(false);
    }).catch(() => {
      if (!active) return;
      setError('個体情報を読み込めませんでした。');
      setLoading(false);
    });

    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (!activityOpen) return;

    const cattleMatch = location.pathname.match(/^\/cattle\/([^/]+)$/);
    const calfMatch = location.pathname.match(/^\/calves\/([^/]+)$/);

    if (!cattleMatch && !calfMatch) {
      setActivityTarget(null);
      return;
    }

    let active = true;

    setActivityTarget(null);
    setActivityLoading(true);

    if (cattleMatch) {
      getCattleList().then((rows) => {
        if (!active) return;
        const row = rows.find((item) => String(item.id) === decodeURIComponent(cattleMatch[1]));
        setActivityTarget(row ? {
          id: row.id,
          kind: '繁殖牛',
          primaryNumber: row.earTag || '',
          rawNumber: row.earTag || '',
          identificationNumber: row.identificationNumber || '',
          name: row.name || '',
          lifecycle: row.lifecycle,
          path: `/cattle/${row.id}`,
        } : null);
      }).catch(() => { if (active) setActivityTarget(null); })
        .finally(() => { if (active) setActivityLoading(false); });
    } else if (calfMatch) {
      getCalfList().then((rows) => {
        if (!active) return;
        const row = rows.find((item) => String(item.id) === decodeURIComponent(calfMatch[1]));
        setActivityTarget(row ? {
          id: row.id,
          kind: '子牛',
          primaryNumber: formatTemporaryCalfNumber(row.calfNumber, row.birthday),
          rawNumber: row.calfNumber || '',
          name: row.name || '',
          sex: row.sex || '',
          managementStatus: String(row.managementStatus || ''),
          lifecycle: row.lifecycle,
          weaningStatus: String(row.weaningStatus || ''),
          weaningDate: String(row.weaningDate || ''),
          birthday: String(row.birthday || ''),
          motherName: String(row.motherName || ''),
          path: `/calves/${row.id}`,
        } : null);
      }).catch(() => { if (active) setActivityTarget(null); })
        .finally(() => { if (active) setActivityLoading(false); });
    }

    return () => {
      active = false;
    };
  }, [activityOpen, location.pathname]);

  useEffect(() => {
    if (!isAnimalDetailPage && activityOpen) {
      setActivityOpen(false);
      setActivityTarget(null);
    }
  }, [activityOpen, isAnimalDetailPage]);

  const results = useMemo(() => {
    const keyword = normalize(query);
    if (!keyword) return [];

    return items.filter((item) => [
      item.primaryNumber,
      item.identificationNumber,
      item.name,
      item.sex,
    ].some((value) => normalize(value).includes(keyword))).slice(0, 30);
  }, [items, query]);

  const handleSelect = (path: string) => {
    setOpen(false);
    setQuery('');
    setSpeechError('');
    navigate(path);
  };

  const handleActivitySelect = (path: string) => {
    setActivityOpen(false);
    navigate(path);
  };

  const handleVoiceSearch = () => {
    const speechWindow = window as SpeechRecognitionWindow;
    const Recognition = speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition;

    if (!Recognition) {
      setSpeechError('この端末・ブラウザでは音声入力を利用できません。');
      return;
    }

    setSpeechError('');
    setListening(true);

    const recognition = new Recognition();
    recognition.lang = 'ja-JP';
    recognition.interimResults = false;
    recognition.continuous = false;

    recognition.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript || '';
      const number = extractSpokenNumber(transcript);

      if (!number) {
        setSpeechError('個体番号を数字として認識できませんでした。もう一度お試しください。');
        return;
      }

      setQuery(number);
    };

    recognition.onerror = () => {
      setSpeechError('音声を認識できませんでした。もう一度お試しください。');
    };

    recognition.onend = () => {
      setListening(false);
    };

    recognition.start();
  };

  const isSoldCalf = activityTarget?.kind === '子牛' && activityTarget.managementStatus === '販売済み';
  const isWeanedCalf = activityTarget?.kind === '子牛' && (
    activityTarget.weaningStatus === '離乳済み' || Boolean(activityTarget.weaningDate)
  );
  const isDeceased = Boolean(activityTarget && isAnimalDeceased(activityTarget));
  const breedingInactive = Boolean(activityTarget && isAnimalBreedingInactive(activityTarget));
  const activityItems = getAnimalActivityItems(activityTarget ? {
    kind: activityTarget.kind === '子牛' ? 'calf' : 'cattle',
    id: activityTarget.id,
    number: activityTarget.rawNumber || activityTarget.primaryNumber || '',
    name: activityTarget.name,
    sex: activityTarget.sex,
    birthday: activityTarget.birthday,
    motherName: activityTarget.motherName,
    isSold: isSoldCalf,
    isDeceased,
    breedingInactive,
    isWeaned: isWeanedCalf,
  } : null);

  return (
    <>
      <Stack direction="row" spacing={0.5} alignItems="center">
        <Tooltip title="牛を探す">
          <Button
            aria-label="牛を探す"
            onClick={() => setOpen(true)}
            color="primary"
            variant="outlined"
            startIcon={<SearchIcon />}
            size="small"
            sx={{ minHeight: 44, fontWeight: 800, whiteSpace: 'nowrap' }}
          >
            牛を探す
          </Button>
        </Tooltip>
        {isAnimalDetailPage && (
          <Tooltip title="この牛の記録">
            <Button
              aria-label="この牛の記録"
              onClick={() => setActivityOpen(true)}
              size="small"
              variant="outlined"
              sx={{
                minWidth: 44,
                width: { xs: 44, sm: 'auto' },
                minHeight: 44,
                fontWeight: 800,
                fontSize: '0.875rem',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              記録
            </Button>
          </Tooltip>
        )}
      </Stack>

      <Dialog open={activityOpen} onClose={() => setActivityOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle fontWeight={900}>記録する内容</DialogTitle>
        <DialogContent>
          <Stack spacing={1.25} sx={{ pt: 1 }}>
            {activityLoading && <Typography color="text.secondary">対象牛を確認中...</Typography>}
            {!activityLoading && !activityTarget && <Alert severity="warning">対象牛を確認できません。個体カルテを開き直してください。</Alert>}
            {activityTarget && (
              <Alert severity="info">
                対象：{activityTarget.kind}　{activityTarget.primaryNumber || '番号未登録'}　{activityTarget.name || '名号未登録'}
              </Alert>
            )}

            {isSoldCalf && (
              <Alert severity="warning">
                この子牛は販売済みです。新しい活動は登録できません。過去の記録は個体カルテで確認できます。
              </Alert>
            )}
            {isDeceased && <Alert severity="info">この牛は死亡履歴として保存されています。過去の記録は個体カルテで確認できます。</Alert>}
            {!isDeceased && breedingInactive && <Alert severity="info">廃用（繁殖終了）の牛です。治療・飼養・出荷の記録は続けられます。</Alert>}

            {activityItems.map(item => (
              <Button key={item.key}
                variant={['heat', 'breeding', 'pregnancy'].includes(item.key) || (item.key === 'weaning' && !isWeanedCalf) ? 'contained' : 'outlined'}
                size="large" onClick={() => handleActivitySelect(item.path)} sx={{ minHeight: 48, fontWeight: 800 }}>
                {item.icon ? `${item.icon} ` : ''}{item.label}
              </Button>
            ))}
          </Stack>
        </DialogContent>
      </Dialog>

      <Dialog open={open} onClose={() => setOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle fontWeight={900}>牛を探す</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            <TextField
              autoFocus
              fullWidth
              label="耳標番号・個体識別番号・名号"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              InputProps={{
                startAdornment: (
                  <InputAdornment position="start"><SearchIcon /></InputAdornment>
                ),
                endAdornment: (
                  <InputAdornment position="end">
                    <Tooltip title="個体番号を音声入力">
                      <span>
                        <IconButton
                          aria-label="個体番号を音声入力"
                          onClick={handleVoiceSearch}
                          disabled={listening}
                          color={listening ? 'primary' : 'default'}
                        >
                          <MicIcon />
                        </IconButton>
                      </span>
                    </Tooltip>
                  </InputAdornment>
                ),
              }}
            />

            {listening && <Alert severity="info">個体番号を話してください。</Alert>}
            {speechError && <Alert severity="warning">{speechError}</Alert>}
            {loading && <Typography color="text.secondary">個体情報を読み込み中...</Typography>}
            {error && <Alert severity="error">{error}</Alert>}
            {!loading && !error && query && results.length === 0 && (
              <Alert severity="info">該当する個体が見つかりません。</Alert>
            )}

            {results.length > 0 && (
              <List disablePadding>
                {results.map((item) => (
                  <ListItemButton
                    key={`${item.kind}-${item.id}`}
                    onClick={() => handleSelect(item.path)}
                    divider
                    sx={{ px: 1, py: 1.25 }}
                  >
                    <ListItemText
                      primary={
                        <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap">
                          <Chip size="small" label={item.kind} />
                          {getAnimalLifecycleLabel(item) && <Chip size="small" variant="outlined" label={getAnimalLifecycleLabel(item)} />}
                          <Typography fontWeight={900}>{item.primaryNumber || '番号未登録'}</Typography>
                          <Typography fontWeight={700}>{item.name || '名号未登録'}</Typography>
                        </Stack>
                      }
                      secondary={
                        <Box component="span">
                          {item.identificationNumber ? `個体識別番号 ${item.identificationNumber}` : ''}
                          {item.sex ? `${item.identificationNumber ? ' / ' : ''}性別 ${formatSex(item.sex)}` : ''}
                        </Box>
                      }
                    />
                  </ListItemButton>
                ))}
              </List>
            )}
          </Stack>
        </DialogContent>
      </Dialog>
    </>
  );
}
