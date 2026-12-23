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
