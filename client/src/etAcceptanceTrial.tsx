import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {MemoryRouter,Routes,Route,Link} from 'react-router-dom';
import {ThemeProvider,createTheme,CssBaseline} from '@mui/material';
import {Home} from './pages/Home';
import {ScheduleList} from './pages/ScheduleList';
import {BreedingForm} from './pages/BreedingForm';
import {openFarmProDatabase,FARM_PRO_STORE_NAMES} from './storage/db';
import {getAllRecords} from './storage/repository';
async function start(){
 const day=(offset:number)=>{const d=new Date();d.setHours(12,0,0,0);d.setDate(d.getDate()+offset);return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');};
 const at=day(-14)+'T00:00:00Z';
 const farmId='synthetic-et-acceptance-'+crypto.randomUUID();
 // This page must never send real requests or touch the child-trial farm.
 const keys=['farmpro.authUser','farmpro.authToken','farmpro.plan'];
 const before=keys.map(k=>localStorage.getItem(k));
 const restore=()=>keys.forEach((k,i)=>before[i]===null?localStorage.removeItem(k):localStorage.setItem(k,before[i]!));
 window.addEventListener('pagehide',restore,{once:true});
 window.fetch=async ()=>{throw new Error('ET read-only trial: network requests disabled');};
 localStorage.setItem('farmpro.authUser',JSON.stringify({id:'synthetic-et-user',farmId,farmName:'架空ET試験農場',name:'試験',role:'owner',active:true,plan:'free'}));
 localStorage.setItem('farmpro.authToken','synthetic-et-no-server-token');
 localStorage.setItem('farmpro.plan','free');
 const cow={id:1,earTag:'0001',identificationNumber:'0000000001',name:'架空ET牛',birthday:'2020-01-01',sex:'雌',stage:'繁殖牛',createdAt:at,updatedAt:at};
 const breeding={id:'et-fixture',cowEarTag:'0001',cowName:'架空ET牛',recordKind:'standard',heatDate:day(-21),transferDate:day(-14),breedingMethod:'受精卵移植',breedingStatus:'移植実施',pregnancyResult:'未鑑定',nextHeatExpectedDate:day(7),pregnancyCheckExpectedDate:day(28),expectedCalvingDate:day(271),createdAt:at,updatedAt:at};
 const db=await openFarmProDatabase();
 await new Promise<void>((resolve,reject)=>{const tx=db.transaction(['cattle','breedings','metadata'],'readwrite');tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.objectStore('cattle').put(cow);tx.objectStore('breedings').put(breeding);tx.objectStore('metadata').put({id:'farm-settings',estrousCycleDays:21,postCalvingHeatDays:35,bullMasters:[],supplierMasters:[]});});
 const stores=FARM_PRO_STORE_NAMES.filter(s=>s!=='metadata');
 const snapshot=async()=>JSON.stringify(await Promise.all(stores.map(s=>getAllRecords(s))));
 const initial=await snapshot();
 function Trial(){
  const [result,setResult]=useState('未照合');
  return <MemoryRouter initialEntries={['/']}><header style={{padding:12,background:'#ecf8ef'}}><strong>架空ET・実ブラウザー受入専用（本番通信なし）</strong><p>発情日 {breeding.heatDate} ／ 計算次回発情 {day(0)} ／ 保存済み次回発情 {day(7)} ／ 計算妊娠鑑定 {day(21)} ／ 保存済み妊娠鑑定 {day(28)}</p><nav aria-label="架空試験画面切替"><Link to="/">試験ホーム</Link>　<Link to="/schedules">試験予定管理</Link>　<Link to="/breedings/et-fixture/edit">試験繁殖編集</Link>　<button onClick={async()=>setResult(await snapshot()===initial?'20台帳の閲覧前後完全一致：合格':'台帳差異あり：不合格')}>原本照合</button>　<span role="status">{result}</span></nav></header><Routes><Route path="/" element={<Home/>}/><Route path="/schedules" element={<ScheduleList/>}/><Route path="/breedings/:id/edit" element={<BreedingForm mode="edit"/>}/></Routes></MemoryRouter>;
 }
 createRoot(document.getElementById('root')!).render(<ThemeProvider theme={createTheme()}><CssBaseline/><Trial/></ThemeProvider>);
}
start().catch(e=>{document.getElementById('root')!.textContent='隔離試験準備失敗：'+String(e?.message||e);});
