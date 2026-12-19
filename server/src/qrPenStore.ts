import { readJson, writeJson } from './jsonStore';
import { currentFarmId } from './farmContext';
import { createPen, movePenAnimal, assertPenRoster, EMPTY_PEN_ROSTER, type PenRoster, type PenAnimalRef, type PenAnimalIdentity } from './qrPenRoster';

/** The farm request gate serializes authenticated HTTP work for a farm. */
const FILE = 'qr-pen-roster.json';

export async function readQrPenRoster(): Promise<PenRoster> {
  if (!currentFarmId()) throw new Error('QR_FARM_CONTEXT_REQUIRED');
  const roster = await readJson<PenRoster>(FILE, EMPTY_PEN_ROSTER);
  assertPenRoster(roster);
  return roster;
}

export async function createQrPen(name: string, expectedRevision: number): Promise<PenRoster> {
  const roster = await readQrPenRoster();
  const next = createPen(roster, { name, expectedRevision });
  await writeJson(FILE, next);
  return next;
}

export async function moveQrPenAnimal(input: {
  animal: PenAnimalRef;
  expectedFromPenId: string | null;
  toPenId: string | null;
  expectedRevision: number;
  actorUserId: string;
  identity?: PenAnimalIdentity;
}): Promise<PenRoster> {
  const roster = await readQrPenRoster();
  const next = movePenAnimal(roster, input);
  if (next !== roster) await writeJson(FILE, next);
  return next;
}
