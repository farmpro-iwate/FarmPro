import express from 'express';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createPasswordHash, authenticate, createToken, type FarmProUser } from './authStore';
import { animalUidMigrationRouter } from './routes/animalUidMigration';
import { shadowCloudHistoryFiles } from './shared/animalUidShadowProtocol';
import { createTrialReview, trialEmail, trialFarmId } from './shared/animalUidShadowTrialFixture';

/**
 * Separate executable, never imported by the normal FarmPro app.
 * All data goes to a newly-created temporary directory, never an existing
 * Render/disc data path. Only the test login and shadow endpoint are mounted.
 */
export async function startAnimalUidTrial() {
  const password=process.env.FARMPRO_SHADOW_TRIAL_PASSWORD;
  if (process.env.FARMPRO_SHADOW_TRIAL_SERVER!=='true'||!password||password.length<16||password.length>128)
    throw new Error('Explicit isolated trial opt-in and separate test password are required.');
  const dist=fileURLToPath(new URL('../../client/dist-shadow-trial',import.meta.url));
  await fs.access(path.join(dist,'shadow-trial.html'));
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'farmpro-uid-device-trial-'));
  const bootId=crypto.randomUUID();
  process.env.FARMPRO_DATA_DIR=root;
  process.env.FARMPRO_AUTH_SECRET=crypto.randomBytes(32).toString('hex');
  process.env.FARMPRO_ANIMAL_UID_SHADOW_ISOLATED='true';
  process.env.FARMPRO_ANIMAL_UID_SHADOW_TEST_FARM=trialFarmId;
  // No ordinary app startup (payments, mail, notifications, analytics).
  const user:FarmProUser={id:'synthetic-trial-owner',farmId:trialFarmId,farmName:'架空農場・個体ID試験',
    name:'試験管理者',email:trialEmail,role:'owner',plan:'standard',active:true,...createPasswordHash(password)};
  await fs.writeFile(path.join(root,'users.json'),JSON.stringify([user]),{flag:'wx',mode:0o600});
  const farmDir=path.join(root,'farms',trialFarmId);
  await fs.mkdir(farmDir,{recursive:true});
  const review=createTrialReview(),cloud=review.snapshots.find(s=>s.source==='cloud')!;
  const files:Record<string,unknown>={'animal-uid-shadow-isolation.json':{version:1,scope:'synthetic-shadow-isolation',farmId:trialFarmId},
    'cattle-record-sync.json':cloud.cattle,'calves-sync.json':cloud.calves};
  for(const [key,file] of Object.entries(shadowCloudHistoryFiles))files[file]=review.histories.cloud[key];
  for(const [file,value] of Object.entries(files))await fs.writeFile(path.join(farmDir,file),JSON.stringify(value),{flag:'wx',mode:0o600});
  const app=express();app.disable('x-powered-by');
  app.use((_req,res,next)=>{res.set({'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow',
    'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY'});next();});
  app.use(express.json({limit:'256kb'}));
  app.get('/health',(_req,res)=>res.json({ok:true,scope:'synthetic-shadow-device-trial'}));
  app.get('/api/trial/info',(_req,res)=>res.json({scope:'synthetic-shadow-device-trial',farmId:trialFarmId,bootId,email:trialEmail}));
  // Fixed account and bounded global attempt rate; do not send email, use real
  // billing, or allow general account creation.
  let attempts=0,windowStart=Date.now();
  app.post('/api/auth/login',async(req,res)=>{
    if(Date.now()-windowStart>60_000){attempts=0;windowStart=Date.now();}
    if(++attempts>20){res.status(429).json({message:'試験ログイン回数の上限です。1分後に再試行してください。'});return;}
    if(req.body?.email!==trialEmail||typeof req.body?.password!=='string'||req.body.password.length>128){
      res.status(401).json({message:'試験アカウントを確認できません。'});return;}
    try {
      const authenticated=await authenticate(trialEmail,req.body.password);
      if(!authenticated||authenticated.farmId!==trialFarmId||authenticated.role!=='owner'){
        res.status(401).json({message:'試験アカウントを確認できません。'});return;}
      res.json({token:createToken(authenticated),user:authenticated});
    } catch {res.status(503).json({message:'試験アカウントを確認できません。'});}
  });
  // Mount only the existing authenticated sidecar functionality, not the
  // historical inspection or any normal FarmPro routes.
  app.use('/api/animal-uid-migration',(req,res,next)=>{
    if(req.path!=='/shadow'||!['GET','POST'].includes(req.method)){res.status(404).end();return;}next();
  },animalUidMigrationRouter);
  app.use('/api',(_req,res)=>res.status(404).end());
  app.get('/',(_req,res)=>res.sendFile(path.join(dist,'shadow-trial.html')));
  app.use(express.static(dist,{index:false}));
  const port=Number(process.env.PORT||4000);
  const server=app.listen(port,'0.0.0.0');
  const close=async()=>{server.closeAllConnections();await new Promise<void>((resolve)=>server.close(()=>resolve()));await fs.rm(root,{recursive:true,force:true});};
  return {server,close}; // no root, credential or token in logs
}
