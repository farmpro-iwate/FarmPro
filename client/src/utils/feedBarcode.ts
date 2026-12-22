// JAN/EAN-8 and EAN-13 only. Keep the code as a string (leading zeroes matter).
export function parseFeedBarcode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const code = value.trim().replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10));
  if (!/^(?:[0-9]{8}|[0-9]{13})$/.test(code)) return null;
  let sum = 0;
  for (let i = code.length - 2, weight = 3; i >= 0; i--, weight = 4 - weight) {
    sum += Number(code[i]) * weight;
  }
  return (10 - sum % 10) % 10 === Number(code[code.length - 1]) ? code : null;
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
