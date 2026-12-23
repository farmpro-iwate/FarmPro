import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Stack } from '@mui/material';
import { decodeFeedBarcodeFrame } from '../utils/feedBarcodeDecoder';

/** Camera frames are decoded locally, never uploaded or saved. */
export function FeedBarcodeCamera({ disabled, onScan }: { disabled: boolean; onScan: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const frame = useRef<number | null>(null);
  const generation = useRef(0);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const supported = typeof window !== 'undefined' && window.isSecureContext && !!navigator.mediaDevices?.getUserMedia;
  const release = useCallback(() => {
    generation.current++;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    stream.current?.getTracks().forEach(track => track.stop());
    stream.current = null;
    if (video.current) { video.current.pause(); video.current.srcObject = null; }
  }, []);
  const stop = useCallback(() => { release(); setRunning(false); }, [release]);
  useEffect(() => {
    const hide = () => { if (document.visibilityState !== 'visible') stop(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', stop);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', stop);
      release();
    };
  }, [release, stop]);
  useEffect(() => { if (disabled) stop(); }, [disabled, stop]);

  async function start() {
    if (!supported || disabled || running || document.visibilityState !== 'visible') return;
    const ticket = ++generation.current;
    setError(''); setRunning(true);
    try {
      const media = await navigator.mediaDevices.getUserMedia({
        audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      });
      if (ticket !== generation.current || document.visibilityState !== 'visible') {
        media.getTracks().forEach(track => track.stop()); return;
      }
      stream.current = media;
      const element = video.current;
      if (!element) throw new Error('カメラを準備できませんでした。');
      element.srcObject = media;
      await element.play();
      if (ticket !== generation.current) return;
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('カメラ画像を読み取れませんでした。');
      let last = 0, previous: string | null = null;
      const scan = (now: number) => {
        if (ticket !== generation.current || !stream.current) return;
        if (now - last >= 200 && element.readyState >= 2 && element.videoWidth && element.videoHeight) {
          last = now;
          try {
            const scale = Math.min(1, 1600 / Math.max(element.videoWidth, element.videoHeight));
            const width = Math.round(element.videoWidth * scale), height = Math.round(element.videoHeight * scale);
            if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
            ctx.drawImage(element, 0, 0, width, height);
            const code = decodeFeedBarcodeFrame(ctx.getImageData(0, 0, width, height));
            if (code && code === previous) { stop(); onScan(code); return; }
            previous = code;
          } catch {
            stop(); setError('読み取りができませんでした。番号を直接入力できます。'); return;
          }
        }
        frame.current = requestAnimationFrame(scan);
      };
      frame.current = requestAnimationFrame(scan);
    } catch {
      if (ticket === generation.current) {
        stop(); setError('カメラを開始できません。カメラの許可を確認するか、番号を直接入力してください。');
      }
    }
  }

  return <Stack spacing={1}>
    {!supported && <Alert severity="info">この端末ではカメラを利用できません。バーコード番号を直接入力してください。</Alert>}
    <Box sx={{ display: running ? 'block' : 'none', bgcolor: '#111', borderRadius: 1, overflow: 'hidden' }}>
      <video ref={video} playsInline muted autoPlay aria-label="飼料バーコード読み取りカメラ"
        style={{ width: '100%', maxHeight: 300, objectFit: 'contain' }} />
    </Box>
    {running && <Alert severity="info">バーコードを1つだけ、枠全体と両端の余白が見えるよう近づけてください。明るい場所で、ピントが合うまで静止してください。</Alert>}
    {error && <Alert severity="warning">{error}</Alert>}
    <Button type="button" variant="outlined" disabled={!supported || disabled} onClick={() => running ? stop() : void start()}>
      {running ? 'カメラを停止' : 'カメラでバーコードを読む'}
    </Button>
  </Stack>;
}
