import { describe, expect, it } from 'vitest';
import { createFarmProQrMatrix } from './qrCodeMatrix';
import { decodeQrPixels, qrFrameRegion } from './qrFrameDecode';
import { buildFeedQrLabelUrl } from './feedQrPayload';
import { parseFarmProQrScan } from './qrScanPayload';

const token='fpfeed1_'+'a'.repeat(43);
const origin='https://farmpro-feed-qr-test-20261226.onrender.com';
const payload=buildFeedQrLabelUrl(token,origin);
const matrix=createFarmProQrMatrix(payload);

// Actual pixels, produced from the existing version-6 label with its quiet zone.
// No decoder mocking: both label compatibility and decoding are exercised.
function raster(scale:number, dark:number, light:number, rotate=false, noise=0){
  const width=49*scale, result=new Uint8ClampedArray(width*width*4);
  for(let y=0;y<width;y++)for(let x=0;x<width;x++){
    const mx=Math.floor((rotate?y:x)/scale)-4;
    const my=Math.floor((rotate?width-1-x:y)/scale)-4;
    const black=matrix[my]?.[mx]===true;
    const v=(black?dark:light)+((x*17+y*31)%7-3)*noise;
    const i=(y*width+x)*4;
    result[i]=result[i+1]=result[i+2]=v;result[i+3]=255;
  }
  return {result,width};
}
describe('actual QR pixel decoding',()=>{
  it.each([
    [5,0,255,false,0],
    [3,0,255,false,0],
    [5,25,110,false,2],
    [4,70,180,true,2],
    [5,230,20,false,1],
  ])('decodes real label pixels: scale %s, dark %s, light %s, rotated %s, noise %s',(scale,dark,light,rotate,noise)=>{
    const {result,width}=raster(scale as number,dark as number,light as number,rotate as boolean,noise as number);
    expect(decodeQrPixels(result,width,width)).toBe(payload);
    expect(parseFarmProQrScan(decodeQrPixels(result,width,width)!,origin)).toBe(token);
  });
  it('alternates centered detail with full frame and keeps source coordinates in bounds',()=>{
    const center=qrFrameRegion(1920,1080,0), full=qrFrameRegion(1920,1080,1), close=qrFrameRegion(1920,1080,2);
    expect(full.x).toBe(0);expect(full.y).toBe(0);
    expect(center.x).toBeGreaterThan(full.x);
    expect(close.x).toBeGreaterThan(center.x);
    expect(close.sourceWidth).toBe(close.width);
    for(const r of [center,full,close]){
      expect(r.x+r.sourceWidth).toBeLessThanOrEqual(1920);
      expect(r.y+r.sourceHeight).toBeLessThanOrEqual(1080);
    }
  });
});
