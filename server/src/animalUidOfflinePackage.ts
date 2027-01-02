/**
 * Operator-only OFFLINE package preparation for approved legacy farm IDs.
 * NEVER installed as an API, worker or ordinary application start command.
 * Source is a detached export; no source/live file is ever modified. Output
 * goes to a NEW directory on independently mounted storage. CUTOVER is a
 * different operation and is intentionally not implemented by this command.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { constants } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { planOfflineUidPackage } from './animalUidExecution';

type Manifest=Record<string,string>;
type Request={sourceDir:string;outputRoot:string;approvalRaw:string;reviewedHistoryRaw:string;signature:string;reviewPublicKey:string;trustedKeySha256:string;approvedSha256:string;deviceExports:{pc:string;phone:string}};
type Approval={format:'farmpro-uid-offline-package-approval-v1';purpose:'prepare-only';farmId:string;ownerId:string;operationId:string;issuedAt:string;expiresAt:string;deviceRawSha256:{pc:string;phone:string};reviewedRelatedHistorySha256:string;ownerVerified:boolean;relatedHistoryVerified:boolean;approval:unknown};
const ledgers=['calves-sync.json','cattle-record-sync.json'] as const;
const maxFile=32*1024*1024,maxTotal=128*1024*1024;
const sha=(x:string|Buffer)=>crypto.createHash('sha256').update(x).digest('hex');
const isSha=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const safe=(x:unknown):x is string=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(x);
const fail=():never=>{throw Error('UID_OFFLINE_PACKAGE_REJECTED');};
const inside=(child:string,parent:string)=>child===parent||child.startsWith(parent+path.sep);
const reserved=/^animal-uid-execution|\.uid-execution\.tmp$/;
const validName=(n:string)=>/^[a-zA-Z0-9][a-zA-Z0-9_.-]*\.json$/.test(n)&&!reserved.test(n);
const same=(a:Manifest,b:Manifest)=>Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>Object.prototype.hasOwnProperty.call(b,k)&&a[k]===b[k]);
async function directory(p:string){
  if(!path.isAbsolute(p)||path.resolve(p)!==p||await fs.realpath(p)!==p) return fail();
  const s=await fs.lstat(p);
  if(!s.isDirectory()||s.isSymbolicLink())return fail();
  return s;
}
async function raw(p:string,limit=maxFile){
  const fd=await fs.open(p,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const s=await fd.stat();if(!s.isFile()||s.nlink!==1||s.size>limit)return fail();
    const b=await fd.readFile();if(b.length!==s.size||b.length>limit)return fail();
    return b;
  }finally{await fd.close();}
}
async function readTree(dir:string){
  await directory(dir);
  const names=(await fs.readdir(dir)).sort();
  if(names.length>1000||!names.every(validName)||!ledgers.every(n=>names.includes(n)))return fail();
  const files=new Map<string,Buffer>();const manifest:Manifest=Object.create(null);let total=0;
  for(const n of names){
    const b=await raw(path.join(dir,n));total+=b.length;if(total>maxTotal)return fail();
    // Reject invalid UTF-8 and invalid JSON even in unrelated files.
    const s=new TextDecoder('utf-8',{fatal:true}).decode(b);JSON.parse(s);
    files.set(n,b);manifest[n]=sha(b);
  }
  return {files,manifest};
}
async function syncedFile(p:string,b:Buffer|string){
  const fd=await fs.open(p,'wx',0o600);
  try{await fd.writeFile(b);await fd.sync();}finally{await fd.close();}
}
async function syncDir(p:string){const fd=await fs.open(p,'r');try{await fd.sync();}finally{await fd.close();}}
async function writeTree(dir:string,files:Map<string,Buffer>,expected:Manifest){
  await fs.mkdir(dir,{mode:0o700});
  for(const [n,b] of files)await syncedFile(path.join(dir,n),b);
  await syncDir(dir);
  if(!same((await readTree(dir)).manifest,expected))return fail();
}
function approved(q:Request){
  if(!q||typeof q.approvalRaw!=='string'||Buffer.byteLength(q.approvalRaw)>256*1024||
    !isSha(q.approvedSha256)||sha(q.approvalRaw)!==q.approvedSha256||
    typeof q.reviewPublicKey!=='string'||q.reviewPublicKey.length>8192||!isSha(q.trustedKeySha256)||
    typeof q.signature!=='string'||!/^[A-Za-z0-9+/]{86}==$/.test(q.signature))return fail();
  const key=crypto.createPublicKey(q.reviewPublicKey);
  if(key.asymmetricKeyType!=='ed25519'||sha(key.export({type:'spki',format:'der'}))!==q.trustedKeySha256||
    !crypto.verify(null,Buffer.from(q.approvalRaw),key,Buffer.from(q.signature,'base64')))return fail();
  const a=JSON.parse(q.approvalRaw) as Approval;
  const start=Date.parse(a?.issuedAt),end=Date.parse(a?.expiresAt),now=Date.now();
  if(a?.format!=='farmpro-uid-offline-package-approval-v1'||a.purpose!=='prepare-only'||!safe(a.farmId)||!safe(a.ownerId)||!safe(a.operationId)||
    !Number.isFinite(start)||!Number.isFinite(end)||new Date(start).toISOString()!==a.issuedAt||new Date(end).toISOString()!==a.expiresAt||
    start>now||end<=now||end-start>30*60*1000||a.ownerVerified!==true||a.relatedHistoryVerified!==true||
    !isSha(a.reviewedRelatedHistorySha256)||typeof q.reviewedHistoryRaw!=='string'||Buffer.byteLength(q.reviewedHistoryRaw)>maxFile||sha(q.reviewedHistoryRaw)!==a.reviewedRelatedHistorySha256||!q.deviceExports||
    !['pc','phone'].every(k=>{const d=k as 'pc'|'phone';return typeof q.deviceExports[d]==='string'&&Buffer.byteLength(q.deviceExports[d])<=maxFile&&isSha(a.deviceRawSha256?.[d])&&sha(q.deviceExports[d])===a.deviceRawSha256[d];}))return fail();
  const review=JSON.parse(q.reviewedHistoryRaw);
  if(review?.format!=='farmpro-uid-related-history-review-v1'||review.farmId!==a.farmId||
    review.ownerId!==a.ownerId||review.operationId!==a.operationId||review.result!=='eligible'||
    !Array.isArray(review.findings)||review.findings.length===0)return fail();
  return a;
}
async function preflight(q:Request){
  const a=approved(q);
  const [source,output]=await Promise.all([directory(q.sourceDir),directory(q.outputRoot)]);
  const runtime=path.resolve(process.env.FARMPRO_DATA_DIR?.trim()||path.join(process.cwd(),'data'));
  // This is a detached copy, not the active runtime tree; do not use any
  // directory under Render's normal persistent mount for output or input.
  if(path.basename(q.sourceDir)!==a.farmId||inside(q.sourceDir,runtime)||inside(q.outputRoot,runtime)||
    inside(q.sourceDir,'/var/data')||inside(q.outputRoot,'/var/data')||
    inside(q.outputRoot,q.sourceDir)||inside(q.sourceDir,q.outputRoot)||source.dev===output.dev||
    (output.mode&0o077)!==0)return fail();
  const before=await readTree(q.sourceDir);
  const original=Object.fromEntries(ledgers.map(n=>[n,before.files.get(n)!.toString('utf8')])) as Record<typeof ledgers[number],string>;
  const planned=planOfflineUidPackage({approvalRaw:JSON.stringify(a.approval),farmId:a.farmId,ownerId:a.ownerId,
    operationId:a.operationId,original,manifest:before.manifest,deviceExports:q.deviceExports});
  const after=new Map(before.files);
  for(const n of ledgers)after.set(n,Buffer.from(planned.replacement[n]));
  if(!same(Object.fromEntries([...after].map(([n,b])=>[n,sha(b)])),planned.after))return fail();
  if(!same((await readTree(q.sourceDir)).manifest,before.manifest))return fail();
  return {a,before,after,planned};
}
/** Read-only validation, including the signed scope and complete device evidence. */
export async function previewOfflineUidPackage(q:Request){
  const p=await preflight(q);
  return {before:p.before.manifest,after:p.planned.after,changes:p.planned.changes};
}
/** One exclusive operation directory; no reuse, overwrite, or auto-cutover. */
export async function prepareOfflineUidPackage(q:Request){
  const p=await preflight(q);
  const dest=path.join(q.outputRoot,'uid-package-'+p.a.operationId);
  // Revalidate the authorization before creating even the new package.
  approved(q);
  await fs.mkdir(dest,{mode:0o700});await syncDir(q.outputRoot);
  // An interrupted run remains private, incomplete, and unusable. It cannot
  // be retried with the same operation ID; obtain a new reviewed approval.
  await writeTree(path.join(dest,'original'),p.before.files,p.before.manifest);
  await writeTree(path.join(dest,'migrated'),p.after,p.planned.after);
  if(!same((await readTree(q.sourceDir)).manifest,p.before.manifest))return fail();
  // Final revalidation catches expiration during copying, and unexpected
  // mutation of the pinned approval/device evidence.
  approved(q);
  const manifest=JSON.stringify({format:'farmpro-uid-offline-package-v1',status:'prepared-not-installed',
    farmId:p.a.farmId,ownerId:p.a.ownerId,operationId:p.a.operationId,approvalSha256:q.approvedSha256,signatureSha256:sha(q.signature),
    before:p.before.manifest,after:p.planned.after,changes:p.planned.changes});
  await syncedFile(path.join(dest,'approval.json'),q.approvalRaw);
  await syncedFile(path.join(dest,'approval.sig'),q.signature);
  await syncedFile(path.join(dest,'related-history-review.json'),q.reviewedHistoryRaw);
  await syncedFile(path.join(dest,'manifest.json'),manifest);await syncDir(dest);
  await syncedFile(path.join(dest,'COMPLETE'),sha(manifest));await syncDir(dest);
  await syncDir(q.outputRoot);
  return {status:'prepared-not-installed' as const,manifestSha256:sha(manifest),operationId:p.a.operationId};
}
/**
 * Independent read-only verification for a previously prepared package.
 * The expected manifest digest must be retained outside the package.
 * This does not confer install permission, even after successful verification.
 */
export async function verifyPreparedOfflineUidPackage(dest:string,expectedManifestSha256:string){
  if(!isSha(expectedManifestSha256))return fail();
  await directory(dest);
  const expectedNames=['COMPLETE','approval.json','approval.sig','manifest.json','migrated','original','related-history-review.json'];
  if(JSON.stringify((await fs.readdir(dest)).sort())!==JSON.stringify(expectedNames))return fail();
  const meta=await raw(path.join(dest,'manifest.json'),1024*1024);
  if(sha(meta)!==expectedManifestSha256||(await raw(path.join(dest,'COMPLETE'),64)).toString()!==expectedManifestSha256)return fail();
  const m=JSON.parse(meta.toString('utf8'));
  if(m?.format!=='farmpro-uid-offline-package-v1'||m.status!=='prepared-not-installed'||!safe(m.operationId)||
    path.basename(dest)!=='uid-package-'+m.operationId||!isSha(m.approvalSha256))return fail();
  const aRaw=await raw(path.join(dest,'approval.json'),256*1024);
  if(sha(aRaw)!==m.approvalSha256||sha(await raw(path.join(dest,'approval.sig'),88))!==m.signatureSha256)return fail();
  const a=JSON.parse(aRaw.toString('utf8'));
  if(a.farmId!==m.farmId||a.ownerId!==m.ownerId||a.operationId!==m.operationId||
    sha(await raw(path.join(dest,'related-history-review.json')))!==a.reviewedRelatedHistorySha256||
    !same(a.approval.cloudManifest,m.before))return fail();
  if(!same((await readTree(path.join(dest,'original'))).manifest,m.before)||
    !same((await readTree(path.join(dest,'migrated'))).manifest,m.after))return fail();
  return {status:'verified-not-installed' as const,operationId:m.operationId,manifestSha256:expectedManifestSha256};
}
// Trusted operator launches a new process with an explicitly enabled private
// config file. No tokens/data are accepted on a public route or written to logs.
// The key fingerprint and approval digest must come from an independent
// trusted operator channel, not the package request or its signer alone.
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  (async()=>{
    if(process.env.FARMPRO_UID_OFFLINE_PREPARE!=='true'||process.argv.length!==4||
      !['preview','prepare','verify'].includes(process.argv[2]))return fail();
    if(process.argv[2]==='verify'){
      console.log(JSON.stringify(await verifyPreparedOfflineUidPackage(path.resolve(process.argv[3]),process.env.FARMPRO_UID_PACKAGE_MANIFEST_SHA256??'')));
      return;
    }
    const config=JSON.parse((await raw(path.resolve(process.argv[3]),3*maxFile+1024*1024)).toString('utf8'));
    if(!config||typeof config!=='object')return fail();
    const q:Request={...config,trustedKeySha256:process.env.FARMPRO_UID_REVIEW_KEY_SHA256,
      approvedSha256:process.env.FARMPRO_UID_APPROVAL_SHA256};
    if(process.argv[2]==='preview'){
      const result=await previewOfflineUidPackage(q);
      console.log(JSON.stringify({status:'validated-not-installed',files:Object.keys(result.before).length,changes:result.changes.length}));
    }else console.log(JSON.stringify(await prepareOfflineUidPackage(q)));
  })().catch(()=>{console.error('UID offline package rejected; no live data was installed');process.exitCode=1;});
}
