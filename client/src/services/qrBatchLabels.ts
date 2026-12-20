import { getQrPenManagementSnapshot, isQrPenSessionCurrent, type QrPenManagementSnapshot, type QrPenSession } from './qrPenManagementApi';
import { buildFarmProQrLabelUrl } from '../utils/qrLabelPayload';
import { createFarmProQrMatrix, qrMatrixToSvgPath } from '../utils/qrCodeMatrix';

export type QrBatchKind = 'pen' | 'cattle' | 'calf';
export type QrBatchRef = {kind:QrBatchKind; recordId:string};
export type QrBatchGroup = QrBatchKind | 'growing';
export type QrBatchSubject = QrBatchRef & {label:string; identity:string; group:QrBatchGroup};
export type QrBatchLabel = QrBatchSubject & {path:string};
export type QrBatchView = {session:QrPenSession; subjects:QrBatchSubject[]; issued:Set<string>; revision:string; excludedCount:number; unavailableGrowingCount?:number};
export const MAX_QR_BATCH = 500;
export const QR_LABELS_PER_PAGE = 6;
export const qrBatchKey = (r:QrBatchRef) => r.kind + ':' + r.recordId;
const real = (v:string) => Boolean(v && !/^TEMP-/i.test(v));

/** Only current, server/device-verified animals are eligible. */
export function qrBatchSubjects(snapshot:QrPenManagementSnapshot):QrBatchSubject[] {
  const pens:QrBatchSubject[] = snapshot.pens.map(p => ({
    kind:'pen', group:'pen', recordId:p.id, label:p.name, identity:JSON.stringify([p.id,p.name]),
  }));
  const animals:QrBatchSubject[] = snapshot.animals.filter(a=>a.canPlace).map(a => ({
    kind:a.kind, group:a.kind==='cattle'&&a.stage==='育成牛'?'growing':a.kind, recordId:a.id, label:[real(a.earTag) ? '耳標 ' + a.earTag : '', a.name].filter(Boolean).join('　'),
    identity:JSON.stringify([a.id,a.localId,a.syncId,a.animalUid ?? '',a.earTag,a.identificationNumber,a.name,a.birthday,a.sex]),
  }));
  const rank:Record<QrBatchGroup,number>={cattle:0,growing:1,calf:2,pen:3};
  return [...pens,...animals].sort((a,b)=>rank[a.group]-rank[b.group] || a.label.localeCompare(b.label,'ja',{numeric:true}));
}
export function qrBatchPages<T>(labels:readonly T[]):T[][] {
  const pages:T[][]=[];
  for (let i=0;i<labels.length;i+=QR_LABELS_PER_PAGE) pages.push(labels.slice(i,i+QR_LABELS_PER_PAGE));
  return pages;
}

function validRef(value:unknown):value is QrBatchRef {
  if (!value || typeof value !== 'object') return false;
  const s=value as Partial<QrBatchRef>;
  return (s.kind==='pen'||s.kind==='cattle'||s.kind==='calf') && typeof s.recordId==='string' &&
    (s.kind==='pen' ? /^[0-9a-f-]{36}$/i.test(s.recordId) : /^qra1_[a-f0-9]{64}$/.test(s.recordId));
}
function assertOwner(session:QrPenSession) {
  if (session.role !== 'owner' || !isQrPenSessionCurrent(session)) throw new Error('ログイン先と農場代表者の権限を確認してください。');
}
async function request(session:QrPenSession, action:'print-state'|'batch-issue'|'batch-print', signal?:AbortSignal, body?:unknown):Promise<unknown> {
  assertOwner(session);
  const response=await fetch('/api/qr-management/labels/'+action,{
    method:body?'POST':'GET', cache:'no-store', redirect:'error',
    headers:{Authorization:'Bearer '+session.token,...(body?{'Content-Type':'application/json'}:{})},
    signal,...(body?{body:JSON.stringify(body)}:{}),
  });
  assertOwner(session);
  if (!response.ok) throw new Error(response.status===403?'QR管理試用版と農場代表者の権限が必要です。':
    response.status===409?'発行対象または発行状態が変わりました。今回の操作は行っていません。最新の一覧をご確認ください。':
    'QRの発行状態を確認できませんでした。');
  const result:unknown=await response.json();
  assertOwner(session);
  return result;
}
export async function loadQrBatchView(signal?:AbortSignal):Promise<QrBatchView> {
  const snapshot=await getQrPenManagementSnapshot(signal);
  const session=snapshot.session;
  const body=await request(session,'print-state',signal) as {subjects?:unknown;revision?:unknown};
  if (!Array.isArray(body?.subjects)||!body.subjects.every(validRef)||typeof body.revision!=='string'||!/^[a-f0-9]{64}$/.test(body.revision)) throw new Error('発行済みのQR一覧を確認できませんでした。');
  return {session,subjects:qrBatchSubjects(snapshot),issued:new Set(body.subjects.map(qrBatchKey)),revision:body.revision,excludedCount:snapshot.excludedCount,unavailableGrowingCount:snapshot.unavailableGrowingCount};
}
/** Revalidate the selection just before the atomic request. Normal printing
 * never rotates a token; explicit rotation requires a confirmed issued selection. */
export async function issueQrBatch(session:QrPenSession, selected:readonly QrBatchSubject[], signal?:AbortSignal,
  options?:{issued:ReadonlySet<string>;revision:string;mode:'print'|'rotate'}):Promise<QrBatchLabel[]> {
  assertOwner(session);
  const keys=new Set(selected.map(qrBatchKey));
  if (!keys.size||keys.size!==selected.length||keys.size>MAX_QR_BATCH) throw new Error('発行対象を選び直してください（500件まで）。');
  const snapshot=await getQrPenManagementSnapshot(signal);
  if (snapshot.session.token!==session.token||snapshot.session.userId!==session.userId||snapshot.session.farmId!==session.farmId)
    throw new Error('ログイン先の農場が変更されました。発行は中止しました。');
  const now=new Map(qrBatchSubjects(snapshot).map(p=>[qrBatchKey(p),p]));
  if (selected.some(s=>now.get(qrBatchKey(s))?.identity!==s.identity||now.get(qrBatchKey(s))?.group!==s.group))
    throw new Error('台帳または牛房の情報が変わりました。発行は中止しました。最新の一覧をご確認ください。');
  if (signal?.aborted) throw new Error('QR発行を中止しました。');
  const refs=selected.map(({kind,recordId})=>({kind,recordId,issued:options?.issued.has(qrBatchKey({kind,recordId}))??false}));
  const special=options&& (options.mode==='rotate'||refs.some(r=>r.issued));
  if(options?.mode==='rotate'&&refs.some(r=>!r.issued))throw new Error('発行済みQRのみ選んでください。');
  const body=await request(session,special?'batch-print':'batch-issue',signal,special?
    {subjects:refs,mode:options?.mode,revision:options?.revision}:
    {subjects:refs.map(({kind,recordId})=>({kind,recordId}))}) as {labels?:unknown};
  if (!Array.isArray(body?.labels)||body.labels.length!==selected.length) throw new Error('一括発行の結果を確認できませんでした。');
  const paths=new Map<string,string>(); const tokens=new Set<string>();
  for (const row of body.labels) {
    if (!validRef(row)) throw new Error('QR発行結果を確認できませんでした。');
    const token=(row as QrBatchRef & {token?:unknown}).token;
    const key=qrBatchKey(row);
    if (!keys.has(key)||paths.has(key)||typeof token!=='string'||tokens.has(token)) throw new Error('QR発行結果を確認できませんでした。');
    tokens.add(token);
    paths.set(key,qrMatrixToSvgPath(createFarmProQrMatrix(buildFarmProQrLabelUrl(token))));
  }
  assertOwner(session);
  // Keep only the printable SVG paths in this screen's memory, not the raw
  // token or a label cache in persistent browser storage.
  return selected.map(s=>({...s,path:paths.get(qrBatchKey(s))!}));
}
