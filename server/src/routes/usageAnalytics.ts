import {Router, json, type Request, type Response, type ErrorRequestHandler} from 'express';
import path from 'node:path';
import {requireReadOnlyAuth} from '../authMiddleware';
import {requireOperator} from '../operatorAccess';
import {runtimeRoot, operatorEmail} from '../accountLifecycle';
import {readUsageRoster} from '../usageAnalyticsMaintenance';
import {withFarmRequest} from '../farmRequestGate';
import {createUsageApi, readUsageConfig, UsageApiError} from '../usageAnalyticsApi';
import {UsageAnalyticsStore} from '../usageAnalyticsStore';
import {UsageRosterStore,withUsageOperation} from '../usageAnalyticsRosterStore';

export const usageAnalyticsRouter = Router();
usageAnalyticsRouter.use((_req,res,next)=>{
  res.set('Cache-Control','no-store, no-cache, must-revalidate');
  next();
});
// This parser is mounted before the app-wide JSON parser; it cannot affect
// any other route and limits the size of analytics-specific requests.
usageAnalyticsRouter.use(json({limit:'2kb'}));
usageAnalyticsRouter.use(requireReadOnlyAuth);

function service(root:string) {
  const config = readUsageConfig(process.env);
  const store = new UsageAnalyticsStore(path.join(root,'usage-analytics'));
  return createUsageApi({
    config,store,now:Date.now,rosterStore:new UsageRosterStore(root),
    roster:async()=>{
      if (!config) throw new UsageApiError(503,'USAGE_CONFIGURATION_UNAVAILABLE');
      return readUsageRoster(root,config);
    }
  });
}
const messages: Record<string,string> = {
  USAGE_AUTH_REQUIRED:'ログインが必要です',
  USAGE_CONFIGURATION_UNAVAILABLE:'利用状況の集計は準備中です',
  USAGE_COLLECTION_DISABLED:'利用状況の計測は停止中です',
  USAGE_NOT_ELIGIBLE:'このアカウントは計測対象外です',
  USAGE_CONSENT_REQUIRED:'計測への同意を確認できません',
  USAGE_CONSENT_INVALID:'同意内容を確認してください',
  USAGE_EVENT_INVALID:'計測項目を確認してください',
  USAGE_PERIOD_INVALID:'集計期間を確認してください',
  USAGE_CLASSIFICATION_INVALID:'集計区分を確認してください',
  USAGE_CLASSIFICATION_LOCKED:'このアカウントの集計区分は変更できません',
  USAGE_CLASSIFICATION_CONFLICT:'集計区分が更新されています。現在の状態を確認してください',
  USAGE_OPERATOR_REQUIRED:'このページを利用する権限がありません',
};
function failure(res:Response,error:unknown) {
  if (res.headersSent) return;
  if (error instanceof UsageApiError) {
    res.status(error.status).json({code:error.code,message:messages[error.code] || '利用状況を確認できません'});
    return;
  }
  // Never log a payload, identifier, or source row.
  if (error instanceof Error && error.message==='USAGE_RATE_LIMIT') {
    res.status(429).json({code:'USAGE_RATE_LIMIT',message:'計測回数の上限に達しました'});
    return;
  }
  res.status(503).json({code:'USAGE_UNAVAILABLE',message:'利用状況を確認できませんでした'});
}
type Api = ReturnType<typeof createUsageApi>;
type Actor = {id:string;operator:boolean};
function handler(action:(api:Api, actor:Actor, req:Request)=>Promise<unknown>) {
  return async (req:Request,res:Response)=>{
    const user=res.locals.authUser;
    if (!user) { failure(res,new UsageApiError(401,'USAGE_AUTH_REQUIRED')); return; }
    try {
      // Retain the farm lease if an HTTP connection closes during this action.
      // No contract, farm data, or sync writes are performed.
      const root=runtimeRoot();
      const value=await withFarmRequest(user.farmId,()=>withUsageOperation(root,()=>action(service(root),{
        id:user.id,operator:typeof user.email==='string' && user.email.trim().length>0 && operatorEmail(user.email)
      },req)));
      if (!res.headersSent && !res.destroyed) res.json(value);
    } catch(e) {failure(res,e);}
  };
}
usageAnalyticsRouter.get('/consent',handler((api,actor)=>api.status(actor)));
usageAnalyticsRouter.post('/consent',handler((api,actor,req)=>api.consent(actor,req.body)));
usageAnalyticsRouter.post('/event',handler((api,actor,req)=>api.event(actor,req.body)));
usageAnalyticsRouter.get('/roster',requireOperator,handler((api,actor)=>api.classifications(actor)));
usageAnalyticsRouter.post('/roster',requireOperator,handler((api,actor,req)=>api.classify(actor,req.body)));
usageAnalyticsRouter.get('/summary',requireOperator,handler((api,actor,req)=>{
  const v=req.query.periodDays;
  const days=v===undefined?30:typeof v==='string' && /^\d{1,2}$/.test(v)?Number(v):NaN;
  return api.summary(actor,days);
}));
usageAnalyticsRouter.use((_req,res)=>{res.status(404).json({code:'USAGE_ROUTE_NOT_FOUND',message:'該当する操作がありません'});});
const parserError:ErrorRequestHandler=(_err,_req,res,_next)=>{
  if (!res.headersSent) res.status(400).json({code:'USAGE_INVALID_REQUEST',message:'計測項目を確認してください'});
};
usageAnalyticsRouter.use(parserError);
