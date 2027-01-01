import type { LineLoginConfig } from './lineLoginOAuth';
const ROOT='/api/auth/line/billing';
export type LineBillingPreviewConfig={origin:string;config:LineLoginConfig;recipient:string};

/** This gate is deliberately preview-only. Production requires a separate reviewed change. */
export function readLineBillingPreviewConfig(env:NodeJS.ProcessEnv=process.env):LineBillingPreviewConfig|null{
 if(env.FARMPRO_LINE_BILLING_PREVIEW!=='true')return null;
 const origin=env.FARMPRO_ALLOWED_ORIGIN?.trim()||'';
 const callback=env.LINE_BILLING_CALLBACK_URL?.trim()||'';
 const clientId=env.LINE_LOGIN_CHANNEL_ID?.trim()||'',clientSecret=env.LINE_LOGIN_CHANNEL_SECRET?.trim()||'';
 const recipient=env.FARMPRO_LINE_BILLING_TEST_EMAIL?.trim().toLowerCase()||'';
 let url:URL;try{url=new URL(origin);}catch{throw Error('LINE_BILLING_PREVIEW_ISOLATION_REQUIRED');}
 if(env.FARMPRO_LINE_FULL_APP_PREVIEW!=='true'||env.FARMPRO_LINE_SIGNUP_PRODUCTION==='true'||
    env.FARMPRO_LINE_ISOLATED_PREVIEW==='true'||url.protocol!=='https:'||url.origin!==origin||
    !/^farmpro-line-billing-test-[a-z0-9-]+\.onrender\.com$/.test(url.hostname)||
    env.RENDER_EXTERNAL_URL?.trim()!==origin||env.FARMPRO_DATA_DIR?.trim()!=='/tmp/farmpro-line-billing-preview'||
    callback!==origin+ROOT+'/callback'||!clientId||!clientSecret||!env.FARMPRO_AUTH_SECRET?.trim()||
    !env.RESEND_API_KEY?.trim()||!env.FARMPRO_EMAIL_FROM?.trim()||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)){
   throw Error('LINE_BILLING_PREVIEW_ISOLATION_REQUIRED');
 }
 return {origin,config:{clientId,clientSecret,redirectUri:callback},recipient};
}
