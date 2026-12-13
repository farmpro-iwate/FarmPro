import { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Stack, Typography } from '@mui/material';
import { parseFarmProQrScan } from '../utils/qrScanPayload';

type QrDetection = { rawValue: string };
type QrDetector = { detect(source: HTMLVideoElement): Promise<QrDetection[]> };
type QrDetectorConstructor = {
  new (options: { formats: string[] }): QrDetector;
  getSupportedFormats?: () => Promise<string[]>;
};

function getQrDetector(): QrDetectorConstructor | undefined {
  return (window as Window & { BarcodeDetector?: QrDetectorConstructor }).BarcodeDetector;
}

/**
 * Camera access is opt-in and never starts from a QR URL alone.
 * The detector and video stay entirely on-device; only the validated token
 * is handed to the existing authenticated QR resolver.
 */
export function QrCameraCapture({ disabled, onScan }: {
  disabled: boolean;
  onScan: (token: string) => void;
}) {
  const video = useRef<HTMLVideoElement | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const frame = useRef<number | null>(null);
  const generation = useRef(0);
  const [active, setActive] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const [supported] = useState(() =>
    typeof window !== 'undefined' && window.isSecureContext &&
    !!navigator.mediaDevices?.getUserMedia && !!getQrDetector());

  function stop() {
    generation.current++;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    for (const track of stream.current?.getTracks() || []) track.stop();
    stream.current = null;
    if (video.current) {
      video.current.pause();
      video.current.srcObject = null;
    }
    setActive(false);
    setStarting(false);
  }

  useEffect(() => {
    const release = () => {
      generation.current++;
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
      for (const track of stream.current?.getTracks() || []) track.stop();
      stream.current = null;
      if (video.current) {
        video.current.pause();
        video.current.srcObject = null;
      }
      setActive(false);
      setStarting(false);
    };
    // Camera must not continue recording when the user switches apps/tabs.
    const onVisibility = () => { if (document.visibilityState !== 'visible') release(); };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', release);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', release);
      release();
    };
  }, []);

  useEffect(() => { if (disabled) stop(); }, [disabled]);

  async function start() {
    if (active || starting || disabled || document.visibilityState !== 'visible') return;
    const Detector = getQrDetector();
    if (!Detector || !navigator.mediaDevices?.getUserMedia || !window.isSecureContext) {
      setError('この端末ではアプリ内カメラを利用できません。標準カメラからQRを開いてください。');
      return;
    }
    setError('');
    setStarting(true);
    const ticket = ++generation.current;
    try {
      if (Detector.getSupportedFormats) {
        const formats = await Detector.getSupportedFormats();
        if (!formats.includes('qr_code')) throw new Error('このブラウザはQRの検出に対応していません。');
      }
      if (ticket !== generation.current || disabled || document.visibilityState !== 'visible') return;
      const media = await navigator.mediaDevices.getUserMedia({
        audio: false, video: { facingMode: { ideal: 'environment' } },
      });
      if (ticket !== generation.current || disabled || document.visibilityState !== 'visible') {
        media.getTracks().forEach(track => track.stop());
        return;
      }
      stream.current = media;
      const element = video.current;
      if (!element) throw new Error('カメラの表示を準備できませんでした。');
      element.srcObject = media;
      await element.play();
      if (ticket !== generation.current || document.visibilityState !== 'visible') { stop(); return; }
      setStarting(false);
      setActive(true);
      const detector = new Detector({ formats: ['qr_code'] });
      let lastFrame = 0;
      const scanFrame = async (now: number) => {
        if (ticket !== generation.current || !stream.current) return;
        if (now - lastFrame < 180 || element.readyState < 2) {
          frame.current = requestAnimationFrame(scanFrame);
          return;
        }
        lastFrame = now;
        try {
          const detections = await detector.detect(element);
          if (ticket !== generation.current) return;
          for (const detection of detections) {
            const token = parseFarmProQrScan(detection.rawValue, window.location.origin);
            if (token) {
              stop();
              onScan(token);
              return;
            }
          }
        } catch {
          // A missed frame is not evidence of a valid QR. Continue scanning.
        }
        if (ticket === generation.current) frame.current = requestAnimationFrame(scanFrame);
      };
      frame.current = requestAnimationFrame(scanFrame);
    } catch (cause) {
      if (ticket === generation.current) {
        stop();
        setError(cause instanceof Error ? cause.message : 'カメラを開始できませんでした。');
      }
    } finally {
      if (ticket === generation.current) setStarting(false);
    }
  }

  return (
    <Stack spacing={1}>
      <Typography fontWeight={800}>アプリ内カメラで読み取り</Typography>
      {!supported && <Alert severity="info">
        このブラウザはアプリ内QR検出に未対応です。スマホ標準カメラからラベルのQRを開く方法をご利用ください。
      </Alert>}
      <Box sx={{ bgcolor: '#111', borderRadius: 2, overflow: 'hidden', display: active || starting ? 'block' : 'none' }}>
        <video ref={video} playsInline muted autoPlay aria-label="QRコード読み取りカメラ"
          style={{ width: '100%', maxHeight: 360, objectFit: 'cover' }} />
      </Box>
      {starting && <Stack direction="row" alignItems="center" spacing={1}>
        <CircularProgress size={20} /><Typography>カメラを準備しています</Typography>
      </Stack>}
      {error && <Alert severity="warning">{error}</Alert>}
      <Button variant="outlined" size="large" disabled={!supported || disabled}
        onClick={() => { if (active || starting) stop(); else void start(); }}>
        {starting ? 'カメラの準備を中止' : active ? 'カメラを停止' : 'カメラでQRを読み取る'}
      </Button>
    </Stack>
  );
}
