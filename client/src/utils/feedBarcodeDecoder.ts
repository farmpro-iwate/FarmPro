import { parseFeedBarcode } from './feedBarcode';
import { decodeFeedCode39Forward } from './feedBarcodeCode39';

// EAN digit patterns expressed as four alternating bar/space run widths.
const L = ['3211','2221','2122','1411','1132','1231','1114','1312','1213','3112'];
const G = L.map(pattern => pattern.split('').reverse().join(''));
const PARITY = ['LLLLLL','LLGLGG','LLGGLG','LLGGGL','LGLLGG','LGGLLG','LGGGLL','LGLGLG','LGLGGL','LGGLGL'];

function digit(runs: number[], allowG: boolean, module: number): { value: number; parity: string } | null {
  const width = runs.reduce((a, b) => a + b, 0);
  const local = width / 7;
  if (local < module * 0.72 || local > module * 1.28) return null;
  const candidates = (allowG ? [L, G] : [L]).flatMap((patterns, parity) =>
    patterns.map((pattern, value) => {
      const errors = runs.map((run, i) => Math.abs(run / local - Number(pattern[i])));
      return { value, parity: parity ? 'G' : 'L', error: errors.reduce((a, b) => a + b, 0), max: Math.max(...errors) };
    })).sort((a, b) => a.error - b.error);
  const best = candidates[0];
  if (best.max > 0.72 || best.error > 1.65 || candidates[1].error - best.error < 0.2) return null;
  return best;
}

function scanForward(line: ArrayLike<number>): Set<string> {
  let low = 255, high = 0;
  for (let i = 0; i < line.length; i++) { low = Math.min(low, line[i]); high = Math.max(high, line[i]); }
  const results = new Set<string>();
  if (high - low < 45) return results;
  const threshold = (low + high) / 2;
  const runs: { dark: boolean; width: number }[] = [];
  for (let i = 0; i < line.length; i++) {
    const dark = line[i] < threshold;
    const last = runs[runs.length - 1];
    if (last?.dark === dark) last.width++;
    else runs.push({ dark, width: 1 });
  }
  for (let start = 1; start < runs.length; start++) {
    if (!runs[start].dark || runs[start - 1].dark) continue;
    for (const digitsPerSide of [4, 6]) {
      const count = 11 + 8 * digitsPerSide;
      const end = start + count;
      if (end >= runs.length || runs[end].dark) continue;
      const parts = runs.slice(start, end).map(run => run.width);
      const module = parts.reduce((a, b) => a + b, 0) / (11 + 14 * digitsPerSide);
      if (module < 1.5 || runs[start - 1].width < 5 * module || runs[end].width < 5 * module) continue;
      const middle = 3 + 4 * digitsPerSide;
      const guard = [...parts.slice(0, 3), ...parts.slice(middle, middle + 5), ...parts.slice(-3)];
      if (guard.some(width => Math.abs(width / module - 1) > 0.55)) continue;
      let left = '', right = '', parity = '';
      for (let i = 0; i < digitsPerSide; i++) {
        const l = digit(parts.slice(3 + 4 * i, 7 + 4 * i), digitsPerSide === 6, module);
        const r = digit(parts.slice(middle + 5 + 4 * i, middle + 9 + 4 * i), false, module);
        if (!l || !r) break;
        left += l.value; right += r.value; parity += l.parity;
      }
      if (left.length !== digitsPerSide) continue;
      const first = digitsPerSide === 6 ? PARITY.indexOf(parity) : 0;
      if (first < 0) continue;
      const value = parseFeedBarcode((digitsPerSide === 6 ? String(first) : '') + left + right);
      if (value) results.add(value);
    }
  }
  return results;
}

export function decodeFeedBarcodeLine(line: ArrayLike<number>): string[] {
  const reverse = Array.from(line).reverse();
  return [...new Set([...scanForward(line), ...scanForward(reverse), ...decodeFeedCode39Forward(line), ...decodeFeedCode39Forward(reverse)])];
}

/** Require independent scanlines to agree. Never choose one of multiple products. */
export function decodeFeedBarcodeFrame(image: Pick<ImageData, 'data' | 'width' | 'height'>): string | null {
  const { data, width, height } = image;
  if (!width || !height || data.length !== width * height * 4) return null;
  const found = new Map<string, number>();
  const luminance = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    return (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) / 256;
  };
  for (const vertical of [false, true]) {
    const cross = vertical ? width : height;
    const length = vertical ? height : width;
    const positions = new Set([0.2, 0.3, 0.4, 0.45, 0.5, 0.55, 0.6, 0.7, 0.8].map(ratio => Math.floor(cross * ratio)));
    for (const position of positions) {
      const line = Array.from({ length }, (_, i) => vertical ? luminance(position, i) : luminance(i, position));
      for (const code of decodeFeedBarcodeLine(line)) found.set(code, (found.get(code) ?? 0) + 1);
    }
  }
  if (found.size !== 1) return null;
  const [code, count] = [...found][0];
  return count >= 2 ? code : null;
}
