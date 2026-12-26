import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Stack, Typography } from '@mui/material';
import { parseFarmProQrScan, qrScanRejection } from '../utils/qrScanPayload';
import { isFeedQrToken } from '../utils/feedQrPayload';

type CameraCapabilities = MediaTrackCapabilities & { torch?: boolean; focusMode?: string[] };
type CameraConstraint = MediaTrackConstraintSet & { torch?: boolean; focusMode?: string };
type NativeQrDetector = { detect(source: HTMLVideoElement): Promise<Array<{rawValue: string}>> };
function createNativeDetector(): NativeQrDetector | null {
  try {
    const Detector = (globalThis as typeof globalThis & { BarcodeDetector?: new (options: { formats: string[] }) => NativeQrDetector }).BarcodeDetector;
    return Detector ? new Detector({ formats: ['qr_code'] }) : null;
  } catch { return null; }
}

/** QR decoding runs locally on both Safari and Android; native BarcodeDetector is optional.
 * No camera access until explicit start (or continuation of a user-started QR workflow).
 * No frame is uploaded, saved, or retained after the camera stops. */
export function QrCameraCapture({ disabled, onScan, autoStart = false, feedOnly = false, previousToken }: {
  disabled: boolean;
  onScan: (token: string) => void;
  autoStart?: boolean;
  feedOnly?: boolean;
  previousToken?: string;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const frame = useRef<number | null>(null);
  const generation = useRef(0);
  const running = useRef(false);
  const autoStarted = useRef(false);
  const [active, setActive] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const [hint, setHint] = useState('');
  const [torchAvailable, setTorchAvailable] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const torchBusy = useRef(false);
  const lastHint = useRef('');
  const showHint = useCallback((message: string) => {
    if (lastHint.current === message) return;
    lastHint.current = message; setHint(message);
  }, []);
  const [allowRepeat, setAllowRepeat] = useState(false);
  const allowRepeatRef = useRef(false);
  const scanCallback = useRef(onScan);
  scanCallback.current = onScan;
  const supported = typeof window !== 'undefined' && window.isSecureContext && !!navigator.mediaDevices?.getUserMedia;
  const release = useCallback(() => {
    generation.current++;
    running.current = false;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    stream.current?.getTracks().forEach(track => track.stop());
    stream.current = null;
    if (video.current) {
      video.current.pause();
      video.current.srcObject = null;
    }
  }, []);
  const stop = useCallback(() => { release(); setActive(false); setStarting(false); setTorchAvailable(false); setTorchOn(false); }, [release]);
  useEffect(() => {
    const hide = () => { if (document.visibilityState !== 'visible') stop(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', stop);
    return () => { document.removeEventListener('visibilitychange', hide); window.removeEventListener('pagehide', stop); release(); };
  }, [release, stop]);
  useEffect(() => { if (disabled) stop(); }, [disabled, stop]);

  const start = useCallback(async () => {
    if (!supported || running.current || disabled || document.visibilityState !== 'visible') return;
    running.current = true;
    const ticket = ++generation.current;
    setError(''); showHint(''); setStarting(true);
    try {
      const media = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
        facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 },
      } });
      if (ticket !== generation.current || document.visibilityState !== 'visible') { media.getTracks().forEach(track => track.stop()); return; }
      stream.current = media;
      const track = media.getVideoTracks?.()[0];
      if (track && typeof track.getCapabilities === 'function') {
        try {
          const capabilities = track.getCapabilities() as CameraCapabilities;
          setTorchAvailable(capabilities.torch === true);
          if (capabilities.focusMode?.includes('continuous'))
            void track.applyConstraints({advanced:[{focusMode:'continuous'} as CameraConstraint]}).catch(()=>{});
        } catch { /* device/browser does not expose camera controls */ }
      }
      const element = video.current;
      if (!element) throw new Error('カメラの表示を準備できませんでした。');
      element.srcObject = media; await element.play();
      const { decodeQrPixels, qrFrameRegion } = await import('../utils/qrFrameDecode');
      if (ticket !== generation.current || document.visibilityState !== 'visible') return;
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('カメラ画像を読み取れませんでした。');
      setStarting(false); setActive(true);
      let last = -Infinity, phase = 0, errors = 0;
      let detector = createNativeDetector(), nativeBusy = false;
      let accepted = false;
      const accept = (raw: string): boolean => {
        if (accepted || ticket !== generation.current || !stream.current) return false;
        const token = parseFarmProQrScan(raw, window.location.origin);
        if (!token) {
          showHint(qrScanRejection(raw, window.location.origin) === 'other-origin'
            ? '別の環境で発行されたQRです。この環境で発行したQRを読み取ってください。'
            : 'FarmProの管理用QRではありません。対象のQRを確認してください。');
          return false;
        }
        if (feedOnly && !isFeedQrToken(token)) {
          showHint('飼料管理用のQRを読み取ってください。'); return false;
        }
        if (token === previousToken && !allowRepeatRef.current) {
          showHint('直前のQRです。次の飼料をかざしてください。'); return false;
        }
        // A complete, validated QR is sufficient for selection. It does NOT
        // save inventory; the authenticated resolver and explicit save remain.
        // The generation/accepted guards prevent a second native/software hit.
        accepted = true; stop(); showHint(''); scanCallback.current(token); return true;
      };
      const scan = (now: number) => {
        if (ticket !== generation.current || !stream.current || accepted) return;
        if (now - last >= 170 && element.readyState >= 2 && element.videoWidth && element.videoHeight) {
          last = now;
          try {
            const region = qrFrameRegion(element.videoWidth, element.videoHeight, phase++);
            const {x,y,sourceWidth,sourceHeight,width,height}=region;
            if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
            ctx.drawImage(element, x, y, sourceWidth, sourceHeight, 0, 0, width, height);
            const decoded = decodeQrPixels(ctx.getImageData(0, 0, width, height).data, width, height);
            errors = 0;
            if (decoded && accept(decoded)) return;
          } catch {
            if (++errors >= 3) showHint('カメラ画像を解析できません。カメラを停止して再試行してください。');
          }
          // Android may additionally provide a hardware/platform QR decoder.
          // Its absence or failure never disables Safari's software decoder.
          if (detector && !nativeBusy) {
            nativeBusy = true;
            try {
              void detector.detect(element).then(results => {
                if (ticket !== generation.current || accepted) return;
                const values = [...new Set(results.map(r => r.rawValue))];
                if (values.length === 1) accept(values[0]);
                else if (values.length > 1) showHint('QRを1枚ずつ枠内にかざしてください。');
              }).catch(() => { detector = null; }).finally(() => { nativeBusy = false; });
            } catch { detector = null; nativeBusy = false; }
          }
        }
        frame.current = requestAnimationFrame(scan);
      };
      frame.current = requestAnimationFrame(scan);
    } catch {
      if (ticket === generation.current) {
        stop(); setError('カメラを開始できません。カメラの許可を確認して、アプリ内で再試行してください。');
      }
    }
  }, [disabled, supported, feedOnly, previousToken, stop, showHint]);
  useEffect(() => {
    if (!autoStart || disabled || autoStarted.current) return;
    // Defer one turn so StrictMode cleanup does not leave a stale camera.
    const timer = window.setTimeout(() => { autoStarted.current=true; void start(); }, 0);
    return () => window.clearTimeout(timer);
  }, [autoStart, disabled, start]);

  async function toggleTorch() {
    const track = stream.current?.getVideoTracks?.()[0];
    if (!track || torchBusy.current) return;
    const ticket = generation.current;
    torchBusy.current = true;
    try {
      const next = !torchOn;
      await track.applyConstraints({advanced:[{torch:next} as CameraConstraint]});
      if (ticket === generation.current) setTorchOn(next);
    } catch { if (ticket === generation.current) showHint('この端末ではライトを切り替えられません。'); }
    finally { torchBusy.current = false; }
  }

  return <Stack spacing={1}>
    <Typography fontWeight={800}>アプリ内カメラで読み取り</Typography>
    {!supported && <Alert severity="info">この端末ではカメラを開始できません。HTTPS接続とカメラの許可を確認するか、QRの内容を貼り付けてください。</Alert>}
    <Box sx={{ bgcolor: '#111', borderRadius: 2, overflow: 'hidden', position:'relative', display: active || starting ? 'block' : 'none' }}>
      <video ref={video} playsInline muted autoPlay aria-label="QRコード読み取りカメラ" style={{ width:'100%', maxHeight:420, objectFit:'contain', display:'block' }}/>
      {active && <Box aria-hidden="true" sx={{position:'absolute',inset:0,display:'grid',placeItems:'center',pointerEvents:'none'}}><Box sx={{width:'58%',maxWidth:250,aspectRatio:'1',border:'2px solid white',borderRadius:1,boxShadow:'0 0 0 999px rgba(0,0,0,.20)'}}/></Box>}
    </Box>
    {active && <Typography variant="body2" color="text.secondary">QR全体を白い枠内に入れ、反射や手ブレを避けてください。</Typography>}
    {active && torchAvailable && <Button type="button" variant="outlined" onClick={()=>void toggleTorch()}>{torchOn?'ライトを消す':'ライトを点ける'}</Button>}
    {hint && <Alert severity="info" role="status">{hint}</Alert>}
    {starting && <Stack direction="row" alignItems="center" spacing={1}><CircularProgress size={20}/><Typography>カメラを準備しています</Typography></Stack>}
    {error && <Alert severity="warning">{error}</Alert>}
    {previousToken && !allowRepeat && <Stack spacing={1}>
      <Alert severity="info">直前のQRは自動で再読み取りしません。次の飼料をかざしてください。</Alert>
      <Button type="button" variant="outlined" disabled={disabled} onClick={() => { allowRepeatRef.current=true; setAllowRepeat(true); }}>同じ飼料をもう一度読み取る</Button>
    </Stack>}
    <Button type="button" variant="outlined" size="large" disabled={!supported || disabled} onClick={() => active || starting ? stop() : void start()}>
      {starting?'カメラの準備を中止':active?'カメラを停止':'カメラでQRを読み取る'}
    </Button>
  </Stack>;
}
