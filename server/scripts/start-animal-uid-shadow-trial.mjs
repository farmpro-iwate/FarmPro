// Test branch only. The Free application uses browser-local IndexedDB.
// No normal server startup, registration, mail, billing, push, migration or analytics routes.
import express from 'express';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {createPasswordHash,authenticate,createToken,verifyToken} from '../src/authStore.ts';
const password=process.env.FARMPRO_SHADOW_TRIAL_PASSWORD;
if(process.env.FARMPRO_SHADOW_TRIAL_SERVER!=='true'||!password||password.length<16||password.length>128)throw Error('Isolated trial opt-in required');
const dist=fileURLToPath(new URL('../../client/dist-shadow-trial',import.meta.url));
await fs.access(path.join(dist,'shadow-trial.html'));
const root=await fs.mkdtemp(path.join(os.tmpdir(),'farmpro-calf-medication-trial-'));
process.env.FARMPRO_DATA_DIR=root;
process.env.FARMPRO_AUTH_SECRET=crypto.randomBytes(32).toString('hex');
const email='animal-uid-trial@example.invalid',farmId='synthetic-calf-medication-free-trial';
const user={id:'synthetic-medication-owner',farmId,farmName:'架空農場・子牛投薬試験',name:'試験管理者',email,role:'owner',plan:'free',active:true,...createPasswordHash(password)};
await fs.writeFile(path.join(root,'users.json'),JSON.stringify([user]),{flag:'wx',mode:0o600});
const app=express();app.disable('x-powered-by');
app.use((_req,res,next)=>{res.set({'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"});next();});
app.use(express.json({limit:'16kb'}));
app.get(['/health','/api/health'],(_req,res)=>res.json({ok:true,scope:'synthetic-calf-medication-free-trial'}));
let attempts=0,windowStart=Date.now();
app.post('/api/auth/login',async(req,res)=>{
 if(Date.now()-windowStart>60000){attempts=0;windowStart=Date.now();}
 if(++attempts>30){res.status(429).json({message:'1分後にお試しください。'});return;}
 if(req.body?.email!==email||typeof req.body?.password!=='string'||req.body.password.length>128){res.status(401).json({message:'試験アカウントを確認してください。'});return;}
 try{const a=await authenticate(email,req.body.password);if(!a||a.farmId!==farmId||a.plan!=='free'){res.status(401).json({message:'試験アカウントを確認してください。'});return;}
 res.json({token:createToken(a),user:a});}catch{res.status(503).json({message:'試験環境で認証できませんでした。'});}
});
app.get('/api/auth/me',async(req,res)=>{try{const token=(req.get('authorization')||'').match(/^Bearer (.+)$/)?.[1];const a=token&&await verifyToken(token,{readOnly:true});if(!a||a.farmId!==farmId||a.plan!=='free'){res.status(401).end();return;}res.json({user:a});}catch{res.status(503).end();}});
app.use('/api',(_req,res)=>res.status(404).json({message:'隔離試験では利用できません。'}));
app.get('/sw.js',(_req,res)=>res.status(404).end());
app.use(express.static(dist,{index:false}));
app.get('*',(_req,res)=>res.sendFile(path.join(dist,'shadow-trial.html')));
const server=app.listen(Number(process.env.PORT||4000),'0.0.0.0',()=>console.log('FarmPro isolated Free calf medication trial ready'));
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{server.closeAllConnections();server.close(()=>void fs.rm(root,{recursive:true,force:true}).finally(()=>process.exit(0)));});
