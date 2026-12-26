import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QrCameraCapture } from './QrCameraCapture';

const {decode}=vi.hoisted(()=>({decode:vi.fn()}));
vi.mock('jsqr',()=>({default:decode}));
const qr='fpqr1_'+'a'.repeat(43);
const stop=vi.fn();
let nextFrame:FrameRequestCallback | undefined;
beforeEach(()=>{
  vi.clearAllMocks();
  vi.stubGlobal('isSecureContext',true);
  Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{getUserMedia:vi.fn(async()=>({getTracks:()=>[{stop}]}))}});
  vi.spyOn(HTMLMediaElement.prototype,'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype,'pause').mockImplementation(()=>{});
  vi.spyOn(HTMLMediaElement.prototype,'readyState','get').mockReturnValue(2);
  vi.spyOn(HTMLVideoElement.prototype,'videoWidth','get').mockReturnValue(640);
  vi.spyOn(HTMLVideoElement.prototype,'videoHeight','get').mockReturnValue(480);
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({drawImage:vi.fn(),getImageData:()=>({data:new Uint8ClampedArray(4)})} as unknown as CanvasRenderingContext2D);
  vi.stubGlobal('requestAnimationFrame',(cb:FrameRequestCallback)=>{nextFrame=cb;return 1;});
  vi.stubGlobal('cancelAnimationFrame',()=>{nextFrame=undefined;});
  decode.mockReturnValue({data:qr});
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();nextFrame=undefined;});
describe('アプリ内QRカメラ',()=>{
  it('BarcodeDetectorなしでも鮮明な1フレームで一度だけ通知しカメラを停止する',async()=>{
    const scan=vi.fn();
    render(<QrCameraCapture disabled={false} onScan={scan}/>);
    fireEvent.click(screen.getByRole('button',{name:'カメラでQRを読み取る'}));
    await waitFor(()=>expect(nextFrame).toBeDefined());
    act(()=>nextFrame?.(200));
    expect(scan).toHaveBeenCalledExactlyOnceWith(qr);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(nextFrame).toBeUndefined();
  });
  it('別環境のQRを拒否して理由を示し、続けて有効なQRを読める',async()=>{
    const scan=vi.fn();
    decode.mockReturnValue({data:'https://other-farm.example/qr-management/scan?token='+qr});
    render(<QrCameraCapture disabled={false} onScan={scan}/>);
    fireEvent.click(screen.getByRole('button',{name:'カメラでQRを読み取る'}));
    await waitFor(()=>expect(nextFrame).toBeDefined());
    act(()=>nextFrame?.(200));
    expect(scan).not.toHaveBeenCalled();
    expect(screen.getByText(/別の環境で発行されたQR/)).toBeInTheDocument();
    decode.mockReturnValue({data:qr});
    act(()=>nextFrame?.(400));
    expect(scan).toHaveBeenCalledExactlyOnceWith(qr);
  });
  it('ソフトウェアで読めないフレームを端末標準解析で読み取る',async()=>{
    const scan=vi.fn();
    vi.stubGlobal('BarcodeDetector',class {async detect(){return [{rawValue:qr}];}});
    decode.mockReturnValue(null);
    render(<QrCameraCapture disabled={false} onScan={scan}/>);
    fireEvent.click(screen.getByRole('button',{name:'カメラでQRを読み取る'}));
    await waitFor(()=>expect(nextFrame).toBeDefined());
    await act(async()=>nextFrame?.(200));
    expect(scan).toHaveBeenCalledExactlyOnceWith(qr);
    expect(stop).toHaveBeenCalledTimes(1);
  });
  it('端末のネイティブ解析が遅れて成功してもソフトウェア解析と二重通知しない',async()=>{
    const scan=vi.fn();
    let finish:(results:Array<{rawValue:string}>)=>void=()=>{};
    vi.stubGlobal('BarcodeDetector',class {detect(){return new Promise<Array<{rawValue:string}>>(resolve=>{finish=resolve;});}});
    decode.mockReturnValue(null);
    render(<QrCameraCapture disabled={false} onScan={scan}/>);
    fireEvent.click(screen.getByRole('button',{name:'カメラでQRを読み取る'}));
    await waitFor(()=>expect(nextFrame).toBeDefined());
    act(()=>nextFrame?.(200));
    decode.mockReturnValue({data:qr});
    act(()=>nextFrame?.(400));
    await act(async()=>finish([{rawValue:qr}]));
    expect(scan).toHaveBeenCalledExactlyOnceWith(qr);
  });
  it('連続モードは直前QRを明示操作まで再通知しない',async()=>{
    const scan=vi.fn();
    render(<QrCameraCapture disabled={false} onScan={scan} autoStart previousToken={qr}/>);
    await waitFor(()=>expect(nextFrame).toBeDefined());
    act(()=>nextFrame?.(200));act(()=>nextFrame?.(400));
    expect(scan).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'同じ飼料をもう一度読み取る'}));
    act(()=>nextFrame?.(600));act(()=>nextFrame?.(800));
    expect(scan).toHaveBeenCalledExactlyOnceWith(qr);
  });
});
