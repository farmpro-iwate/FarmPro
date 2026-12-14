import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { filterQrPenAnimals, qrPenAnimalDetailPath, qrPenAnimalRecordPath, qrPenAnimalLabel, QrPenAnimalSelector, type QrPenAnimal } from './QrPenAnimalSelector';

const animals: QrPenAnimal[] = [
  { id: 1, kind: 'cattle', earTag: '9001', name: 'さくら', birthday: '2020-01-01', sex: '雌' },
  { id: 2, kind: 'cattle', earTag: '9002', name: 'りつか', birthday: '2021-03-04', sex: '雌' },
  { id: 3, kind: 'calf', earTag: 'TEMP-007', name: '', birthday: '2026-11-11', sex: '雌' },
];

afterEach(cleanup);

describe('QrPenAnimalSelector', () => {
  it('searches ear tag or Japanese animal name, including full width digits', () => {
    expect(filterQrPenAnimals(animals, '９００２')).toEqual([animals[1]]);
    expect(filterQrPenAnimals(animals, 'さくら')).toEqual([animals[0]]);
    expect(filterQrPenAnimals(animals, 'nomatch')).toEqual([]);
    expect(animals).toHaveLength(3);
  });

  it('never shows internal temporary ear tag as a visible animal identity', () => {
    expect(qrPenAnimalLabel(animals[2])).toBe('耳標未装着　名号未登録');
    expect(filterQrPenAnimals(animals, 'TEMP-007')).toEqual([]);
  });

  it('opens the correct existing cattle or calf detail page for the selected animal', () => {
    expect(qrPenAnimalDetailPath(animals[0])).toBe('/cattle/1');
    expect(qrPenAnimalDetailPath(animals[2])).toBe('/calves/3');
    expect(qrPenAnimalRecordPath(animals[0])).toBe('/cattle/1?qrAction=record');
    expect(qrPenAnimalRecordPath(animals[2])).toBe('/calves/3?qrAction=record');
    render(<MemoryRouter><QrPenAnimalSelector penName="第1牛房" animals={animals} /></MemoryRouter>);
    expect(screen.getByText('所属 3頭。耳標番号または名号で探してください。')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /耳標 9001.*さくら.*カルテを開く/ })).toHaveAttribute('href', '/cattle/1');
    expect(screen.getByRole('link', { name: /耳標未装着.*カルテを開く/ })).toHaveAttribute('href', '/calves/3');
    expect(screen.getByRole('link', { name: /耳標 9001.*さくら.*活動を登録/ })).toHaveAttribute('href', '/cattle/1?qrAction=record');
    expect(screen.getByRole('link', { name: /耳標未装着.*活動を登録/ })).toHaveAttribute('href', '/calves/3?qrAction=record');
    fireEvent.change(screen.getByRole('textbox', { name: '耳標番号・名号で検索' }), { target: { value: 'りつか' } });
    expect(screen.getAllByRole('link', { name: /カルテを開く/ })).toHaveLength(1);
    expect(screen.getByRole('link', { name: /カルテを開く/ })).toHaveAttribute('href', '/cattle/2');
  });
});
