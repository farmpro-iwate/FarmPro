import { Router, type Response } from 'express';
import { listMarketReferences, saveMarketReference, listMarketConfirmationSets, saveMarketConfirmationSet } from '../marketBenchmarkSyncStore';
export const marketBenchmarkSyncRouter=Router();
function farm(res:Response) {
  const user=res.locals.authUser;
  if(!user){res.status(401).json({message:'ログインが必要です。'});return null;}
  if(!['standard','pro'].includes(user.plan)){res.status(403).json({message:'クラウド同期契約を確認してください。'});return null;}
  return user.farmId;
}
function failure(res:Response,error:unknown){
  const code=error instanceof Error?error.message:'';
  if(code==='MARKET_CONFLICT')res.status(409).json({message:'別端末の市場平均と内容が異なります。上書きしません。'});
  else if(code==='MARKET_INVALID')res.status(400).json({message:'市場平均の同期データが不正です。'});
  else if(code==='MARKET_FARM_MISMATCH')res.status(403).json({message:'農場情報が一致しません。'});
  else res.status(503).json({message:'市場平均のクラウドデータを安全に読み書きできません。'});
}
marketBenchmarkSyncRouter.get('/',async(_req,res)=>{
  res.set('Cache-Control','no-store'); const id=farm(res);if(!id)return;
  try{res.json({farmId:id,references:await listMarketReferences(id)});}catch(error){failure(res,error);}
});
marketBenchmarkSyncRouter.put('/',async(req,res)=>{
  res.set('Cache-Control','no-store'); const id=farm(res);if(!id)return;
  if(req.body?.farmId!==id){failure(res,new Error('MARKET_FARM_MISMATCH'));return;}
  try{res.json({farmId:id,reference:await saveMarketReference(id,req.body?.reference,req.body?.expectedRevision)});}
  catch(error){failure(res,error);}
});

marketBenchmarkSyncRouter.get('/confirmations-v2',async(_req,res)=>{
  res.set('Cache-Control','no-store'); const id=farm(res);if(!id)return;
  try{res.json({farmId:id,sets:await listMarketConfirmationSets(id)});}catch(error){failure(res,error);}
});
marketBenchmarkSyncRouter.put('/confirmations-v2',async(req,res)=>{
  res.set('Cache-Control','no-store'); const id=farm(res);if(!id)return;
  if(req.body?.farmId!==id){failure(res,new Error('MARKET_FARM_MISMATCH'));return;}
  try{res.json({farmId:id,set:await saveMarketConfirmationSet(id,req.body?.confirmation)});}
  catch(error){failure(res,error);}
});
