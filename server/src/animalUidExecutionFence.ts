// The new execution path is deliberately restricted to synthetic isolated farms.
// Existing production farms never consult this experimental journal.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { constants } from 'node:fs';
import { spawn } from 'node:child_process';
export const uidExecutionFarm = (farmId: string) => /^synthetic-uid-execution-[a-z0-9-]{1,64}$/.test(farmId);
export const uidExecutionJournal = 'animal-uid-execution-journal.json';
export async function assertUidExecutionNotPending(root: string, farmId: string) {
  if (!uidExecutionFarm(farmId)) return;
  try {
    const file = path.join(root, 'farms', farmId, uidExecutionJournal);
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024 * 1024) throw Error();
    const journal = JSON.parse(await fs.readFile(file, 'utf8'));
    if (journal?.format !== 'farmpro-uid-execution-journal-v1' || journal.farmId !== farmId ||
        !['committed', 'rolled-back'].includes(journal.phase)) throw Error();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw new Error('ANIMAL_UID_EXECUTION_PENDING');
  }
}

// Linux flock locks the shared open-file description, not the short-lived
// helper process. The parent FD holds it until close, including SIGKILL.
// Never unlink this inode: a second process could otherwise lock a new inode.
export const uidExecutionKernelLock = 'animal-uid-execution.kernel-lock';
export async function acquireUidExecutionProcessLock(root:string,farmId:string) {
  if(!uidExecutionFarm(farmId))return undefined;
  if(process.platform!=='linux'||process.env.FARMPRO_ANIMAL_UID_EXECUTION_ISOLATED!=='true'||
      process.env.FARMPRO_ANIMAL_UID_EXECUTION_FARM!==farmId||
      path.dirname(root)!==await fs.realpath(os.tmpdir())||!path.basename(root).startsWith('farmpro-uid-execution-'))
    throw Error('ANIMAL_UID_EXECUTION_DISABLED');
  const dir=path.join(root,'farms',farmId);
  for(const p of [root,path.join(root,'farms'),dir]){
    const s=await fs.lstat(p);
    if(!s.isDirectory()||s.isSymbolicLink()||await fs.realpath(p)!==p)throw Error('ANIMAL_UID_EXECUTION_INVALID');
  }
  const markerPath=path.join(root,'farmpro-uid-execution-isolated.json');
  const markerStat=await fs.lstat(markerPath);
  if(!markerStat.isFile()||markerStat.isSymbolicLink()||markerStat.size>4096)throw Error('ANIMAL_UID_EXECUTION_INVALID');
  const marker=JSON.parse(await fs.readFile(markerPath,'utf8'));
  if(marker?.format!=='farmpro-uid-execution-isolated-v1'||marker.farmId!==farmId)throw Error('ANIMAL_UID_EXECUTION_DISABLED');
  const target=path.join(dir,uidExecutionKernelLock);
  const fd=await fs.open(target,constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW,0o600);
  try{
    const st=await fd.stat();
    if(!st.isFile()||st.nlink!==1||st.size!==0)throw Error('ANIMAL_UID_EXECUTION_INVALID');
    await new Promise<void>((resolve,reject)=>{
      const child=spawn('/usr/bin/flock',['-n','-E','75','3'],{stdio:['ignore','ignore','ignore',fd.fd]});
      child.once('error',()=>reject(Error('ANIMAL_UID_EXECUTION_LOCK_UNAVAILABLE')));
      child.once('exit',code=>code===0?resolve():reject(Error(code===75?'ANIMAL_UID_EXECUTION_BUSY':'ANIMAL_UID_EXECUTION_LOCK_UNAVAILABLE')));
    });
    const live=await fs.lstat(target);
    if(live.ino!==st.ino||live.dev!==st.dev||live.nlink!==1)throw Error('ANIMAL_UID_EXECUTION_INVALID');
    return fd;
  }catch(e){await fd.close();throw e;}
}
