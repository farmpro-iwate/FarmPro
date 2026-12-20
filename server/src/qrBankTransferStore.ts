import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AuthUser } from './authStore';
import { runtimeRoot, safeId } from './accountLifecycle';
import { currentFarmId, runWithFarm } from './farmContext';
import { writeJson } from './jsonStore';
import { inFarmQueue, readQrLedger, QR_CONTRACT_FILE } from './qrContractLedger';
import { qrBankDestinationFingerprint } from './qrBankInstructions';
import { QR_ADDON_JPY } from './qrCheckoutPreflight';

export type QrBankStatus = 'pending_payment' | 'active' | 'cancelled' | 'expired';
export type QrBankApplication = {
  id: string; farmId: string; userId: string; farmName: string; name: string; email: string;
  amountJpy: number; billing: 'yearly'; status: QrBankStatus;
  createdAt: string; dueAt: string | null;
  confirmedAt?: string; expiresAt?: string; confirmedBy?: string; receivedAmountJpy?: number;
  closedAt?: string; bankDestinationFingerprint?:string;
};
export type QrBankLedger = {
  version: 1; farmId: string; paymentSource: 'bank-transfer'; applications: QrBankApplication[];
};
type Owner = Pick<AuthUser,'id'|'farmId'|'farmName'|'name'|'email'|'role'|'active'|'plan'>;
const timestamp = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));
const textField = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 320;
function eligible(actor: Owner) {
  return actor.active === true && actor.role === 'owner' &&
    (actor.plan === 'standard' || actor.plan === 'pro') &&
    safeId(actor.id) && safeId(actor.farmId) && textField(actor.farmName) && textField(actor.name) &&
    textField(actor.email) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(actor.email);
}
function requireOwner(actor: Owner, farmId = currentFarmId()) {
  if (!eligible(actor) || !farmId || actor.farmId !== farmId) throw new Error('QR_BANK_OWNER_REQUIRED');
}
function isApplication(value: unknown, farmId: string): value is QrBankApplication {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const a = value as Partial<QrBankApplication>;
  if (!safeId(a.id) || a.farmId !== farmId || !safeId(a.userId) ||
      !textField(a.farmName) || !textField(a.name) || !textField(a.email) ||
      a.amountJpy !== QR_ADDON_JPY.yearly || a.billing !== 'yearly' ||
      (a.bankDestinationFingerprint!==undefined&&(typeof a.bankDestinationFingerprint!=='string'||!/^[0-9a-f]{64}$/.test(a.bankDestinationFingerprint))) ||
      !timestamp(a.createdAt) || !(a.dueAt === null || (timestamp(a.dueAt) && Date.parse(a.dueAt) >= Date.parse(a.createdAt)))) return false;
  if (a.status === 'active') {
    return timestamp(a.confirmedAt) && timestamp(a.expiresAt) &&
      Date.parse(a.confirmedAt) >= Date.parse(a.createdAt) &&
      Date.parse(a.expiresAt) > Date.parse(a.confirmedAt) &&
      a.expiresAt === oneYearAfter(new Date(a.confirmedAt)) &&
      safeId(a.confirmedBy) && a.receivedAmountJpy === QR_ADDON_JPY.yearly;
  }
  if (a.status === 'cancelled' || a.status === 'expired') {
    return timestamp(a.closedAt) && Date.parse(a.closedAt) >= Date.parse(a.createdAt) &&
      a.confirmedAt === undefined && a.expiresAt === undefined &&
      a.confirmedBy === undefined && a.receivedAmountJpy === undefined;
  }
  return a.status === 'pending_payment' &&
    a.confirmedAt === undefined && a.expiresAt === undefined &&
    a.confirmedBy === undefined && a.receivedAmountJpy === undefined && a.closedAt === undefined;
}
export function validQrBankLedger(raw: unknown, farmId: string): raw is QrBankLedger {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const r = raw as Partial<QrBankLedger>;
  if (r.version !== 1 || r.paymentSource !== 'bank-transfer' || r.farmId !== farmId ||
      !Array.isArray(r.applications) || r.applications.length < 1 || r.applications.length > 1000) return false;
  const ids = new Set<string>();
  for (let i=0; i<r.applications.length; i++) {
    const a=r.applications[i];
    if (!isApplication(a,farmId) || ids.has(a.id)) return false;
    ids.add(a.id);
    const next=r.applications[i+1];
    if (next && (!isApplication(next,farmId) ||
        Date.parse(next.createdAt) < Date.parse(a.createdAt) ||
        a.status === 'pending_payment' ||
        (a.status === 'active' && Date.parse(a.expiresAt!) > Date.parse(next.createdAt)) ||
        (a.closedAt && Date.parse(a.closedAt) > Date.parse(next.createdAt)))) return false;
  }
  return true;
}
const latest = (ledger: QrBankLedger) => ledger.applications[ledger.applications.length-1];
export function isActiveQrBankContract(actor: Owner, raw: unknown, now = Date.now()): boolean {
  if (!eligible(actor) || !validQrBankLedger(raw,actor.farmId)) return false;
  const a=latest(raw);
  return a.userId === actor.id && a.status === 'active' &&
    Date.parse(a.confirmedAt!) <= now && Date.parse(a.expiresAt!) > now;
}
function oneYearAfter(start: Date) {
  const end = new Date(start);
  end.setUTCFullYear(end.getUTCFullYear()+1);
  return end.toISOString();
}
function applicationDue(now: Date): string|null {
  // Same deadline policy as the base bank payment. Freeze it at application time.
  const days=Number(process.env.FARMPRO_BANK_TRANSFER_DUE_DAYS?.trim() || '');
  if (!Number.isSafeInteger(days) || days < 1 || days > 60) return null;
  const target = new Date(now.getTime()+days*86400000);
  const fmt = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'});
  const parts=Object.fromEntries(fmt.formatToParts(target).map(p=>[p.type,p.value]));
  return new Date(`${parts.year}-${parts.month}-${parts.day}T23:59:59.999+09:00`).toISOString();
}
function effectiveStatus(a: QrBankApplication, now: number): QrBankStatus {
  if (a.status==='pending_payment' && a.dueAt && Date.parse(a.dueAt)<now) return 'expired';
  if (a.status==='active' && Date.parse(a.expiresAt!)<=now) return 'expired';
  return a.status;
}
function view(a: QrBankApplication, now: number) { return {...a,status:effectiveStatus(a,now)}; }
function requireBankLedger(raw: unknown, farmId: string): QrBankLedger {
  if (!validQrBankLedger(raw,farmId)) throw new Error('QR_CONTRACT_REVIEW_REQUIRED');
  return raw;
}
async function persist(ledger: QrBankLedger) {
  if (!validQrBankLedger(ledger,currentFarmId())) throw new Error('QR_LEDGER_INVALID');
  await writeJson(QR_CONTRACT_FILE,ledger);
}
export async function getOwnQrBankApplication(actor: Owner, now = new Date()) {
  requireOwner(actor);
  const raw=await readQrLedger();
  if (raw===undefined) return null;
  const ledger=requireBankLedger(raw,actor.farmId);
  const a=latest(ledger);
  if (a.userId!==actor.id) throw new Error('QR_CONTRACT_REVIEW_REQUIRED');
  return view(a,now.getTime());
}
/** One pending or paid contract at a time; the same lock/file is used by Stripe. */
export async function applyForQrBank(actor: Owner, now = new Date()) {
  requireOwner(actor);
  return inFarmQueue(actor.farmId,async()=>{
    const raw=await readQrLedger();
    const ledger: QrBankLedger=raw===undefined
      ? {version:1,farmId:actor.farmId,paymentSource:'bank-transfer',applications:[]}
      : requireBankLedger(raw,actor.farmId);
    if (ledger.applications.length) {
      const a=latest(ledger);
      if (a.userId!==actor.id) throw new Error('QR_CONTRACT_REVIEW_REQUIRED');
      const status=effectiveStatus(a,now.getTime());
      if (status==='pending_payment') return {application:view(a,now.getTime()),created:false};
      if (status==='active') throw new Error('QR_CONTRACT_ALREADY_ACTIVE');
      // Preserve previous paid record including proof of confirmation. A pending
      // request that expired may be archived, never reactivated or deleted.
      if (a.status==='pending_payment' && status==='expired') {
        ledger.applications[ledger.applications.length-1]={...a,status:'expired',closedAt:now.toISOString()};
      }
    }
    const fingerprint=qrBankDestinationFingerprint();
    const application: QrBankApplication={
      id:crypto.randomUUID(),farmId:actor.farmId,userId:actor.id,farmName:actor.farmName,
      name:actor.name,email:actor.email,amountJpy:QR_ADDON_JPY.yearly,billing:'yearly',
      status:'pending_payment',createdAt:now.toISOString(),dueAt:applicationDue(now),
      ...(fingerprint?{bankDestinationFingerprint:fingerprint}:{}),
    };
    ledger.applications.push(application);
    await persist(ledger);
    return {application,created:true};
  });
}
export async function cancelPendingQrBank(actor: Owner, id: string, now = new Date()) {
  requireOwner(actor);
  return inFarmQueue(actor.farmId,async()=>{
    const ledger=requireBankLedger(await readQrLedger(),actor.farmId);
    const a=latest(ledger);
    if (a.userId!==actor.id || a.id!==id) throw new Error('QR_BANK_APPLICATION_NOT_FOUND');
    if (a.status==='cancelled') return view(a,now.getTime());
    if (effectiveStatus(a,now.getTime())!=='pending_payment') throw new Error('QR_BANK_NOT_PENDING');
    const updated={...a,status:'cancelled' as const,closedAt:now.toISOString()};
    ledger.applications[ledger.applications.length-1]=updated;
    await persist(ledger);return updated;
  });
}
/** Only caller following operator permission + explicit receipt confirmation
 * may call this. Revalidate the live eligible owner and exact application. */
export async function confirmQrBankPayment(
  farmId: string, id: string, operatorId: string,
  receivedAmountJpy: number, lookup: (id:string)=>Promise<Owner|null>,
  now = new Date(),
) {
  if (!safeId(farmId) || !safeId(id) || !safeId(operatorId) || receivedAmountJpy!==QR_ADDON_JPY.yearly) throw new Error('QR_BANK_INVALID_CONFIRMATION');
  return inFarmQueue(farmId,()=>runWithFarm(farmId,async()=>{
    const ledger=requireBankLedger(await readQrLedger(),farmId);
    const a=latest(ledger);
    if (a.id!==id) throw new Error('QR_BANK_APPLICATION_NOT_FOUND');
    const owner=await lookup(a.userId);
    if (!owner || owner.id!==a.userId || owner.farmId!==farmId) throw new Error('QR_BANK_OWNER_REQUIRED');
    requireOwner(owner,farmId);
    const status=effectiveStatus(a,now.getTime());
    if (status==='active') return {application:view(a,now.getTime()),alreadyActive:true};
    if (status!=='pending_payment') throw new Error('QR_BANK_NOT_PENDING');
    const updated: QrBankApplication={...a,status:'active',confirmedAt:now.toISOString(),
      expiresAt:oneYearAfter(now),confirmedBy:operatorId,receivedAmountJpy};
    ledger.applications[ledger.applications.length-1]=updated;
    await persist(ledger);return {application:updated,alreadyActive:false};
  }));
}
/** Operator-only consumer. Reads farm-scoped records without creating files. */
export async function listQrBankApplications(now = new Date()) {
  const dir=path.join(runtimeRoot(),'farms');
  let entries: import('node:fs').Dirent[];
  try { entries=await fs.readdir(dir,{withFileTypes:true}); }
  catch(error) { if((error as NodeJS.ErrnoException).code==='ENOENT') return [];throw error; }
  const result: QrBankApplication[]=[];
  for (const entry of entries) {
    if (!entry.isDirectory() || !safeId(entry.name)) continue;
    const raw=await runWithFarm(entry.name,readQrLedger);
    if (!raw || typeof raw!=='object' || (raw as Partial<QrBankLedger>).paymentSource!=='bank-transfer') continue;
    const ledger=requireBankLedger(raw,entry.name);
    result.push(...ledger.applications.map(a=>view(a,now.getTime())));
  }
  return result.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
}
