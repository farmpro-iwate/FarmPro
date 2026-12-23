import { describe, expect, it } from 'vitest';
import { displayFeedBarcode, parseFeedBarcode, parseManualFeedBarcode, resolveFeedBarcode } from './feedBarcode';
import { decodeFeedBarcodeFrame, decodeFeedBarcodeLine } from './feedBarcodeDecoder';

// Standard black/white EAN modules. Independent from the decoder's run tables.
const L = ['0001101','0011001','0010011','0111101','0100011','0110001','0101111','0111011','0110111','0001011'];
const G = ['0100111','0110011','0011011','0100001','0011101','0111001','0000101','0010001','0001001','0010111'];
const parity = ['LLLLLL','LLGLGG','LLGGLG','LLGGGL','LGLLGG','LGGLLG','LGGGLL','LGLGLG','LGLGGL','LGGLGL'];
const invert = (bits: string) => bits.replace(/[01]/g, bit => bit === '0' ? '1' : '0');
function pixels(code: string, scale = 3) {
  const thirteen = code.length === 13;
  const left = thirteen ? code.slice(1, 7) : code.slice(0, 4);
  const right = thirteen ? code.slice(7) : code.slice(4);
  const bits = '0000000000' + '101' + [...left].map((d, i) =>
    thirteen && parity[Number(code[0])][i] === 'G' ? G[Number(d)] : L[Number(d)]).join('') +
    '01010' + [...right].map(d => invert(L[Number(d)])).join('') + '101' + '0000000000';
  return [...bits].flatMap(bit => Array(scale).fill(bit === '1' ? 20 : 230));
}
function frame(line: number[], vertical = false) {
  const width = vertical ? 80 : line.length, height = vertical ? line.length : 80;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4, v = line[vertical ? y : x];
    data[i] = data[i + 1] = data[i + 2] = v; data[i + 3] = 255;
  }
  return { width, height, data };
}
describe('feed JAN', () => {
  it('validates check digit and keeps leading zeroes; never accepts URL or arbitrary code', () => {
    expect(parseFeedBarcode(' ４９０１２３４５６７８９４ ')).toBe('4901234567894');
    expect(parseFeedBarcode('00000017')).toBe('00000017');
    expect(parseFeedBarcode('4901234567890')).toBeNull();
    expect(parseFeedBarcode('https://example.com/4901234567894')).toBeNull();
    expect(parseFeedBarcode(4901234567894)).toBeNull();
  });
  it('rejects ambiguous, inactive and duplicate-name records; internal code is not JAN', () => {
    const code = '4901234567894';
    const a = { id: 1, name: '配合飼料', active: true, barcode: code };
    expect(resolveFeedBarcode(code, [a])).toEqual({status: 'found', feed: a});
    expect(resolveFeedBarcode(code, [{ ...a, active: false }])).toEqual({status: 'inactive'});
    expect(resolveFeedBarcode(code, [a, {...a, id: 2, active: false}])).toEqual({status: 'ambiguous'});
    expect(resolveFeedBarcode(code, [a, {...a, id: 2, barcode: undefined}])).toEqual({status: 'ambiguous'});
    const internal = { ...a, barcode: undefined, code };
    expect(resolveFeedBarcode(code, [internal])).toEqual({status: 'missing'});
  });
  it.each(['4901234567894','00000017','4006381333931'])('decodes %s in both directions and orientations', code => {
    const line = pixels(code);
    expect(decodeFeedBarcodeLine(line)).toEqual([code]);
    expect(decodeFeedBarcodeLine(line.slice().reverse())).toEqual([code]);
    expect(decodeFeedBarcodeFrame(frame(line))).toBe(code);
    expect(decodeFeedBarcodeFrame(frame(line, true))).toBe(code);
  });
  it('does not accept invalid, partial, low-contrast, or multi-product images', () => {
    expect(decodeFeedBarcodeLine(pixels('4901234567890'))).toEqual([]);
    const line = pixels('4901234567894');
    expect(decodeFeedBarcodeLine(line.slice(40))).toEqual([]);
    expect(decodeFeedBarcodeLine(line.map(value => value < 100 ? 100 : 130))).toEqual([]);
    const other = pixels('4006381333931');
    expect(decodeFeedBarcodeFrame(frame([...line, ...other]))).toBeNull();
    expect(decodeFeedBarcodeFrame(frame(Array(400).fill(230)))).toBeNull();
  });
});

 // Independent Code 39 symbol widths used by commercial label printers.
function code39Pixels(text: string, narrow=3, wide=7, bordered=false) {
  const patterns: Record<string,string> = {
    '*':'nwnnwnwnn','3':'wnwwnnnnn','2':'nnwwnnnnw','4':'nnnwwnnnw',
    '8':'wnnwnnwnn','0':'nnnwwnwnn','1':'wnnwnnnnw','A':'wnnnnwnnw',
    'B':'nnwnnwnnw','C':'wnwnnwnnn','9':'nnwwnnwnn'
  };
  const quiet=Array(narrow*10).fill(240);
  const body=[...text].flatMap((char,i)=>[
    ...[...patterns[char]].flatMap((size,j)=>Array(size==='w'?wide:narrow).fill(j%2===0?20:240)),
    ...(i<text.length-1?Array(narrow).fill(240):[])]);
  return bordered ? [...Array(narrow*3).fill(20),...quiet,...body,...quiet,...Array(narrow*3).fill(20)] : [...quiet,...body,...quiet];
}
describe('manufacturer Code 39 on feed bags', () => {
  it('separates explicitly marked manufacturer codes from JAN; manual bare code requires explicit format', () => {
    expect(parseFeedBarcode('*322248*')).toBe('CODE39:322248');
    expect(parseFeedBarcode('＊３２２２４８＊')).toBe('CODE39:322248');
    expect(parseFeedBarcode('322248')).toBeNull();
    expect(parseManualFeedBarcode('322248','code39')).toBe('CODE39:322248');
    expect(displayFeedBarcode('CODE39:322248')).toBe('*322248*');
    expect(parseFeedBarcode('CODE39:00000017')).not.toBe(parseFeedBarcode('00000017'));
    expect(parseFeedBarcode('*A*B*')).toBeNull();
    expect(parseFeedBarcode('CODE39:ABC ')).toBeNull();
    expect(parseFeedBarcode('https://example.com')).toBeNull();
    expect(parseFeedBarcode('4901234567890')).toBeNull();
    expect(resolveFeedBarcode('CODE39:00000017',[{id:1,name:'JAN',active:true,barcode:'00000017'}])).toEqual({status:'missing'});
  });
  it.each([2,3,4,6])('decodes the photographed code and box border at %spx narrow modules', narrow => {
    const row=code39Pixels('*322248*',narrow,Math.round(narrow*2.5),true);
    expect(decodeFeedBarcodeLine(row)).toEqual(['CODE39:322248']);
    expect(decodeFeedBarcodeLine(row.slice().reverse())).toEqual(['CODE39:322248']);
    expect(decodeFeedBarcodeFrame(frame(row))).toBe('CODE39:322248');
    expect(decodeFeedBarcodeFrame(frame(row,true))).toBe('CODE39:322248');
  });
  it('keeps leading zeros and letters, rejects missing start/stop, low contrast and competing barcode', () => {
    const row=code39Pixels('*00ABC123*');
    expect(decodeFeedBarcodeLine(row)).toEqual(['CODE39:00ABC123']);
    expect(decodeFeedBarcodeLine(code39Pixels('322248*'))).toEqual([]);
    expect(decodeFeedBarcodeLine(code39Pixels('*322248'))).toEqual([]);
    expect(decodeFeedBarcodeFrame(frame(row.map(v=>v<100?100:130)))).toBeNull();
    expect(decodeFeedBarcodeFrame(frame([...row,...pixels('4901234567894')]))).toBeNull();
  });
});


// Exercise the print conditions that occur naturally on feed sacks: off-centre
// short labels, diagonal perspective, local shadows, blur and pixel-level noise.
function imperfectCode39Frame(slope: number, shadow: number, blur: number, shift: number, text='*322248*') {
  const line=code39Pixels(text,3,8);
  const width=line.length+160,height=260,data=new Uint8ClampedArray(width*height*4);
  for(let y=0;y<height;y++) for(let x=0;x<width;x++){
    const sx=x-80, sy=y-height/2-slope*(x-width/2)-shift;
    const get=(q:number)=>Math.abs(sy)<=24?(line[q]??240):240;
    const v=(get(sx)*(1-blur)+blur*(get(sx-1)+get(sx+1))/2)*
      (1-shadow*(0.5+0.5*Math.cos(x/width*Math.PI*2)))+((x*71+y*137)%17)-8;
    const i=(y*width+x)*4;
    data[i]=data[i+1]=data[i+2]=v;data[i+3]=255;
  }
  return {width,height,data};
}
describe('feed sack camera precision', () => {
  it('recovers Code 39 in 90 slanted, shadowed, blurred and off-centre conditions', () => {
    for (const slope of [0,0.14,-0.14,0.28,-0.28])
      for (const shadow of [0,0.55,0.7])
        for (const blur of [0,0.35])
          for (const shift of [-40,0,40])
            expect(decodeFeedBarcodeFrame(imperfectCode39Frame(slope,shadow,blur,shift)),
              `slope=${slope}, shadow=${shadow}, blur=${blur}, shift=${shift}`).toBe('CODE39:322248');
  }, 20000);
  it('does not guess a distorted partial label or a random texture', () => {
    expect(decodeFeedBarcodeFrame(imperfectCode39Frame(0.28,0.7,0.35,0,'*322248'))).toBeNull();
    const width=420,height=240,data=new Uint8ClampedArray(width*height*4);
    let state=523;
    for(let i=0;i<data.length;i+=4) {
      state=(Math.imul(state,1664525)+1013904223)>>>0;
      data[i]=data[i+1]=data[i+2]=state>>>24;data[i+3]=255;
    }
    expect(decodeFeedBarcodeFrame({width,height,data})).toBeNull();
  });
});
