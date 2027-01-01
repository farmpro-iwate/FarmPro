import {Alert} from '@mui/material';
import {getStoredAuthUser} from '../services/authClient';
import {useLineBillingAvailability} from '../services/lineBillingAvailability';
import LineBillingVerificationPage from './LineBillingVerificationPage';
export function LineBillingPreviewRoute(){
 const user=getStoredAuthUser();
 const available=useLineBillingAvailability(Boolean(user?.loginMethod==='line'&&user.role==='owner'&&user.active));
 return available?<LineBillingVerificationPage/>:<Alert severity="info">本人確認・請求先メールの機能は現在利用できません。</Alert>;
}
