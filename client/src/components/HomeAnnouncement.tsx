import { useId, useState, type ReactNode } from 'react';
import { Box, Button, ButtonBase, Stack, Typography } from '@mui/material';
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded';
import OpenInNewRounded from '@mui/icons-material/OpenInNewRounded';
import { Link } from 'react-router-dom';

const QR_COMIC_URL = 'https://farmpro-app.jp/#qr-comic';
const NEW_PERIOD_MS = 7 * 24 * 60 * 60 * 1000;

// Published dates refer to the original announcement, not this UI update.
// NEW lasts seven calendar days from the publication date in Japan.
function isNew(publishedOn: string, now: number) {
  const start = Date.parse(publishedOn + 'T00:00:00+09:00');
  return now >= start && now < start + NEW_PERIOD_MS;
}

function AnnouncementItem({ title, publishedOn, now, children }: {
  title: string; publishedOn: string; now: number; children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  return (
    <Box sx={{ minWidth: 0, border: '1px solid #d5e4ef', borderRadius: 2, backgroundColor: '#f5f9fc' }}>
      <Typography component="h3" variant="subtitle1" fontWeight={700}>
        <ButtonBase
          component="button"
          type="button"
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={() => setExpanded(value => !value)}
          sx={{
            width: '100%', minHeight: 44, textAlign: 'left', color: '#1565c0', borderRadius: 2,
            display: 'flex', justifyContent: 'flex-start', gap: 1, px: { xs: 1.25, sm: 2 }, py: 1,
            font: 'inherit', lineHeight: 1.45,
            '&.Mui-focusVisible': { outline: '2px solid #1565c0', outlineOffset: -2 },
          }}
        >
          <Box component="span" sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{title}</Box>
          {isNew(publishedOn, now) && (
            <Box component="span" sx={{ flexShrink: 0, px: 0.75, py: 0.25, borderRadius: 1, fontSize: '0.75rem', fontWeight: 800, color: '#fff', bgcolor: '#1565c0' }}>NEW</Box>
          )}
          <ExpandMoreRounded aria-hidden="true" sx={{ flexShrink: 0, transform: expanded ? 'rotate(180deg)' : 'none' }} />
        </ButtonBase>
      </Typography>
      <Box id={panelId} hidden={!expanded}>
        {expanded && <Stack spacing={0.75} sx={{ minWidth: 0, px: { xs: 1.25, sm: 2 }, pb: 1.5 }}>{children}</Stack>}
      </Box>
    </Box>
  );
}

export function HomeAnnouncement() {
  const now = Date.now();
  return (
    <Stack component="section" aria-label="お知らせ" spacing={0.75} sx={{ minWidth: 0 }}>
      <Typography component="h2" variant="h6" fontWeight={900}>お知らせ</Typography>
      <AnnouncementItem title="任意の利用状況集計について" publishedOn="2026-12-24" now={now}>
        <Typography sx={{ color: '#20334b', lineHeight: 1.6 }}>
          Free版の使いやすさやStandard版の案内を改善するため、利用状況を集計します。Free登録数は既存アカウント情報から集計し、その他の計測は初期状態OFFで、本人の同意がある場合だけ行います。
        </Typography>
        <Typography variant="body2" sx={{ color: '#34485f' }}>
          牛の登録有無・繁殖雌牛10頭上限の到達有無・記録保存日・Standard案内の閲覧・確認できた移行日を計測します。牛の個体情報、農場の経営情報、記録内容は収集しません。
        </Typography>
        <Typography variant="body2" sx={{ color: '#34485f' }}>
          設定画面の「利用状況の集計」で詳細を確認でき、同意・取消は任意です。同意しなくても機能・料金・利用条件は変わりません。
        </Typography>
        <Button
          component={Link}
          to="/settings"
          variant="text"
          sx={{ alignSelf: 'flex-start', minHeight: 44, fontWeight: 700, px: 0 }}
        >
          利用状況の集計（設定画面）へ
        </Button>
      </AnnouncementItem>
      <AnnouncementItem title="飼料在庫管理が使いやすくなりました" publishedOn="2026-12-27" now={now}>
        <Typography sx={{ color: '#20334b', lineHeight: 1.6 }}>
          在庫状況の各カードから入庫・出庫・記録の修正・棚卸ができます。QRの発行や読み取りは不要です。
        </Typography>
        <Typography variant="body2" fontWeight={700} sx={{ color: '#34485f' }}>
          月末棚卸も各飼料カードから行えます。これまでの飼料記録と発行済みQRは保持されます。
        </Typography>
      </AnnouncementItem>
      <AnnouncementItem title="QR管理を開始しました" publishedOn="2026-12-21" now={now}>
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
      </AnnouncementItem>
    </Stack>
  );
}
