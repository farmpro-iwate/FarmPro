import { describe, expect, it } from 'vitest';
import { consumePendingQrLogin, rememberPendingQrLogin } from './qrPendingLogin';

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear() { values.clear(); },
    getItem(key) { return values.get(key) ?? null; },
    key(index) { return [...values.keys()][index] ?? null; },
    removeItem(key) { values.delete(key); },
    setItem(key, value) { values.set(key, value); },
  };
}

const token = 'fpqr1_' + 'A'.repeat(43);
const start = Date.UTC(2026, 11, 13);

describe('QR resume after authentication', () => {
  it('keeps a validated token once in same-tab storage and consumes it', () => {
    const store = memoryStorage();
    expect(rememberPendingQrLogin('?token=' + token, store, start)).toBe(true);
    expect(consumePendingQrLogin(store, start + 1000)).toBe('/qr-management/scan?token=' + token);
    expect(consumePendingQrLogin(store, start + 2000)).toBeNull();
  });

  it('rejects tampered or unrelated login destinations', () => {
    const store = memoryStorage();
    for (const query of [
      '?token=TEMP-001',
      '?token=9001',
      '?token=' + token + '&returnTo=https://evil.example',
      '?returnTo=/cattle/1',
      '?token=' + token + '&token=' + token,
    ]) expect(rememberPendingQrLogin(query, store, start)).toBe(false);
    expect(consumePendingQrLogin(store, start)).toBeNull();
  });

  it('expires after ten minutes and never replays', () => {
    const store = memoryStorage();
    expect(rememberPendingQrLogin('?token=' + token, store, start)).toBe(true);
    expect(consumePendingQrLogin(store, start + 10 * 60 * 1000 + 1)).toBeNull();
    expect(consumePendingQrLogin(store, start)).toBeNull();
  });

  it('refuses an expired or future-dated storage entry', () => {
    const store = memoryStorage();
    store.setItem('farmpro.qr.pendingLogin', JSON.stringify({ token, expiresAt: start + 11 * 60 * 1000 }));
    expect(consumePendingQrLogin(store, start)).toBeNull();
  });
});


it('resumes a feed QR once after authentication without storing feed identity',()=>{
  const store=memoryStorage(), feed='fpfeed1_'+'B'.repeat(43);
  expect(rememberPendingQrLogin('?token='+feed,store,start)).toBe(true);
  expect(consumePendingQrLogin(store,start+1000)).toBe('/qr-management/scan?token='+feed);
  expect(consumePendingQrLogin(store,start+2000)).toBeNull();
});
