// JAN/EAN retains its legacy numeric value. Code 39 uses a separate namespace.
// Do not confuse a manufacturer's 8/13-digit code with a retail JAN.
export function encodeFeedCode39(value: string): string | null {
  if (!/^[0-9A-Z .\-$/+%]{1,48}$/.test(value) || value !== value.trim()) return null;
  return 'CODE39:' + value;
}

export function parseFeedBarcode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10)).replace(/＊/g, '*');
  if (normalized.startsWith('CODE39:')) return encodeFeedCode39(normalized.slice(7));
  const code = normalized.trim();
  if (code.startsWith('*') && code.endsWith('*')) return encodeFeedCode39(code.slice(1, -1));
  if (!/^(?:[0-9]{8}|[0-9]{13})$/.test(code)) return null;
  let sum = 0;
  for (let i = code.length - 2, weight = 3; i >= 0; i--, weight = 4 - weight) {
    sum += Number(code[i]) * weight;
  }
  return (10 - sum % 10) % 10 === Number(code[code.length - 1]) ? code : null;
}

export function isFeedCode39(code: string): boolean { return code.startsWith('CODE39:'); }
export function displayFeedBarcode(code: string): string {
  return isFeedCode39(code) ? '*' + code.slice(7) + '*' : code;
}
export function parseManualFeedBarcode(value: string, type: 'jan' | 'code39'): string | null {
  const text = value.trim().replace(/＊/g, '*');
  if (type === 'code39') {
    const marked = text.startsWith('*') || text.endsWith('*') || text.startsWith('CODE39:');
    return parseFeedBarcode(marked ? text : 'CODE39:' + text.replace(/[a-z]/g, c => c.toUpperCase()));
  }
  return parseFeedBarcode(text);
}
export type BarcodeMaster = { id: number; name: string; active: boolean; barcode?: string };
export function resolveFeedBarcode<T extends BarcodeMaster>(code: string, feeds: readonly T[]):
  { status: 'invalid' | 'missing' | 'ambiguous' | 'inactive' } | { status: 'found'; feed: T } {
  const normalized = parseFeedBarcode(code);
  if (!normalized) return { status: 'invalid' };
  const matches = feeds.filter(feed => parseFeedBarcode(feed.barcode) === normalized);
  if (matches.length > 1) return { status: 'ambiguous' };
  if (!matches.length) return { status: 'missing' };
  const feed = matches[0];
  if (!feed.active) return { status: 'inactive' };
  // The stock ledger still uses the feed name. Do not select an ambiguous name.
  if (feeds.some(row => row.id !== feed.id && row.name.trim().toLocaleLowerCase() === feed.name.trim().toLocaleLowerCase())) {
    return { status: 'ambiguous' };
  }
  return { status: 'found', feed };
}
