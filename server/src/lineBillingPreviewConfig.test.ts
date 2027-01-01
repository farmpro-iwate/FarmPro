import test from 'node:test';
import assert from 'node:assert/strict';
import {readLineBillingPreviewConfig} from './lineBillingPreviewConfig';
const origin='https://farmpro-line-billing-test-fixture.onrender.com';
const env={FARMPRO_LINE_BILLING_PREVIEW:'true',FARMPRO_LINE_FULL_APP_PREVIEW:'true',
 FARMPRO_ALLOWED_ORIGIN:origin,RENDER_EXTERNAL_URL:origin,FARMPRO_DATA_DIR:'/tmp/farmpro-line-billing-preview',
 LINE_BILLING_CALLBACK_URL:origin+'/api/auth/line/billing/callback',LINE_LOGIN_CHANNEL_ID:'fixture-id',
 LINE_LOGIN_CHANNEL_SECRET:'fixture-secret',FARMPRO_AUTH_SECRET:'fixture-auth',RESEND_API_KEY:'fixture-mail',
 FARMPRO_EMAIL_FROM:'sender@example.test',FARMPRO_LINE_BILLING_TEST_EMAIL:'OWNER@example.test'};
test('disabled by default, even on production with unrelated LINE config',()=>assert.equal(readLineBillingPreviewConfig({FARMPRO_LINE_SIGNUP_PRODUCTION:'true'}),null));
test('explicit dedicated test service, dedicated data directory and exact callback required',()=>{
 const result=readLineBillingPreviewConfig(env);assert.equal(result?.origin,origin);assert.equal(result?.recipient,'owner@example.test');
 assert.equal(result?.config.redirectUri,env.LINE_BILLING_CALLBACK_URL);
});
test('reject production, alias, shared data, missing secrets, and callback mismatch',()=>{
 for(const overrides of [{FARMPRO_LINE_SIGNUP_PRODUCTION:'true'},{FARMPRO_LINE_FULL_APP_PREVIEW:'false'},
 {FARMPRO_ALLOWED_ORIGIN:'https://app.farmpro-app.jp'},{RENDER_EXTERNAL_URL:'https://other.onrender.com'},
 {FARMPRO_DATA_DIR:'/var/data/farmpro'},{LINE_BILLING_CALLBACK_URL:origin+'/api/auth/line/callback'},
 {LINE_LOGIN_CHANNEL_SECRET:''},{FARMPRO_LINE_BILLING_TEST_EMAIL:''},{RESEND_API_KEY:''}]){
 assert.throws(()=>readLineBillingPreviewConfig({...env,...overrides}),/ISOLATION_REQUIRED/);
 }
});
