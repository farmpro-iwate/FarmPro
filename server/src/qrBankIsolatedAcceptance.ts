import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
const origin='https://farmpro-qr-bank-test-20261220.onrender.com';
const dataDir='/tmp/farmpro-qr-bank-acceptance-20261220';
const fixtures=[
 {farmId:'farm-qr-bank-acceptance',farmName:'QR銀行振込試験農場（架空）',name:'試験利用者',email:'qr-bank-owner@example.invalid',role:'owner' as const,plan:'standard' as const},
 {farmId:'farm-qr-bank-operator',farmName:'QR試験運営（架空）',name:'試験運営者',email:'qr-bank-operator@example.invalid',role:'owner' as const,plan:'standard' as const},
];
if(process.env.RENDER_EXTERNAL_URL!==origin||process.env.FARMPRO_ALLOWED_ORIGIN!==origin||
 process.env.FARMPRO_DATA_DIR!==dataDir||process.env.NODE_ENV!=='production'||
 process.env.FARMPRO_QR_BANK_ACCEPTANCE!=='true'||
 Object.keys(process.env).some(k=>/^(STRIPE_|FARMPRO_STRIPE_|FARMPRO_QR_STRIPE_|RESEND_|OPENAI_|LINE_LOGIN_|DATABASE_URL$)/.test(k)&&!!process.env[k]))throw Error('QR_BANK_SANDBOX_ISOLATION_REQUIRED');
const passwords=[process.env.QR_BANK_FIXTURE_OWNER_PASSWORD,process.env.QR_BANK_FIXTURE_OPERATOR_PASSWORD];
if(passwords.some(p=>!p||p.length<20))throw Error('QR_BANK_SANDBOX_PASSWORD_REQUIRED');
Object.assign(process.env,{
 FARMPRO_AUTH_SECRET:process.env.FARMPRO_AUTH_SECRET||crypto.randomBytes(48).toString('hex'),
 FARMPRO_OPERATOR_EMAILS:fixtures[1].email,FARMPRO_QR_ADDON_ACCESS_ENABLED:'true',FARMPRO_QR_BANK_APPLICATION_ENABLED:'true',
 FARMPRO_BANK_NAME:'【試験専用・架空】銀行',FARMPRO_BANK_BRANCH:'架空支店（振込不可）',
 FARMPRO_BANK_ACCOUNT_TYPE:'試験専用',FARMPRO_BANK_ACCOUNT_NUMBER:'振込不可',
 FARMPRO_BANK_ACCOUNT_HOLDER:'実際に振り込まないでください',FARMPRO_BANK_TRANSFER_DUE_DAYS:'7',
 FARMPRO_LINE_SIGNUP_PRODUCTION:'false',FARMPRO_LINE_FULL_APP_PREVIEW:'false',
});
const {createUser,authenticate}=await import('./authStore');
let users:unknown;
try{users=JSON.parse(await fs.readFile(path.join(dataDir,'users.json'),'utf8'));}
catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
if(users!==undefined&&(!Array.isArray(users)||users.length!==2||!fixtures.every(f=>users.some(u=>u.email===f.email&&u.farmId===f.farmId&&u.role===f.role&&u.plan===f.plan))))throw Error('QR_BANK_SANDBOX_FIXTURE_MISMATCH');
for(let i=0;i<fixtures.length;i++){
 if(users===undefined)await createUser({...fixtures[i],password:passwords[i]!});
 if(!await authenticate(fixtures[i].email,passwords[i]!))throw Error('QR_BANK_SANDBOX_FIXTURE_AUTH');
}
console.log('QR bank sandbox: two synthetic accounts; no real destination or Stripe credentials');
await import('./app');
