import { Button, Stack, Typography } from '@mui/material';

const QR_COMIC_URL = 'https://farmpro-app.jp/#qr-comic';

export function HomeAnnouncement() {
  return (
    <Stack component="section" aria-label="お知らせ" spacing={0.75} sx={{ minWidth: 0 }}>
      <Typography component="h2" variant="h6" fontWeight={900}>お知らせ</Typography>
      <Typography component="h3" variant="subtitle1" fontWeight={800}>QR管理を開始しました</Typography>
      <Typography>
        牛房のQRをスマホで読み取ると、牛房の一覧から牛を選んでカルテを開けます。
      </Typography>
      <Typography variant="body2" color="text.secondary">Standard・Pro向けの有料オプション</Typography>
      <Button
        component="a"
        href={QR_COMIC_URL}
        target="_blank"
        rel="noopener noreferrer"
        variant="text"
        sx={{ alignSelf: 'flex-start', minHeight: 44, fontWeight: 800, px: 0 }}
      >
        4コマを見る
      </Button>
    </Stack>
  );
}
