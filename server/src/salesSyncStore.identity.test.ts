import test from 'node:test';
import assert from 'node:assert/strict';
import { sameSaleAnimal, type SyncedSaleRecord } from './salesSyncStore';

const sale = (fields: Partial<SyncedSaleRecord> = {}): SyncedSaleRecord => ({
  id: 'sale-a',
  targetType: '子牛',
  status: '販売済み',
  targetNumber: '5755',
  birthday: '2026-01-16',
  calfId: '14',
  ...fields,
});

test('reused local calf ID cannot identify another child with a different ear tag and birth date', () => {
  assert.equal(sameSaleAnimal(sale(), sale({
    id: 'sale-b', calfId: '14', targetNumber: 'TEMP-calving-nov11', birthday: '2026-11-11',
  })), false);
});

test('matching calves with different local IDs retain duplicate protection when ear tag and birth date match', () => {
  assert.equal(sameSaleAnimal(sale(), sale({ id: 'sale-b', calfId: '2' })), true);
});

test('different ear tags cannot be merged even with a shared calving ID', () => {
  assert.equal(sameSaleAnimal(sale({ calvingId: 'calving-shared' }),
    sale({ id: 'sale-b', calfId: '14', calvingId: 'calving-shared', targetNumber: '5754' })), false);
});

test('matching numeric IDs without a stable child label or birth evidence do not prove identity', () => {
  assert.equal(sameSaleAnimal(sale({ targetNumber: '', birthday: '' }),
    sale({ id: 'sale-b', targetNumber: '', birthday: '' })), false);
});

test('the same ear tag with a conflicting birth date is not enough', () => {
  assert.equal(sameSaleAnimal(sale(),
    sale({ id: 'sale-b', birthday: '2026-11-11' })), false);
});

test('a consistent calving ID and matching calf label can identify a child when birth date is missing', () => {
  assert.equal(sameSaleAnimal(sale({ birthday: '', calvingId: 'calving-1' }),
    sale({ id: 'sale-b', calfId: '2', birthday: '', calvingId: 'calving-1' })), true);
});

test('unrelated targets are never compared as two calves', () => {
  assert.equal(sameSaleAnimal(sale(),
    sale({ id: 'sale-b', targetType: '成牛' })), false);
});

test('portable sale duplicate remains detectable after local ID or label changes',()=>{
 const bound=sale({targetAnimalUid:'11111111-1111-4111-8111-111111111111',targetAnimalSyncId:'manual-calf:one',targetAnimalKind:'calf'});
 assert.equal(sameSaleAnimal(bound,{...bound,id:'another',calfId:'99',targetNumber:'9999'}),true);
 assert.equal(sameSaleAnimal(bound,{...bound,targetAnimalUid:'22222222-2222-4222-8222-222222222222',targetAnimalSyncId:'manual-calf:two'}),false);
});
