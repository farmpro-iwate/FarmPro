import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export type UsageClassification = 'general' | 'test' | 'unreviewed';
export type UsageRosterEntry = {accountId:string;kind:UsageClassification;locked:boolean};
export const isUsageClassification = (v:unknown): v is UsageClassification =>
  v==='general'||v==='test'||v==='unreviewed';
type StoredClassification = Exclude<UsageClassification,'unreviewed'>;
const keyValid=(v:string)=>/^[a-f0-9]{64}$/.test(v);
const FILE='roster-v1.json';
const MAX_BYTES=8*1024*1024;

// Share this operation gate across HTTP analytics, maintenance and the
// best-effort conversion observer. It does not acquire contract/storage locks.
// Like UsageAnalyticsStore, this is a single-process adapter.
const operations=new Map<string,Promise<void>>();
export async function withUsageOperation<T>(root:string,action:()=>Promise<T>):Promise<T>{
  const key=path.resolve(root), prior=operations.get(key)??Promise.resolve();
  let release!:()=>void;
  const turn=new Promise<void>(resolve=>{release=resolve;});
  const tail=prior.then(()=>turn);
  operations.set(key,tail);
  await prior;
  try{return await action();}
  finally{release();if(operations.get(key)===tail)operations.delete(key);}
}

// Explicit operator classifications, not consent or observation data.
// The caller holds withUsageOperation. Store only dedicated HMAC keys and enum values.
export class UsageRosterStore {
  private readonly dir:string;
  constructor(root:string){
    if(!path.isAbsolute(root))throw Error('USAGE_ROSTER_UNAVAILABLE');
    this.dir=path.join(path.resolve(root),'usage-analytics');
  }
  private async checkDir(create:boolean){
    const parent=path.dirname(this.dir);
    if(await fs.realpath(parent)!==parent)throw Error('USAGE_ROSTER_UNAVAILABLE');
    if(create)await fs.mkdir(this.dir,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});
    const stat=await fs.lstat(this.dir);
    if(!stat.isDirectory()||stat.isSymbolicLink()||(stat.mode&0o077))throw Error('USAGE_ROSTER_UNAVAILABLE');
  }
  async read():Promise<Map<string,StoredClassification>>{
    try{
      await this.checkDir(false);
      const file=path.join(this.dir,FILE),stat=await fs.lstat(file);
      if(!stat.isFile()||stat.isSymbolicLink()||stat.size>MAX_BYTES||(stat.mode&0o077))throw Error();
      const v=JSON.parse(await fs.readFile(file,'utf8'));
      if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==2||v.version!==1||
        !v.entries||typeof v.entries!=='object'||Array.isArray(v.entries))throw Error();
      const entries=Object.entries(v.entries);
      if(entries.some(([key,kind])=>!keyValid(key)||(kind!=='general'&&kind!=='test')))throw Error();
      return new Map(entries as [string,StoredClassification][]);
    }catch(e){
      if((e as NodeJS.ErrnoException).code==='ENOENT')return new Map();
      throw Error('USAGE_ROSTER_UNAVAILABLE');
    }
  }
  private async write(entries:Map<string,StoredClassification>){
    const text=JSON.stringify({version:1,entries:Object.fromEntries(entries)});
    if(Buffer.byteLength(text)>MAX_BYTES)throw Error('USAGE_ROSTER_UNAVAILABLE');
    await this.checkDir(true);
    const temp=path.join(this.dir,crypto.randomUUID()+'.roster-tmp');
    try{
      await fs.writeFile(temp,text,{mode:0o600,flag:'wx'});
      await fs.rename(temp,path.join(this.dir,FILE));
    }finally{await fs.unlink(temp).catch(e=>{if(e.code!=='ENOENT')throw e;});}
  }
  async set(key:string,kind:UsageClassification){
    if(!keyValid(key)||!isUsageClassification(kind))throw Error('USAGE_ROSTER_INVALID');
    const entries=await this.read();
    if(kind==='unreviewed'){
      if(!entries.delete(key))return;
    }else{
      if(entries.get(key)===kind)return;
      entries.set(key,kind);
    }
    await this.write(entries);
  }
  async prune(validKeys:ReadonlySet<string>){
    const entries=await this.read();
    let changed=false;
    for(const key of entries.keys())if(!validKeys.has(key)){entries.delete(key);changed=true;}
    if(changed)await this.write(entries);
  }
}
