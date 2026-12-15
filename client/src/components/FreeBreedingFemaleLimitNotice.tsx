import { Box } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';

/** A quiet, inline guide only. No popup, checkout or automatic application. */
export function FreeBreedingFemaleLimitNotice() {
  return (
    <Box role="note" sx={{ px: 1.5, py: 1, bgcolor: 'primary.50', border: 1, borderColor: 'primary.light', borderRadius: 1, fontSize: '0.875rem', lineHeight: 1.6 }}>
      11頭目も管理したい方へ。Standardなら繁殖雌牛50頭まで登録できます。{' '}
      <Box component={RouterLink} to="/paid-plan?plan=standard" sx={{ color: 'primary.main', fontWeight: 800, whiteSpace: 'nowrap' }}>
        ［Standardを見る］
      </Box>
    </Box>
  );
}
