import { Box, Button, Stack, Typography } from '@mui/material';
import QrCode2Rounded from '@mui/icons-material/QrCode2Rounded';
import OpenInNewRounded from '@mui/icons-material/OpenInNewRounded';

const QR_COMIC_URL = 'https://farmpro-app.jp/#qr-comic';

export function HomeAnnouncement() {
  return (
    <Stack component="section" aria-label="お知らせ" spacing={1} sx={{ minWidth: 0 }}>
      <Typography component="h2" variant="h6" fontWeight={900}>お知らせ</Typography>
      <Stack spacing={1.5} sx={{ minWidth: 0, p: { xs: 1.75, sm: 2.5 }, border: '1px solid #b7d5ed', borderLeft: '4px solid #1565c0', backgroundColor: '#eef6fd', borderRadius: 2 }}>
        <Stack direction="row" spacing={1.5} alignItems="center">
          <Box aria-hidden="true" sx={{ display: 'grid', placeItems: 'center', flexShrink: 0, width: 48, height: 48, borderRadius: 2, backgroundColor: '#1565c0', color: '#fff' }}>
            <QrCode2Rounded sx={{ fontSize: 34 }} />
          </Box>
          <Typography component="h3" variant="h5" fontWeight={900} sx={{ color: '#134c8a', lineHeight: 1.35, fontSize: { xs: '1.12rem', sm: '1.45rem' } }}>QR管理を開始しました</Typography>
        </Stack>
        <Typography sx={{ color: '#20334b', lineHeight: 1.65 }}>
          牛房のQRをスマホで読み取ると、牛房の一覧から牛を選んでカルテを開けます。
        </Typography>
        <Stack spacing={0.25}>
          <Typography variant="body2" sx={{ color: '#34485f', fontWeight: 700 }}>Standard・Pro向けの有料オプション</Typography>
          <Typography component="div" sx={{ color: '#134c8a', fontWeight: 800 }}>
            カード月額 <Box component="span" sx={{ fontSize: '1.5rem', fontWeight: 900 }}>880円</Box> <Box component="span" sx={{ fontSize: '0.8rem' }}>（税込）</Box>
          </Typography>
          <Typography variant="body2" sx={{ color: '#34485f' }}>銀行振込：年額9,680円（税込）</Typography>
        </Stack>
        <Button
          component="a"
          href={QR_COMIC_URL}
          target="_blank"
          rel="noopener noreferrer"
          variant="contained"
          disableElevation
          endIcon={<OpenInNewRounded aria-hidden="true" fontSize="small" />}
          sx={{ alignSelf: { xs: 'stretch', sm: 'flex-start' }, minHeight: 48, fontWeight: 800, px: 2.5 }}
        >
          4コマを見る
        </Button>
      </Stack>
    </Stack>
  );
}
