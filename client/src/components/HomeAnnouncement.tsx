import { Box, Button, Stack, Typography } from '@mui/material';
import Inventory2Outlined from '@mui/icons-material/Inventory2Outlined';
import OpenInNewRounded from '@mui/icons-material/OpenInNewRounded';

const QR_COMIC_URL = 'https://farmpro-app.jp/#qr-comic';

export function HomeAnnouncement() {
  return (
    <Stack component="section" aria-label="お知らせ" spacing={1} sx={{ minWidth: 0 }}>
      <Typography component="h2" variant="h6" fontWeight={900}>お知らせ</Typography>
      <Stack spacing={0.75} sx={{ minWidth: 0, p: { xs: 1.5, sm: 2 }, border: '1px solid #d5e4ef', backgroundColor: '#f5f9fc', borderRadius: 2 }}>
        <Typography component="h3" variant="subtitle1" fontWeight={700} sx={{ color: '#1565c0', lineHeight: 1.45 }}>任意の利用状況集計について</Typography>
        <Typography sx={{ color: '#20334b', lineHeight: 1.6 }}>
          Free版の使いやすさやStandard版の案内を改善するため、利用状況を集計します。Free登録数は既存アカウント情報から集計し、その他の計測は初期状態OFFで、本人の同意がある場合だけ行います。
        </Typography>
        <Typography variant="body2" sx={{ color: '#34485f' }}>
          牛の登録有無・繁殖雌牛10頭上限の到達有無・記録保存日・Standard案内の閲覧・確認できた移行日を計測します。牛の個体情報、農場の経営情報、記録内容は収集しません。
        </Typography>
        <Typography variant="body2" sx={{ color: '#34485f' }}>
          設定画面の「利用状況の集計」で詳細を確認でき、同意・取消は任意です。同意しなくても機能・料金・利用条件は変わりません。
        </Typography>
      </Stack>
      <Stack spacing={0.75} sx={{ minWidth: 0, p: { xs: 1.5, sm: 2 }, border: '1px solid #d5e4ef', backgroundColor: '#f5f9fc', borderRadius: 2 }}>
        <Stack direction="row" spacing={1} alignItems="center">
          <Box aria-hidden="true" sx={{ display: 'grid', placeItems: 'center', flexShrink: 0, width: 28, height: 28, color: '#1565c0' }}>
            <Inventory2Outlined sx={{ fontSize: 26 }} />
          </Box>
          <Typography component="h3" variant="subtitle1" fontWeight={700} sx={{ color: '#1565c0', lineHeight: 1.45 }}>飼料在庫管理が使いやすくなりました</Typography>
        </Stack>
        <Typography sx={{ color: '#20334b', lineHeight: 1.6 }}>
          在庫状況の各カードから入庫・出庫・記録の修正・棚卸ができます。QRの発行や読み取りは不要です。
        </Typography>
        <Typography variant="body2" fontWeight={700} sx={{ color: '#34485f' }}>
          月末棚卸も各飼料カードから行えます。これまでの飼料記録と発行済みQRは保持されます。
        </Typography>
        <Typography component="h3" variant="subtitle1" fontWeight={700} sx={{ color: '#1565c0', lineHeight: 1.45, pt: 1 }}>QR管理を開始しました</Typography>
        <Typography sx={{ color: '#20334b', lineHeight: 1.6 }}>
          牛房のQRをスマホで読み取ると、牛房の一覧から牛を選んでカルテを開けます。
        </Typography>
        <Stack spacing={0.25}>
          <Typography variant="body2" sx={{ color: '#4b5c6b' }}>Standard・Pro向けの有料オプション</Typography>
          <Typography component="div" variant="body2" sx={{ color: '#34485f' }}>
            カード月額 <Box component="span" sx={{ fontWeight: 700 }}>880円</Box> <Box component="span" sx={{ fontSize: 'inherit' }}>（税込）</Box>
          </Typography>
          <Typography variant="body2" sx={{ color: '#34485f' }}>銀行振込：年額9,680円（税込）</Typography>
        </Stack>
        <Button
          component="a"
          href={QR_COMIC_URL}
          target="_blank"
          rel="noopener noreferrer"
          variant="text"
          endIcon={<OpenInNewRounded aria-hidden="true" fontSize="small" />}
          sx={{ alignSelf: 'flex-start', minHeight: 44, fontWeight: 700, px: 0 }}
        >
          4コマを見る
        </Button>
      </Stack>
    </Stack>
  );
}
