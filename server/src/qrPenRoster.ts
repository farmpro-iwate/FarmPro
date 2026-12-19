import crypto from 'node:crypto';

export type PenAnimalKind = 'cattle' | 'calf';
export type PenAnimalRef = { kind: PenAnimalKind; recordId: string };
export type Pen = { id: string; name: string; createdAt: string };
export type PenAnimalIdentity = { earTag: string; identificationNumber: string; name: string; birthday: string; sex: string };
export type PenPlacement = PenAnimalRef & { penId: string; assignedAt: string; identity?: PenAnimalIdentity };

// Legacy placements without identity are kept but cannot be automatically resolved.
export function validPenAnimalIdentity(value: unknown): value is PenAnimalIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as PenAnimalIdentity;
  if (![r.earTag, r.identificationNumber, r.name, r.birthday, r.sex].every(x =>
    typeof x === 'string' && x === x.trim() && x.length <= 200)) return false;
  const validId = (v: string) => Boolean(v && !/^TEMP-/i.test(v));
  return Boolean((validId(r.earTag) || validId(r.identificationNumber)) && r.name &&
    /^\d{4}-\d{2}-\d{2}$/.test(r.birthday) && Number.isFinite(Date.parse(r.birthday)) &&
    new Date(r.birthday).toISOString().slice(0, 10) === r.birthday &&
    ['雌', '雄', '去勢'].includes(r.sex));
}

export function samePenAnimalIdentity(a: PenAnimalIdentity, b: PenAnimalIdentity): boolean {
  return a.earTag === b.earTag && a.identificationNumber === b.identificationNumber &&
    a.name === b.name && a.birthday === b.birthday && a.sex === b.sex;
}

export function placementIdentityMatches(old: PenAnimalIdentity | undefined, current: PenAnimalIdentity): boolean {
  if (!validPenAnimalIdentity(old) || !validPenAnimalIdentity(current) ||
      old.birthday !== current.birthday || old.sex !== current.sex) return false;
  // A name or short ear-tag edit is safe only when a recorded official ID still agrees.
  if (old.identificationNumber && !/^TEMP-/i.test(old.identificationNumber))
    return current.identificationNumber === old.identificationNumber;
  return Boolean(old.earTag && !/^TEMP-/i.test(old.earTag) &&
    old.earTag === current.earTag && old.name === current.name);
}
export type PenMovement = PenAnimalRef & {
  fromPenId: string | null;
  toPenId: string | null;
  movedAt: string;
  actorUserId: string;
};
export type PenRoster = {
  version: 1;
  revision: number;
  pens: Pen[];
  placements: PenPlacement[];
  movements: PenMovement[];
};

export const EMPTY_PEN_ROSTER: PenRoster = {
  version: 1,
  revision: 0,
  pens: [],
  placements: [],
  movements: [],
};

function validAnimal(ref: PenAnimalRef): boolean {
  return (ref.kind === 'cattle' || ref.kind === 'calf')
    && typeof ref.recordId === 'string'
    && /^(?:[0-9]{1,15}|qra1_[a-f0-9]{64})$/.test(ref.recordId);
}

function sameAnimal(a: PenAnimalRef, b: PenAnimalRef) {
  return a.kind === b.kind && a.recordId === b.recordId;
}

export function assertPenRoster(roster: PenRoster): void {
  if (roster.version !== 1 || !Number.isSafeInteger(roster.revision) || roster.revision < 0 ||
      !Array.isArray(roster.pens) || !Array.isArray(roster.placements) || !Array.isArray(roster.movements)) {
    throw new Error('PEN_ROSTER_INVALID');
  }
  const ids = new Set<string>();
  for (const pen of roster.pens) {
    if (!pen || typeof pen.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(pen.id) ||
        typeof pen.name !== 'string' || !pen.name.trim() ||
        typeof pen.createdAt !== 'string' || !Number.isFinite(Date.parse(pen.createdAt)) ||
        ids.has(pen.id)) throw new Error('PEN_ROSTER_INVALID');
    ids.add(pen.id);
  }
  const assigned = new Set<string>();
  for (const row of roster.placements) {
    if (!row || !validAnimal(row) || !ids.has(row.penId) ||
        typeof row.assignedAt !== 'string' || !Number.isFinite(Date.parse(row.assignedAt)) ||
        (row.identity !== undefined && !validPenAnimalIdentity(row.identity))) throw new Error('PEN_ROSTER_INVALID');
    const key = `${row.kind}:${row.recordId}`;
    if (assigned.has(key)) throw new Error('PEN_ROSTER_DUPLICATE_ANIMAL');
    assigned.add(key);
  }
  for (const row of roster.movements) {
    if (!row || !validAnimal(row) || (row.fromPenId !== null && !ids.has(row.fromPenId)) ||
        (row.toPenId !== null && !ids.has(row.toPenId)) ||
        typeof row.actorUserId !== 'string' || !row.actorUserId ||
        typeof row.movedAt !== 'string' || !Number.isFinite(Date.parse(row.movedAt))) {
      throw new Error('PEN_ROSTER_INVALID');
    }
  }
}

function requireRevision(roster: PenRoster, expectedRevision: number) {
  assertPenRoster(roster);
  if (roster.revision !== expectedRevision) throw new Error('PEN_ROSTER_CONFLICT');
}

export function createPen(
  roster: PenRoster,
  input: { name: string; expectedRevision: number },
  options: { now?: string; id?: string } = {},
): PenRoster {
  requireRevision(roster, input.expectedRevision);
  const name = input.name.trim();
  if (!name || name.length > 80) throw new Error('PEN_NAME_INVALID');
  if (roster.pens.some(pen => pen.name === name)) throw new Error('PEN_NAME_DUPLICATE');
  const id = options.id ?? crypto.randomUUID();
  const now = options.now ?? new Date().toISOString();
  const next = {
    ...roster,
    revision: roster.revision + 1,
    pens: [...roster.pens, { id, name, createdAt: now }],
  } satisfies PenRoster;
  assertPenRoster(next);
  return next;
}

/**
 * Moves one selected animal at a time. expectedFromPenId prevents stale scans
 * or stale tabs from silently moving the wrong animal. null means unassigned.
 */
export function movePenAnimal(
  roster: PenRoster,
  input: {
    animal: PenAnimalRef;
    expectedFromPenId: string | null;
    toPenId: string | null;
    expectedRevision: number;
    actorUserId: string;
    identity?: PenAnimalIdentity;
  },
  options: { now?: string } = {},
): PenRoster {
  requireRevision(roster, input.expectedRevision);
  if (!validAnimal(input.animal)) throw new Error('PEN_ANIMAL_INVALID');
  if (input.identity !== undefined && !validPenAnimalIdentity(input.identity)) throw new Error('PEN_ANIMAL_INVALID');
  if (typeof input.actorUserId !== 'string' || !input.actorUserId.trim()) throw new Error('PEN_ACTOR_REQUIRED');
  if (input.toPenId !== null && !roster.pens.some(pen => pen.id === input.toPenId)) throw new Error('PEN_UNKNOWN');
  const existing = roster.placements.find(row => sameAnimal(row, input.animal));
  const currentPen = existing?.penId ?? null;
  if (currentPen !== input.expectedFromPenId) throw new Error('PEN_ANIMAL_CHANGED');
  if (currentPen === input.toPenId) return roster;
  const movedAt = options.now ?? new Date().toISOString();
  const next: PenRoster = {
    ...roster,
    revision: roster.revision + 1,
    placements: [
      ...roster.placements.filter(row => !sameAnimal(row, input.animal)),
      ...(input.toPenId === null ? [] : [{
        ...input.animal, penId: input.toPenId, assignedAt: movedAt,
      ...(input.identity ? { identity: input.identity } : {}),
      }]),
    ],
    movements: [...roster.movements, {
      ...input.animal,
      fromPenId: currentPen,
      toPenId: input.toPenId,
      actorUserId: input.actorUserId,
      movedAt,
    }],
  };
  assertPenRoster(next);
  return next;
}

export function penAnimals(roster: PenRoster, penId: string): PenAnimalRef[] {
  assertPenRoster(roster);
  if (!roster.pens.some(pen => pen.id === penId)) throw new Error('PEN_UNKNOWN');
  return roster.placements.filter(row => row.penId === penId)
    .map(({ kind, recordId }) => ({ kind, recordId }));
}
