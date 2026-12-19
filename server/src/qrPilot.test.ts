import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowsQrPilot } from './qrPilot';
import type { AuthUser } from './authStore';
const actor: AuthUser = {id:'test-owner', farmId:'test-farm', farmName:'TEST', name:'TEST', email:'test@example.invalid', role:'owner', active:true, plan:'standard'};
const env = {FARMPRO_QR_PILOT_FARM_ID:'test-farm', FARMPRO_QR_PILOT_UNTIL:'2030-01-01T00:00:00Z'};
const now = Date.parse('2026-12-19T00:00:00Z');
test('QR pilot uses exact authenticated farm, active paid owner and expiration, not billing',()=>{
  assert.equal(allowsQrPilot(actor,'test-farm',env,now),true);
  assert.equal(allowsQrPilot({...actor,plan:'pro'},'test-farm',env,now),true);
  for (const denied of [undefined,{...actor,plan:'free' as const},{...actor,role:'member' as const},{...actor,active:false},{...actor,farmId:'different'}])
    assert.equal(allowsQrPilot(denied,'test-farm',env,now),false);
  assert.equal(allowsQrPilot(actor,'other',env,now),false);
  assert.equal(allowsQrPilot(actor,'test-farm',{},now),false);
  assert.equal(allowsQrPilot(actor,'test-farm',env,Date.parse(env.FARMPRO_QR_PILOT_UNTIL)),false);
});
