import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Stack } from '@mui/material';
import { decodeFeedBarcodeFrame } from '../utils/feedBarcodeDecoder';

/** Camera frames are decoded locally, never uploaded or saved. */
export function FeedBarcodeCamera({ disabled, onScan }: { disabled: boolean; onScan: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const frame = useRef<number | null>(null);
  const generation = useRef(0);
  const [running, setRunning] = useState(false);
  const [readingPhoto, setReadingPhoto] = useState(false);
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
  const stop = useCallback(() => { release(); setRunning(false); setReadingPhoto(false); }, [release]);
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
    if (!supported || disabled || running || readingPhoto || document.visibilityState !== 'visible') return;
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
      // Supported Android browsers can request continuous autofocus. Safari may omit it.
      // This is an optional hint, never a prerequisite for scanning.
      const track = media.getVideoTracks?.()[0];
      try {
        const capabilities = track?.getCapabilities?.() as (MediaTrackCapabilities & { focusMode?: string[] }) | undefined;
        if (capabilities?.focusMode?.includes('continuous')) {
          void track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] }).catch(() => {});
        }
      } catch { /* continue with the device's default focus behavior */ }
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
            const scale = Math.min(1, 1920 / Math.max(element.videoWidth, element.videoHeight));
            const width = Math.round(element.videoWidth * scale), height = Math.round(element.videoHeight * scale);
            if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
            ctx.drawImage(element, 0, 0, width, height);
            const code = decodeFeedBarcodeFrame(ctx.getImageData(0, 0, width, height));
            if (code && code === previous) { stop(); onScan(code); return; }
            previous = code;
            last = performance.now();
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

  async function readPhoto(file: File) {
    if (disabled || readingPhoto) return;
    stop();
    const ticket = ++generation.current;
    setError(''); setReadingPhoto(true);
    let url: string | undefined;
    try {
      url = URL.createObjectURL(file);
      const image = new Image();
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error('写真を開けませんでした。'));
        image.src = url!;
      });
      if (ticket !== generation.current) return;
      // A still photograph can provide more detail than the live video stream.
      // Bound canvas memory, particularly for iOS.
      const scale = Math.min(1, 2560 / Math.max(image.naturalWidth, image.naturalHeight));
      const width = Math.round(image.naturalWidth * scale), height = Math.round(image.naturalHeight * scale);
      if (!width || !height) throw new Error('写真のサイズを確認できませんでした。');
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('写真を読み取れませんでした。');
      ctx.drawImage(image, 0, 0, width, height);
      const code = decodeFeedBarcodeFrame(ctx.getImageData(0, 0, width, height));
      if (ticket !== generation.current) return;
      if (code) { stop(); onScan(code); }
      else setError('写真から特定できませんでした。バーコード全体と両側の余白だけを大きく撮り直すか、番号を直接入力してください。');
    } catch {
      if (ticket === generation.current) setError('写真を読み取れませんでした。撮り直すか、番号を直接入力してください。');
    } finally {
      if (url) URL.revokeObjectURL(url);
      if (ticket === generation.current) setReadingPhoto(false);
    }
  }

  return <Stack spacing={1}>
    {!supported && <Alert severity="info">この端末では動画カメラを利用できません。写真からの読み取りまたは番号の手入力をお試しください。</Alert>}
    <Box sx={{ display: running ? 'block' : 'none', bgcolor: '#111', borderRadius: 1, overflow: 'hidden' }}>
      <video ref={video} playsInline muted autoPlay aria-label="飼料バーコード読み取りカメラ"
        style={{ width: '100%', maxHeight: 300, objectFit: 'contain' }} />
    </Box>
    {running && <Alert severity="info">バーコードを1つだけ、枠全体と両端の余白が見えるよう近づけてください。袋のシワを伸ばし、明るい場所で、ピントが合うまで静止してください。</Alert>}
    {error && <Alert severity="warning">{error}</Alert>}
    <Button type="button" variant="outlined" disabled={!supported || disabled || readingPhoto} onClick={() => running ? stop() : void start()}>
      {running ? 'カメラを停止' : 'カメラでバーコードを読む'}
    </Button>
    <input ref={photoInput} type="file" accept="image/*" capture="environment" aria-label="バーコード写真"
      hidden onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) void readPhoto(file);
      }} />
    <Button type="button" variant="outlined" disabled={disabled || readingPhoto} onClick={() => {
      stop(); setError(''); photoInput.current?.click();
    }}>
      {readingPhoto ? '写真を解析中…' : '写真を撮って読み取る'}
    </Button>
  </Stack>;
}

