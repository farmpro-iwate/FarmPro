import assert from 'node:assert/strict';
import test from 'node:test';
import { createPen, movePenAnimal, penAnimals, EMPTY_PEN_ROSTER, assertPenRoster } from './qrPenRoster';

const p1 = '11111111-1111-4111-8111-111111111111';
const p2 = '22222222-2222-4222-8222-222222222222';
const now = '2026-12-13T03:00:00.000Z';

test('create pens separately from cattle and do not alter input', () => {
  const a = createPen(EMPTY_PEN_ROSTER, { name: '第1牛房', expectedRevision: 0 }, { now, id: p1 });
  const b = createPen(a, { name: '第2牛房', expectedRevision: 1 }, { now, id: p2 });
  assert.deepEqual(b.pens.map(p => p.name), ['第1牛房', '第2牛房']);
  assert.deepEqual(EMPTY_PEN_ROSTER.pens, []);
  assert.equal(b.revision, 2);
  assert.throws(() => createPen(b, { name: '第1牛房', expectedRevision: 2 }), /PEN_NAME_DUPLICATE/);
  assert.throws(() => createPen(b, { name: '第3牛房', expectedRevision: 1 }), /PEN_ROSTER_CONFLICT/);
});

test('an animal belongs to exactly one pen, with chronological move history and optimistic lock', () => {
  const a = createPen(EMPTY_PEN_ROSTER, { name: '第1牛房', expectedRevision: 0 }, { now, id: p1 });
  const b = createPen(a, { name: '第2牛房', expectedRevision: 1 }, { now, id: p2 });
  const calf = { kind: 'calf' as const, recordId: '101' };
  const first = movePenAnimal(b, { animal: calf, expectedFromPenId: null, toPenId: p1, expectedRevision: 2, actorUserId: 'owner' }, { now });
  assert.deepEqual(penAnimals(first, p1), [calf]);
  const second = movePenAnimal(first, { animal: calf, expectedFromPenId: p1, toPenId: p2, expectedRevision: 3, actorUserId: 'owner' }, { now });
  assert.deepEqual(penAnimals(second, p1), []);
  assert.deepEqual(penAnimals(second, p2), [calf]);
  assert.equal(second.placements.length, 1);
  assert.deepEqual(second.movements.map(m => [m.fromPenId, m.toPenId]), [[null, p1], [p1, p2]]);
  assert.throws(() => movePenAnimal(second, { animal: calf, expectedFromPenId: p1, toPenId: p2, expectedRevision: 4, actorUserId: 'owner' }), /PEN_ANIMAL_CHANGED/);
  assert.throws(() => movePenAnimal(second, { animal: calf, expectedFromPenId: p2, toPenId: p1, expectedRevision: 3, actorUserId: 'owner' }), /PEN_ROSTER_CONFLICT/);
  assert.equal(first.placements[0].penId, p1);
});

test('unassigning is supported without deleting animal data or movement history', () => {
  const a = createPen(EMPTY_PEN_ROSTER, { name: '育成牛房', expectedRevision: 0 }, { now, id: p1 });
  const cow = { kind: 'cattle' as const, recordId: '7' };
  const b = movePenAnimal(a, { animal: cow, expectedFromPenId: null, toPenId: p1, expectedRevision: 1, actorUserId: 'owner' }, { now });
  const c = movePenAnimal(b, { animal: cow, expectedFromPenId: p1, toPenId: null, expectedRevision: 2, actorUserId: 'owner' }, { now });
  assert.deepEqual(c.placements, []);
  assert.equal(c.movements.length, 2);
  assert.equal(c.revision, 3);
  assert.equal(movePenAnimal(c, { animal: cow, expectedFromPenId: null, toPenId: null, expectedRevision: 3, actorUserId: 'owner' }), c);
});

test('rejects corrupt roster, duplicate animal placement and unknown pen', () => {
  const a = createPen(EMPTY_PEN_ROSTER, { name: '牛房', expectedRevision: 0 }, { now, id: p1 });
  const cow = { kind: 'cattle' as const, recordId: '7' };
  assert.throws(() => movePenAnimal(a, { animal: cow, expectedFromPenId: null, toPenId: p2, expectedRevision: 1, actorUserId: 'owner' }), /PEN_UNKNOWN/);
  assert.throws(() => movePenAnimal(a, { animal: { kind: 'calf', recordId: 'TEMP-7' }, expectedFromPenId: null, toPenId: p1, expectedRevision: 1, actorUserId: 'owner' }), /PEN_ANIMAL_INVALID/);
  const b = movePenAnimal(a, { animal: cow, expectedFromPenId: null, toPenId: p1, expectedRevision: 1, actorUserId: 'owner' }, { now });
  assert.throws(() => assertPenRoster({ ...b, placements: [...b.placements, ...b.placements] }), /PEN_ROSTER_DUPLICATE_ANIMAL/);
  assert.throws(() => penAnimals(b, p2), /PEN_UNKNOWN/);
});
