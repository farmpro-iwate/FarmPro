import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {CssBaseline,ThemeProvider,createTheme} from '@mui/material';
import {MemoryRouter} from 'react-router-dom';
import {getStoredAuthUser,getAuthToken,login} from './services/authClient';
import {normalizeFeedDocumentCandidate,validateFeedDocumentLine,type FeedDocumentCandidate,type FeedDocumentSelection} from './utils/feedDocumentImport';
import {FeedDocumentImport} from './components/FeedDocumentImport';
type Kind='unknown'|'explicit';
function Trial(){
 const [user,setUser]=useState(getStoredAuthUser());const [password,setPassword]=useState('');const [err,setErr]=useState('');const [busy,setBusy]=useState(false);
 const [kind,setKind]=useState<Kind>('unknown');const [result,setResult]=useState<FeedDocumentCandidate|null>(null);const [raw,setRaw]=useState('');const [applied,setApplied]=useState('');const [done,setDone]=useState<Kind[]>([]);
 const allowed=user?.farmId==='synthetic-calf-medication-free-trial'&&Boolean(getAuthToken());
 async function authenticate(){setBusy(true);setErr('');try{setUser(await login('animal-uid-trial@example.invalid',password));setPassword('');}catch(e){setErr(String((e as Error).message));}finally{setBusy(false);}}
 async function run(k:Kind){if(busy||done.includes(k)||!allowed)return;setBusy(true);setErr('');setApplied('');setKind(k);setResult(null);setRaw('');try{
  const response=await fetch('/api/acceptance/feed-ai/'+k,{method:'POST',headers:{Authorization:'Bearer '+getAuthToken(),'Content-Type':'application/json'},body:'{}'});
  const payload=await response.json();if(!response.ok||payload.source!=='ai')throw Error(payload.message||'実AI応答なし');
  setRaw(JSON.stringify(payload.candidate,null,2));
  setResult(normalizeFeedDocumentCandidate(payload.candidate));setDone(prev=>[...prev,k]);
 }catch(e){setErr(String((e as Error).message));}finally{setBusy(false);}}
 const lineIndex=result?.lines.findIndex(x=>x.kind==='feed')??-1;
 const selection:FeedDocumentSelection|undefined=result&&lineIndex>=0?{candidate:result,lineIndex,sessionId:'isolated-fixture-'+kind}:undefined;
 const validation=result&&lineIndex>=0?validateFeedDocumentLine(result,lineIndex):null;
 return <main style={{padding:24,maxWidth:900,margin:'auto'}}><h1>納品書・請求書 実AI読取（架空2帳票のみ）</h1><p>本番・在庫・経費保存なし。固定帳票のAI解析だけ実行。各帳票1回まで。</p>
 {!allowed?<form onSubmit={e=>{e.preventDefault();void authenticate();}}><p>試験専用アカウント animal-uid-trial@example.invalid</p><label>試験パスワード <input type="password" value={password} onChange={e=>setPassword(e.target.value)} autoComplete="current-password"/></label><button disabled={busy||!password}>試験ログイン</button></form>:<><p>試験アカウント認証済み</p><button disabled={busy||done.includes('unknown')} onClick={()=>void run('unknown')}>A：金額区分不明の納品書を実AI読取</button>　<button disabled={busy||done.includes('explicit')} onClick={()=>void run('explicit')}>B：税抜明記の請求書を実AI読取</button></>}
 {busy&&<p role="status">実行中…</p>}{err&&<p role="alert">{err}</p>}
 {result&&<><h2>実AI応答・正規化候補</h2><p>伝票番号：{result.documentNumber} ／ 発行日：{result.issueDate} ／ 納品日：{result.deliveryDate} ／ 仕入先：{result.supplier}</p><pre style={{whiteSpace:'pre-wrap'}}>{raw}</pre><p>初期検証：{validation?.input?'候補入力可':'候補入力不可'}　{validation?.errors.join(' / ')}</p>{selection&&<FeedDocumentImport key={kind} initialSelection={selection} onApply={s=>{const v=validateFeedDocumentLine(s.candidate,s.lineIndex);setApplied(v.input?JSON.stringify(v.input):'入力不可');}} buttonLabel="実際の確認画面を開く"/>}{applied&&<p role="status">入力欄相当の候補（保存なし）：{applied}</p>}</>}
 </main>
}
createRoot(document.getElementById('root')!).render(<ThemeProvider theme={createTheme()}><CssBaseline/><MemoryRouter><Trial/></MemoryRouter></ThemeProvider>);
