// Compare two PNG screenshots without an image library.
import crypto from 'node:crypto';
import zlib from 'node:zlib';

// A colour channel has to move by more than this (out of 255) to count. Lower values
// flag anti-aliasing noise between two renders of the same content.
const CHANNEL_TOLERANCE = 28;
// Fewer differing pixels than this is treated as no change (a blinking caret, a 1px shift).
const MIN_DIFFERING_PIXELS = 120;

export function hashOf(buffer) {
  return crypto.createHash('sha1').update(buffer).digest('hex');
}

/**
 * Decode an 8-bit RGB or RGBA PNG, the only kinds Chrome's screenshots produce.
 * @returns {{ width: number, height: number, channels: 3 | 4, pixels: Buffer } | null}
 *   null for any other PNG variant.
 */
export function decodePng(buffer) {
  const SIGNATURE_BYTES = 8;
  let offset = SIGNATURE_BYTES;
  let width, height, colourType;
  const compressed = [];

  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const bitDepth = data[8];
      colourType = data[9];
      if (bitDepth !== 8) return null;
    } else if (type === 'IDAT') {
      compressed.push(data);
    }
    offset += 12 + length; // length + type + data + checksum
  }

  const channels = colourType === 6 ? 4 : colourType === 2 ? 3 : 0;
  if (!channels) return null;

  const raw = zlib.inflateSync(Buffer.concat(compressed));
  const rowBytes = width * channels;
  const pixels = Buffer.alloc(height * rowBytes);

  // Each row is stored as a filter byte followed by the row, with every byte predicted
  // from its neighbours (PNG spec, section 9). Undo the prediction row by row.
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (rowBytes + 1)];
    const source = y * (rowBytes + 1) + 1;
    const target = y * rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const left = x >= channels ? pixels[target + x - channels] : 0;
      const up = y ? pixels[target - rowBytes + x] : 0;
      const upLeft = x >= channels && y ? pixels[target - rowBytes + x - channels] : 0;
      let value = raw[source + x];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += (left + up) >> 1;
      else if (filter === 4) value += paeth(left, up, upLeft);
      pixels[target + x] = value & 255;
    }
  }
  return { width, height, channels, pixels };
}

function paeth(left, up, upLeft) {
  const distLeft = Math.abs(up - upLeft);
  const distUp = Math.abs(left - upLeft);
  const distUpLeft = Math.abs(left + up - 2 * upLeft);
  if (distLeft <= distUp && distLeft <= distUpLeft) return left;
  return distUp <= distUpLeft ? up : upLeft;
}

/**
 * Do two PNG screenshots look different?
 * @returns {{ differs: boolean, percent: number | null }}
 *   `percent` is the share of pixels that differ; null when the images are different
 *   sizes or cannot be decoded, in which case `differs` is true.
 */
export function pixelDiff(pngA, pngB) {
  const a = decodePng(pngA);
  const b = decodePng(pngB);
  if (!a || !b || a.width !== b.width || a.height !== b.height) {
    return { differs: true, percent: null };
  }
  const total = a.width * a.height;
  let differing = 0;
  for (let pixel = 0, i = 0, j = 0; pixel < total; pixel++, i += a.channels, j += b.channels) {
    const moved =
      Math.abs(a.pixels[i] - b.pixels[j]) > CHANNEL_TOLERANCE ||
      Math.abs(a.pixels[i + 1] - b.pixels[j + 1]) > CHANNEL_TOLERANCE ||
      Math.abs(a.pixels[i + 2] - b.pixels[j + 2]) > CHANNEL_TOLERANCE;
    if (moved) differing++;
  }
  return {
    differs: differing > MIN_DIFFERING_PIXELS,
    percent: +((differing / total) * 100).toFixed(2),
  };
}
