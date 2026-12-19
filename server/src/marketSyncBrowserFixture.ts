import express from 'express';
import {runWithFarm} from './farmContext';
import {marketBenchmarkSyncRouter} from './routes/marketBenchmarkSync';
const app=express();app.use(express.json());
const tokens:Record<string,{farmId:string,plan:string}>={'test-a':{farmId:'isolated-farm-a',plan:'standard'},'test-b':{farmId:'isolated-farm-b',plan:'standard'},'test-free':{farmId:'isolated-farm-free',plan:'free'}};
app.use('/api/market-benchmarks/record-sync',(req,res,next)=>{
 const token=req.header('Authorization')?.replace('Bearer ','')||'';const user=tokens[token];
 if(!user){res.sendStatus(401);return;}
 res.locals.authUser={...user,id:'fixture-user',active:true,role:'owner'};
 return runWithFarm(user.farmId,next);
},marketBenchmarkSyncRouter);
app.listen(18181,'127.0.0.1',()=>console.log('fixture ready'));
