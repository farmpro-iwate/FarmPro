import {getAuthToken,getStoredAuthUser} from './authClient';

const ROOT='/api/auth/line/billing';
function currentToken(){
  const user=getStoredAuthUser(),token=getAuthToken();
  if(!token||!user||user.loginMethod!=='line'||user.role!=='owner'||!user.active) throw new Error('LINEでログインし直してください。');
  return {token,userId:user.id,farmId:user.farmId};
}
async function post<T>(path:string,body:Record<string,string>,bound?:ReturnType<typeof currentToken>):Promise<T>{
  const owner=bound??currentToken();
  const r=await fetch(ROOT+path,{method:'POST',credentials:'same-origin',cache:'no-store',
    headers:{Authorization:'Bearer '+owner.token,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const assertOwner=()=>{const fresh=currentToken();if(fresh.token!==owner.token||fresh.userId!==owner.userId||fresh.farmId!==owner.farmId)throw new Error('ログイン情報が変わりました。再度本人確認してください。');};
  assertOwner();
  if(!r.ok)throw new Error(r.status===429?'時間をおいてからお試しください。':r.status===401?'LINEでログインし直してください。':'確認処理を完了できません。入力内容をご確認ください。');
  const result=await r.json() as T;assertOwner();return result;
}
export async function startLineBillingVerification(){
 const r=await post<{authorizationUrl?:unknown}>('/start',{});
 if(typeof r.authorizationUrl!=='string')throw new Error('本人確認の開始を確認できません。');
 const url=new URL(r.authorizationUrl);
 if(url.origin!=='https://access.line.me'||url.pathname!=='/oauth2/v2.1/authorize'||url.username||url.password||url.searchParams.get('response_type')!=='code')
   throw new Error('本人確認先が正しくありません。');
 return url.toString();
}
export async function sendLineBillingEmail(email:string){
 const r=await post<{sent?:boolean}>('/email/start',{email});
 if(r.sent!==true)throw new Error('確認メールの送信を確認できません。');
}
export async function verifyLineBillingEmail(code:string){
 const r=await post<{verified?:boolean;email?:unknown;verifiedAt?:unknown}>('/email/confirm',{code});
 if(r.verified!==true||typeof r.email!=='string'||!r.email.includes('@')||typeof r.verifiedAt!=='number'||!Number.isFinite(r.verifiedAt))
  throw new Error('メールの確認結果を取得できません。');
 return r.email;
}
/** To be wired into logout together with server feature availability; never
 * silently claim revocation if the network did not acknowledge it. */
export async function revokeLineBillingBeforeLogout(){
 const r=await post<{revoked?:boolean}>('/logout',{});
 return r.revoked===true;
}
