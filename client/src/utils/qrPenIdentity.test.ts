import { describe, expect, it } from 'vitest';
import { resolveQrPenAnimalsForDevice, type QrServerAnimal } from './qrPenIdentity';
import type { Cattle } from '../types/cattle';
import type { Calf } from '../types/calf';

const cattle = (id: number, earTag: string, name: string, identificationNumber = '') =>
  ({ id, earTag, name, identificationNumber, birthday: '2020-01-01', sex: '雌' }) as Cattle;
const calf = (id: number, calfNumber: string, name: string, identificationNumber = '') =>
  ({ id, calfNumber, name, identificationNumber, birthday: '2026-01-01', sex: '雌' }) as Calf;

describe('QR pen animal resolution', () => {
  it('opens device local detail IDs, not a colliding server record ID', () => {
    const remote: QrServerAnimal[] = [{
      id: 100, kind: 'cattle', earTag: '9001', identificationNumber: 'official-9001',
      name: 'さくら', birthday: '2020-01-01', sex: '雌',
    }];
    const local = [cattle(22, '9001', 'さくら', 'official-9001'), cattle(100, '9999', '別の牛')];
    expect(resolveQrPenAnimalsForDevice(remote, local, []).animals).toEqual([
      { id: 22, kind: 'cattle', earTag: '9001', name: 'さくら', birthday: '2020-01-01', sex: '雌' },
    ]);
  });

  it('never resolves ambiguous or identity-conflicting animals', () => {
    const remote: QrServerAnimal[] = [{
      id: 1, kind: 'cattle', earTag: '9001', identificationNumber: 'official-a',
      name: 'さくら', birthday: '2020-01-01', sex: '雌',
    }];
    expect(resolveQrPenAnimalsForDevice(remote, [
      cattle(1, '9001', 'さくら', 'official-b'),
    ], []).unavailableCount).toBe(1);
    expect(resolveQrPenAnimalsForDevice(remote, [
      cattle(1, '9001', 'さくら', 'official-a'), cattle(2, '9001', 'さくら', 'official-a'),
    ], []).animals).toHaveLength(0);
  });

  it('refuses a same-tag, same-name, same-birthday animal with conflicting or missing sex', () => {
    const remote: QrServerAnimal[] = [{
      id: 7, kind: 'cattle', earTag: '9001', identificationNumber: 'official-9001',
      name: 'さくら', birthday: '2020-01-01', sex: '雌',
    }];
    const wrong = { ...cattle(22, '9001', 'さくら', 'official-9001'), sex: '雄' } as Cattle;
    const missing = { ...cattle(22, '9001', 'さくら', 'official-9001'), sex: '' } as unknown as Cattle;
    expect(resolveQrPenAnimalsForDevice(remote, [wrong], []).unavailableCount).toBe(1);
    expect(resolveQrPenAnimalsForDevice(remote, [missing], []).animals).toHaveLength(0);
    expect(resolveQrPenAnimalsForDevice(remote, [cattle(22, '9001', 'さくら', 'official-9001')], []).animals).toHaveLength(1);
  });

  it('never falls back to an ear tag when the server has an official ID but the device does not', () => {
    const remote: QrServerAnimal[] = [{
      id: 7, kind: 'cattle', earTag: '9001', identificationNumber: 'official-9001',
      name: 'さくら', birthday: '2020-01-01', sex: '雌',
    }];
    const uncertain = cattle(99, '9001', 'さくら', '');
    expect(resolveQrPenAnimalsForDevice(remote, [uncertain], [])).toEqual({
      animals: [], unavailableCount: 1,
    });
  });

  it('hides unconfirmed calves lacking an official identity instead of relying on temporary IDs', () => {
    const remote: QrServerAnimal[] = [{
      id: 7, kind: 'calf', earTag: 'TEMP-007', identificationNumber: '',
      name: '子牛', birthday: '2026-01-01', sex: '雌',
    }];
    expect(resolveQrPenAnimalsForDevice(remote, [], [calf(7, 'TEMP-007', '子牛')])).toEqual({
      animals: [], unavailableCount: 1,
    });
  });

  it('can resolve a calf by official identification number across different local IDs', () => {
    const remote: QrServerAnimal[] = [{
      id: 12, kind: 'calf', earTag: 'TEMP-012', identificationNumber: '1234567890',
      name: 'はな', birthday: '2026-01-01', sex: '雌',
    }];
    expect(resolveQrPenAnimalsForDevice(remote, [], [calf(9, 'TEMP-999', 'はな', '1234567890')]).animals[0]?.id).toBe(9);
  });
});
