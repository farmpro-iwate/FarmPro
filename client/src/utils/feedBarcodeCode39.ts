import { encodeFeedCode39 } from './feedBarcode';

// ISO/IEC 16388 Code 39: nine alternating elements; exactly three wide.
// The * entry is a start/stop delimiter, never part of the data.
const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%*';
const patterns = [
  0x034,0x121,0x061,0x160,0x031,0x130,0x070,0x025,0x124,0x064,
  0x109,0x049,0x148,0x019,0x118,0x058,0x00d,0x10c,0x04c,0x01c,
  0x103,0x043,0x142,0x013,0x112,0x052,0x007,0x106,0x046,0x016,
  0x181,0x0c1,0x1c0,0x091,0x190,0x0d0,0x085,0x184,0x0c4,0x0a8,0x0a2,0x08a,0x02a,0x094,
];
const characters = new Map(patterns.map((pattern,i) => [pattern, alphabet[i]]));
type Run = { dark: boolean; width: number };
function classify(runs: Run[], start: number) {
  if (!runs[start]?.dark || start + 9 > runs.length) return null;
  const widths = runs.slice(start, start + 9).map(run => run.width);
  const ordered = widths.slice().sort((a,b) => a-b);
  const narrow = ordered.slice(0,6).reduce((a,b)=>a+b,0)/6;
  const wide = ordered.slice(6).reduce((a,b)=>a+b,0)/3;
  // Reject undersampled or distorted patterns rather than guessing a product.
  if (narrow < 1.2 || wide/narrow < 1.55 || wide/narrow > 3.7 ||
      ordered[6] < ordered[5]*1.18 || ordered[0] < narrow*0.48 ||
      ordered[5] > narrow*1.65 || ordered[6] < wide*0.68 || ordered[8] > wide*1.48) return null;
  const split = (ordered[5]+ordered[6])/2;
  const pattern = widths.reduce((bits,width) => (bits<<1) | Number(width>split),0);
  const char = characters.get(pattern);
  return char ? {char,narrow} : null;
}
function runsAt(line: ArrayLike<number>, threshold: number): Run[] {
  const runs: Run[] = [];
  let from=0, dark=line[0]<threshold;
  for (let i=1;i<line.length;i++) {
    const next=line[i]<threshold;
    if (next===dark) continue;
    // Interpolate edges for narrow bars and low-resolution video.
    const edge=i-0.5 + (threshold-(line[i-1]+line[i])/2)/(line[i]-line[i-1]);
    runs.push({dark,width:edge-from});
    dark=next;from=edge;
  }
  runs.push({dark,width:line.length-from});
  return runs;
}
function scanRuns(runs: Run[], results: Set<string>) {
  for (let start=1;start+19<runs.length;start++) {
    if (!runs[start].dark || runs[start-1].dark || runs[start-1].width<5) continue;
    const first=classify(runs,start);
    if (first?.char!=='*' || runs[start-1].width<5*first.narrow) continue;
    let data='', reference=first.narrow;
    for (let index=start+10;index+9<runs.length && data.length<=48;index+=10) {
      const gap=runs[index-1].width;
      if (gap<reference*0.38 || gap>reference*2.8) break;
      const next=classify(runs,index);
      if (!next || next.narrow<reference*0.63 || next.narrow>reference*1.60) break;
      if (next.char==='*') {
        const quiet=runs[index+9];
        const value=encodeFeedCode39(data);
        if (value && quiet && !quiet.dark && quiet.width>=5*next.narrow) results.add(value);
        break;
      }
      data+=next.char;
      reference=(reference+next.narrow)/2;
    }
  }
}
export function decodeFeedCode39Forward(line: ArrayLike<number>): string[] {
  if (line.length<45) return [];
  let min=255,max=0;
  for(let i=0;i<line.length;i++){min=Math.min(min,line[i]);max=Math.max(max,line[i]);}
  if (max-min<45) return [];
  const results=new Set<string>();
  // Alternate contrast thresholds help on matte paper and blurred edges.
  for(const level of [0.42,0.5,0.58]) scanRuns(runsAt(line,min+(max-min)*level),results);
  return [...results];
}
