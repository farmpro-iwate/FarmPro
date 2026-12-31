import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {getStoredAuthUser,getAuthToken,login} from '../services/authClient';
import {stageAnimalUidShadow,clearAnimalUidShadow,getAnimalUidShadowStatus} from '../services/animalUidShadowSync';
import {createTrialReview,trialFarmId,trialSelections} from '../../../server/src/shared/animalUidShadowTrialFixture';
import {shadowCanonical,type ShadowStatus,type ShadowRow} from '../../../server/src/shared/animalUidShadowProtocol';
import {getTrialInfo,prepareTrialDevice,inspectTrialDevice,corresponding,type TrialInfo,type TrialSource} from './device';
import './trial.css';

type DeviceLabel='PC'|'iPhone'|'Android';
function Trial(){
  const [info,setInfo]=useState<TrialInfo>(),[password,setPassword]=useState(''),[ready,setReady]=useState(false);
  const [choice,setChoice]=useState<DeviceLabel>('PC'),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const [error,setError]=useState(''),[cloud,setCloud]=useState<ShadowStatus>(),[device,setDevice]=useState<Awaited<ReturnType<typeof inspectTrialDevice>>>();
  const [conflict,setConflict]=useState(false);
  const source:TrialSource=choice==='PC'?'pc':'phone';
  async function checkInfo(){
    const i=await getTrialInfo();setInfo(i);
    if(getStoredAuthUser()?.farmId===trialFarmId&&getAuthToken()){
      try{setCloud(await getAnimalUidShadowStatus(trialFarmId));setReady(true);}catch{setReady(false);}
    }else if(getStoredAuthUser()||getAuthToken())setError('別の試験ログインが残っています。プライベートウィンドウで開いてください。');
  }
  useEffect(()=>{void checkInfo().catch(()=>setError('試験専用サーバーに接続できません。'));},[]);
  const run=async(fn:()=>Promise<void>)=>{
    setBusy(true);setError('');setMessage('');
    try{await fn();}catch(e){setError(e instanceof Error?e.message:'処理に失敗しました。');}finally{setBusy(false);}
  };
  async function refresh(){
    if(!info)throw new Error('試験環境を再読み込みしてください。');
    const c=await getAnimalUidShadowStatus(trialFarmId),d=await inspectTrialDevice(source,info.bootId);
    setCloud(c);setDevice(d);
    return {c,d};
  }
  async function signIn(){
    if(!info||!password)throw new Error('試験パスワードを入力してください。');
    if(getStoredAuthUser()&&getStoredAuthUser()?.farmId!==trialFarmId)throw new Error('プライベートウィンドウを使用してください。');
    const user=await login(info.email,password);setPassword('');
    if(user.farmId!==trialFarmId)throw new Error('試験専用アカウントではありません。');
    setCloud(await getAnimalUidShadowStatus(trialFarmId));setReady(true);setMessage('試験用アカウントでログインしました。');
  }
  async function prepare(){
    if(!info)throw new Error('試験環境を再読み込みしてください。');
    await prepareTrialDevice(source,info.bootId);await refresh();setConflict(false);setMessage('架空の端末試験データを準備しました。');
  }
  async function stage(){
    const {c,d}=await refresh();
    if(!d.prepared||!d.originalsMatch)throw new Error('先に端末試験データを準備してください。');
    if(!c.current)throw new Error('クラウド原本に差分があります。自動処理は中止しました。');
    const operationId=c.manifest?.operationId??crypto.randomUUID();
    const expectedGeneration=c.manifest?c.generation-1:c.generation;
    await stageAnimalUidShadow({review:createTrialReview(),selected:trialSelections,source,operationId,expectedGeneration});
    const after=await refresh();
    if(!corresponding(after.c,after.d))throw new Error('端末とクラウドの対応表が一致しません。');
    setMessage('保存・同期・原本一致を確認しました。別端末でも同じ操作を行ってください。');
  }
  async function tryConflict(){
    const {c,d}=await refresh();
    if(!corresponding(c,d)||!c.manifest)throw new Error('先に対応表を保存してください。');
    const response=await fetch('/api/animal-uid-migration/shadow',{method:'POST',cache:'no-store',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+getAuthToken()},
      body:JSON.stringify({action:'stage',expectedGeneration:c.generation-1,manifest:{...c.manifest,operationId:crypto.randomUUID()}})});
    const after=await refresh();
    if(response.status!==409||shadowCanonical(after.c)!==shadowCanonical(c)||!corresponding(after.c,after.d))
      throw new Error('競合防止の条件を確認できませんでした。');
    setConflict(true);setMessage('競合する保存は拒否され、元の対応表・原本は維持されました。');
  }
  async function clear(){
    const {c,d}=await refresh();
    if(!d.prepared||!d.originalsMatch)throw new Error('試験原本を確認できません。');
    const target=c.manifest?.operationId??c.lastClearTarget;
    if(!target||(!c.manifest&&!c.lastOperationId))throw new Error('取消対象はありません。');
    await clearAnimalUidShadow({farmId:trialFarmId,expectedGeneration:c.manifest?c.generation:c.generation-1,
      operationId:c.manifest?crypto.randomUUID():c.lastOperationId!,targetOperationId:target});
    const after=await refresh();if(after.c.manifest!==null||after.d.localSidecar!==null||!after.d.originalsMatch)
      throw new Error('取消後の状態が一致しません。');
    setConflict(false);setMessage('対応表のみ取消しました。元の台帳・金額・履歴は一致しています。');
  }
  const matched=cloud&&device?corresponding(cloud,device):false;
  const localRows=Array.isArray(device?.localSidecar?.entries)?device!.localSidecar!.entries as ShadowRow[]:[];
  const validDevice=Boolean(device?.prepared&&device.originalsMatch);
  return <main>
    <header><span className="trial-label">隔離試験専用</span><h1>個体共通IDの実機検証</h1><p>架空農場の2個体で、PC・iPhone・Androidの対応表が一致することを確認します。本番の個体・経理データには接続しません。</p></header>
    {!ready?<section className="panel"><h2>試験ログイン</h2><form onSubmit={e=>{e.preventDefault();void run(signIn);}}>
      <label>試験アカウント<input value={info?.email??''} readOnly/></label>
      <label>試験パスワード<input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required/></label>
      <button className="primary" disabled={!info||busy||!password}>ログイン</button>
    </form></section>:<>
    <section className="panel"><h2>端末区分</h2><div className="device-options" aria-label="端末区分">
      {(['PC','iPhone','Android'] as const).map(label=><button key={label} aria-pressed={choice===label} disabled={busy}
        onClick={()=>{setChoice(label);setDevice(undefined);setConflict(false);setMessage('');}}>{label}</button>)}
    </div><p>各端末で該当する区分を選択してください。別の区分は新しいブラウザプロファイルで試験します。</p>
    <button className="primary" disabled={busy} onClick={()=>void run(prepare)}>端末試験データを準備</button></section>
    <section className="panel"><h2>保存・同期の確認</h2>
      <dl className="status"><div><dt>端末の原本</dt><dd className={validDevice?'ok':''}>{device?validDevice?'一致':'未準備・差分あり':'未確認'}</dd></div>
        <div><dt>クラウド対応表</dt><dd>{cloud?.manifest?cloud.current?'保存済み':'原本変更あり':'未保存'}</dd></div>
        <div><dt>端末との対応</dt><dd className={matched?'ok':''}>{matched?'一致':'未確認・未保存'}</dd></div>
        <div><dt>競合防止</dt><dd className={conflict?'ok':''}>{conflict?'拒否確認済み':'未確認'}</dd></div></dl>
      <div className="button-grid"><button className="primary" disabled={busy||!validDevice} onClick={()=>void run(stage)}>保存・同期（再試行）</button>
        <button disabled={busy} onClick={()=>void run(async()=>{await refresh();setMessage('現在の状態を読み込みました。');})}>再読込</button>
        <button disabled={busy||!matched} onClick={()=>void run(tryConflict)}>競合試験</button>
        <button className="outline-danger" disabled={busy||!validDevice||(!cloud?.manifest&&!cloud?.lastClearTarget)}
          onClick={()=>void run(clear)}>対応表のみ取消</button></div>
      {localRows.length>0&&<div className="mapping"><h3>端末内番号と共通ID</h3>{localRows.map(row=><div key={String(row.syncId)}>
        <strong>{row.ledger==='calves'?'試験子牛':'試験母牛'}</strong><span>端末内番号：{String(row.localId)}</span><code>{String(row.proposedUid)}</code></div>)}</div>}
    </section>
    <section className="panel"><h2>原本の確認</h2><p>{validDevice?'16種類の端末記録が試験原本と一致しています。':'端末データ準備後に確認できます。'}</p>
      <dl className="totals"><div><dt>飼料在庫</dt><dd>{validDevice?'8 kg':'—'}</dd></div><div><dt>在庫金額</dt><dd>{validDevice?'800 円':'—'}</dd></div>
        <div><dt>販売額</dt><dd>{validDevice?'500,000 円':'—'}</dd></div><div><dt>精算額</dt><dd>{validDevice?'480,000 円':'—'}</dd></div></dl>
      <p>全端末で保存・一致を確認してから、最後に対応表を取消し、各端末で再読込・取消を行ってください。</p></section>
    </>}
    {busy&&<p className="message" role="status">処理中です…</p>}
    {message&&<p className="message success" role="status">{message}</p>}
    {error&&<p className="message error" role="alert">{error}</p>}
    <footer>無料試験環境は休止・再起動することがあります。再起動時は試験ログインと端末データ準備をやり直してください。</footer>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Trial/>);
