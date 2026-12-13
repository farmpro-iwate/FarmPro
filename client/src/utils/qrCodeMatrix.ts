/**
 * QR Model 2, version 6 / error correction L, fixed for Farm Pro scan URLs.
 * Deterministic and entirely local: never transmits a label token to a QR service.
 * Uses the ISO/IEC 18004 data layout, Reed-Solomon parity, and mask pattern 0.
 * The fixed 134-byte capacity deliberately rejects URLs that cannot fit.
 */
export function createFarmProQrMatrix(payload: string): boolean[][] {
  const size = 41;
  const blockCount = 2;
  const dataPerBlock = 68;
  const eccPerBlock = 18;
  const dataCapacity = blockCount * dataPerBlock;
  const bytes = Array.from(new TextEncoder().encode(payload));
  if (bytes.length > 134) throw new Error('QR_PAYLOAD_TOO_LONG');

  const dataBits: number[] = [];
  const appendBits = (value: number, count: number) => {
    for (let i = count - 1; i >= 0; i--) dataBits.push((value >>> i) & 1);
  };
  appendBits(4, 4); // Byte mode.
  appendBits(bytes.length, 8);
  for (const byte of bytes) appendBits(byte, 8);
  for (let i = 0; i < Math.min(4, dataCapacity * 8 - dataBits.length); i++) dataBits.push(0);
  while (dataBits.length % 8 !== 0) dataBits.push(0);
  const data: number[] = [];
  for (let i = 0; i < dataBits.length; i += 8) {
    let value = 0;
    for (let j = 0; j < 8; j++) value = value * 2 + dataBits[i + j];
    data.push(value);
  }
  for (let i = 0; data.length < dataCapacity; i++) data.push(i % 2 === 0 ? 0xec : 0x11);

  const multiply = (x: number, y: number) => {
    let z = 0;
    for (let i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11d);
      z ^= ((y >>> i) & 1) * x;
    }
    return z;
  };
  const generator = new Uint8Array(eccPerBlock);
  generator[eccPerBlock - 1] = 1;
  let root = 1;
  for (let i = 0; i < eccPerBlock; i++) {
    for (let j = 0; j < eccPerBlock; j++) {
      generator[j] = multiply(generator[j], root);
      if (j + 1 < eccPerBlock) generator[j] ^= generator[j + 1];
    }
    root = multiply(root, 2);
  }
  const dataBlocks: number[][] = [];
  const eccBlocks: number[][] = [];
  for (let block = 0; block < blockCount; block++) {
    const part = data.slice(block * dataPerBlock, (block + 1) * dataPerBlock);
    dataBlocks.push(part);
    const remainder = new Uint8Array(eccPerBlock);
    for (const byte of part) {
      const factor = byte ^ remainder[0];
      remainder.copyWithin(0, 1);
      remainder[eccPerBlock - 1] = 0;
      for (let j = 0; j < eccPerBlock; j++) remainder[j] ^= multiply(generator[j], factor);
    }
    eccBlocks.push(Array.from(remainder));
  }
  const codewords: number[] = [];
  for (let j = 0; j < dataPerBlock; j++)
    for (let block = 0; block < blockCount; block++) codewords.push(dataBlocks[block][j]);
  for (let j = 0; j < eccPerBlock; j++)
    for (let block = 0; block < blockCount; block++) codewords.push(eccBlocks[block][j]);

  const cells: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const functions: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const put = (x: number, y: number, dark: boolean) => {
    if (x >= 0 && y >= 0 && x < size && y < size) {
      cells[y][x] = dark;
      functions[y][x] = true;
    }
  };
  function finder(cx: number, cy: number) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const distance = Math.max(Math.abs(dx), Math.abs(dy));
      put(cx + dx, cy + dy, distance !== 2 && distance !== 4);
    }
  }
  finder(3, 3);
  finder(size - 4, 3);
  finder(3, size - 4);
  for (let i = 8; i < size - 8; i++) {
    put(i, 6, i % 2 === 0);
    put(6, i, i % 2 === 0);
  }
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++)
    put(34 + dx, 34 + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);

  // Reserve all format modules before placing data.
  for (let i = 0; i <= 8; i++) if (i !== 6) { put(8, i, false); put(i, 8, false); }
  for (let i = 0; i < 8; i++) { put(size - 1 - i, 8, false); put(8, size - 1 - i, false); }
  put(8, size - 8, true);
  let bitIndex = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vertical = 0; vertical < size; vertical++) {
      const upward = ((right + 1) & 2) === 0;
      const y = upward ? size - 1 - vertical : vertical;
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        if (functions[y][x]) continue;
        const bit = bitIndex < codewords.length * 8
          ? (codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1 : 0;
        cells[y][x] = Boolean(bit ^ ((x + y) % 2 === 0 ? 1 : 0));
        bitIndex++;
      }
    }
  }
  // Error correction level L, mask 0: BCH-protected format string 0x77c4.
  const format = 0x77c4;
  const formatBit = (i: number) => Boolean((format >>> i) & 1);
  for (let i = 0; i <= 5; i++) put(8, i, formatBit(i));
  put(8, 7, formatBit(6));
  put(8, 8, formatBit(7));
  put(7, 8, formatBit(8));
  for (let i = 9; i < 15; i++) put(14 - i, 8, formatBit(i));
  for (let i = 0; i < 8; i++) put(size - 1 - i, 8, formatBit(i));
  for (let i = 8; i < 15; i++) put(8, size - 15 + i, formatBit(i));
  put(8, size - 8, true);
  return cells;
}

/** One SVG path with a 4-module white quiet zone around the entire symbol. */
export function qrMatrixToSvgPath(matrix: readonly (readonly boolean[])[]): string {
  const commands: string[] = [];
  for (let y = 0; y < matrix.length; y++) {
    for (let x = 0; x < matrix[y].length; x++) {
      if (matrix[y][x]) commands.push(`M${x + 4} ${y + 4}h1v1h-1z`);
    }
  }
  return commands.join('');
}
