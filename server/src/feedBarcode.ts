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

