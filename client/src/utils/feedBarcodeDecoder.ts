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
    if (!runs[start].dark || runs[start - 1].dark || runs[start - 1].width < 7.5) continue;
    for (const digitsPerSide of [4, 6]) {
      const count = 11 + 8 * digitsPerSide;
      const end = start + count;
      if (end >= runs.length || runs[end].dark || runs[end].width < 7.5) continue;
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


/** Local contrast corrects shadows on wrinkled bags without amplifying flat noise. */
function normalizeLighting(line: number[]): number[] {
  const radius = 24;
  const lo: number[] = [], hi: number[] = [], lineNormalized: number[] = [];
  // A sliding monotonic queue keeps processing linear in the scanline length.
  let a = 0, b = 0;
  for (let i = -radius; i < line.length; i++) {
    const end = i + radius;
    if (end < line.length) {
      while (lo.length > a && line[lo[lo.length - 1]] >= line[end]) lo.pop();
      while (hi.length > b && line[hi[hi.length - 1]] <= line[end]) hi.pop();
      lo.push(end); hi.push(end);
    }
    if (i < 0) continue;
    while (lo[a] < i - radius) a++;
    while (hi[b] < i - radius) b++;
    const low = line[lo[a]], high = line[hi[b]];
    lineNormalized.push(high - low >= 45 ? 20 + 215 * (line[i] - low) / (high - low) : line[i]);
  }
  return lineNormalized;
}

/** Require distinct scan positions to agree. Never choose one of multiple products. */
export function decodeFeedBarcodeFrame(image: Pick<ImageData, 'data' | 'width' | 'height'>): string | null {
  const { data, width, height } = image;
  if (!width || !height || data.length !== width * height * 4) return null;
  const found = new Map<string, Set<string>>();
  const luminance = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    return (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) / 256;
  };
  function scan(vertical: boolean, slope: number, ratios: number[], enhanced: boolean) {
    const cross = vertical ? width : height;
    const length = vertical ? height : width;
    const positions = new Set(ratios.map(ratio => Math.floor(cross * ratio)));
    for (const position of positions) {
      const line: number[] = [];
      function sample(long: number, short: number) {
        const low = Math.floor(short), fraction = short - low;
        const v = (offset: number) => vertical ? luminance(offset, long) : luminance(long, offset);
        return v(low) * (1 - fraction) + v(Math.min(cross - 1, low + 1)) * fraction;
      }
      for (let i = 0; i < length; i++) {
        const offset = position + (i - (length - 1) / 2) * slope;
        if (offset < (enhanced ? 1 : 0) || offset > cross - (enhanced ? 2 : 1)) continue;
        line.push(enhanced ? (sample(i, offset - 1) + 2 * sample(i, offset) + sample(i, offset + 1)) / 4 : sample(i, offset));
      }
      if (line.length < 45) continue;
      const key = `${vertical}:${slope}:${position}`;
      const codes = decodeFeedBarcodeLine(line);
      if (enhanced) codes.push(...decodeFeedBarcodeLine(normalizeLighting(line)));
      for (const code of codes) {
        if (!found.has(code)) found.set(code, new Set());
        found.get(code)!.add(key);
      }
      if (found.size > 1) return;
    }
  }
  const straight = Array.from({ length: 15 }, (_, i) => 0.08 + i * 0.06);
  const angled = straight;
  for (const vertical of [false, true]) {
    scan(vertical, 0, straight, false);
    if (found.size > 1) return null;
  }
  if (found.size > 1) return null;
  // Retry harder only when the unmodified horizontal/vertical scanlines disagree or fail.
  if (found.size === 0 || [...found.values()][0].size < 2) {
    for (const vertical of [false, true]) {
      scan(vertical, 0, straight, true);
      for (const slope of [-0.28, -0.14, 0.14, 0.28]) {
        scan(vertical, slope, angled, true);
        if (found.size > 1) return null;
      }
    }
  }
  if (found.size !== 1) return null;
  const [code, positions] = [...found][0];
  return positions.size >= 2 ? code : null;
}
