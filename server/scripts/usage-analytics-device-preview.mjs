import {randomBytes,scryptSync} from 'node:crypto';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {isolatedEnvironment} from './run-tests.mjs';

const root=dirname(dirname(fileURLToPath(import.meta.url)));
const origin=process.env.RENDER_EXTERNAL_URL?.trim();
if(process.env.FARMPRO_USAGE_DEVICE_FIXTURE!=='true'||!origin||
  new URL(origin).protocol!=='https:'||!new URL(origin).hostname.startsWith('farmpro-usage-analytics-test-20261224')||
  !new URL(origin).hostname.endsWith('.onrender.com')) throw Error('FIXTURE_ONLY');
const password=process.env.FIXTURE_LOGIN_PASSWORD;
if(!password||password.length<20) throw Error('FIXTURE_PASSWORD_REQUIRED');
const data=mkdtempSync(join(tmpdir(),'farmpro-device-fixture-'));
const make=(id,email,role)=>{
  const salt=randomBytes(16).toString('hex');
  return {id,farmId:'farm-'+id,farmName:'架空試験農場 '+id,name:'架空試験用',email,plan:'free',role,active:true,
    passwordSalt:salt,passwordHash:scryptSync(password,salt,64).toString('hex')};
};
const users=[make('device-fixture-free','usage-free@example.invalid','owner'),
  make('device-fixture-excluded','usage-excluded@example.invalid','owner'),
  make('device-fixture-operator','usage-operator@example.invalid','owner'),
  make('device-fixture-managed','usage-managed@example.invalid','owner')];
writeFileSync(join(data,'users.json'),JSON.stringify(users),{flag:'wx',mode:0o600});
const env={...isolatedEnvironment(process.env,data),NODE_ENV:'production',PORT:process.env.PORT||'10000',
  FARMPRO_USAGE_DEVICE_FIXTURE:'true',FARMPRO_ALLOWED_ORIGIN:origin,
  FARMPRO_AUTH_SECRET:randomBytes(32).toString('hex'),
  FARMPRO_USAGE_ANALYTICS_SECRET:randomBytes(32).toString('hex'),
  FARMPRO_USAGE_ANALYTICS_ENABLED:'true',FARMPRO_USAGE_NOTICE_VERSION:'1',
  FARMPRO_USAGE_REVIEWED_IDS:'device-fixture-free',
  FARMPRO_USAGE_EXCLUDED_IDS:'device-fixture-excluded',
  FARMPRO_OPERATOR_EMAILS:'usage-operator@example.invalid'};
delete env.FIXTURE_LOGIN_PASSWORD;
const child=spawn(process.execPath,['--import','tsx','src/app.ts'],{cwd:root,env,stdio:'inherit'});
for(const signal of ['SIGTERM','SIGINT']) process.on(signal,()=>child.kill(signal));
child.on('exit',(code,signal)=>process.exit(code??(signal?1:0)));
child.on('error',()=>process.exit(1));
