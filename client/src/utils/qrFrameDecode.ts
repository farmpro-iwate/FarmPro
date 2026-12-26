import jsQR from 'jsqr';

/** Alternate a centered, native-resolution crop with the whole image.
 * Both use the same decoder and preserve the full symbol/quiet zone.
 * Never store or transmit a frame. */
export function qrFrameRegion(width: number, height: number, phase: number) {
  const fraction = phase % 3 === 1 ? 1 : phase % 3 === 0 ? 0.86 : 0.64;
  const sourceWidth = Math.max(1, Math.round(width * fraction));
  const sourceHeight = Math.max(1, Math.round(height * fraction));
  const scale = Math.min(1, 1440 / Math.max(sourceWidth, sourceHeight));
  return {
    x: Math.round((width - sourceWidth) / 2), y: Math.round((height - sourceHeight) / 2),
    sourceWidth, sourceHeight,
    width: Math.max(1, Math.round(sourceWidth * scale)), height: Math.max(1, Math.round(sourceHeight * scale)),
  };
}

export function decodeQrPixels(data: Uint8ClampedArray, width: number, height: number): string | null {
  return jsQR(data, width, height, { inversionAttempts: 'attemptBoth' })?.data ?? null;
}
