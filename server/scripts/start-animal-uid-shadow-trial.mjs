import { startAnimalUidTrial } from '../src/animalUidShadowTrialApp.ts';
const {server,close}=await startAnimalUidTrial();
await new Promise((resolve,reject)=>{
  if (server.listening) resolve(); else {server.once('listening',resolve);server.once('error',reject);}
});
console.log('FarmPro isolated animal UID trial ready');
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>void close().finally(()=>process.exit(0)));
