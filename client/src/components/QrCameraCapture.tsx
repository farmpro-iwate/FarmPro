import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Stack, Typography } from '@mui/material';
import { parseFarmProQrScan } from '../utils/qrScanPayload';
import { isFeedQrToken } from '../utils/feedQrPayload';

/** QR decoding runs locally on both Safari and Android, without BarcodeDetector.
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
  const stop = useCallback(() => { release(); setActive(false); setStarting(false); }, [release]);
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
    setError(''); setStarting(true);
    try {
      const media = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
        facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 },
      } });
      if (ticket !== generation.current || document.visibilityState !== 'visible') { media.getTracks().forEach(track => track.stop()); return; }
      stream.current = media;
      const element = video.current;
      if (!element) throw new Error('カメラの表示を準備できませんでした。');
      element.srcObject = media; await element.play();
      const { default: decode } = await import('jsqr');
      if (ticket !== generation.current || document.visibilityState !== 'visible') return;
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('カメラ画像を読み取れませんでした。');
      setStarting(false); setActive(true);
      let last = 0, candidate: string | null = null;
      const scan = (now: number) => {
        if (ticket !== generation.current || !stream.current) return;
        if (now - last >= 180 && element.readyState >= 2 && element.videoWidth && element.videoHeight) {
          last = now;
          try {
            const scale = Math.min(1, 1280 / Math.max(element.videoWidth, element.videoHeight));
            const width = Math.round(element.videoWidth * scale), height = Math.round(element.videoHeight * scale);
            if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
            ctx.drawImage(element, 0, 0, width, height);
            const decoded = decode(ctx.getImageData(0, 0, width, height).data, width, height, { inversionAttempts: 'attemptBoth' });
            const token = decoded ? parseFarmProQrScan(decoded.data, window.location.origin) : null;
            if (token && (!feedOnly || isFeedQrToken(token)) && (token !== previousToken || allowRepeatRef.current)) {
              // Two consecutive matching frames avoid accidental selection.
              if (token === candidate) { stop(); scanCallback.current(token); return; }
              candidate = token;
            } else candidate = null;
          } catch { candidate = null; }
        }
        frame.current = requestAnimationFrame(scan);
      };
      frame.current = requestAnimationFrame(scan);
    } catch {
      if (ticket === generation.current) {
        stop(); setError('カメラを開始できません。カメラの許可を確認して、アプリ内で再試行してください。');
      }
    }
  }, [disabled, supported, feedOnly, previousToken, stop]);
  useEffect(() => {
    if (!autoStart || disabled || autoStarted.current) return;
    // Defer one turn so StrictMode cleanup does not leave a stale camera.
    const timer = window.setTimeout(() => { autoStarted.current=true; void start(); }, 0);
    return () => window.clearTimeout(timer);
  }, [autoStart, disabled, start]);

  return <Stack spacing={1}>
    <Typography fontWeight={800}>アプリ内カメラで読み取り</Typography>
    {!supported && <Alert severity="info">この端末ではカメラを開始できません。HTTPS接続とカメラの許可を確認するか、QRの内容を貼り付けてください。</Alert>}
    <Box sx={{ bgcolor: '#111', borderRadius: 2, overflow: 'hidden', display: active || starting ? 'block' : 'none' }}>
      <video ref={video} playsInline muted autoPlay aria-label="QRコード読み取りカメラ" style={{ width:'100%', maxHeight:360, objectFit:'cover' }}/>
    </Box>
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
