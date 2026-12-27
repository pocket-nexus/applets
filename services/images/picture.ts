// SPDX-License-Identifier: GPL-3.0-or-later
// services/images/picture.ts — a JPEG, PNG, WebP or GIF as the pixels of an IMG
// entry. Bun decodes and scales it, and gives pixels only as a PNG, which is
// read back here.
import { inflateSync } from "node:zlib";

interface Picture {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/** An 8-bit, non-interlaced PNG's pixels, which is what Bun.Image writes. */
function decodePng(png: Uint8Array): Picture {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const width = view.getUint32(16), height = view.getUint32(20);
  const channels = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as Record<number, number>)[png[25]!];
  if (png[24] !== 8 || png[28] !== 0 || !channels) throw new Error("an unexpected PNG");
  const parts: Uint8Array[] = [];
  for (let at = 8; at < png.length; at += 12 + view.getUint32(at)) {
    if (view.getUint32(at + 4) === 0x49444154) parts.push(png.subarray(at + 8, at + 8 + view.getUint32(at)));
  }
  const data = inflateSync(Buffer.concat(parts));
  const stride = width * channels;
  const rows = new Uint8Array(stride * height);
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const filter = data[y * (stride + 1)]!;
    for (let i = 0; i < stride; i++) {
      const at = y * stride + i;
      const left = i >= channels ? rows[at - channels]! : 0;
      const up = y > 0 ? rows[at - stride]! : 0;
      const corner = i >= channels && y > 0 ? rows[at - stride - channels]! : 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        const a = Math.abs(up - corner), b = Math.abs(left - corner), c = Math.abs(left + up - 2 * corner);
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      rows[at] = data[y * (stride + 1) + 1 + i]! + guess;
    }
    for (let x = 0; x < width; x++) {
      const from = y * stride + x * channels, to = (y * width + x) * 4;
      const grey = channels < 3;
      rgba[to] = rows[from]!;
      rgba[to + 1] = rows[grey ? from : from + 1]!;
      rgba[to + 2] = rows[grey ? from : from + 2]!;
      rgba[to + 3] = channels === 4 ? rows[from + 3]! : channels === 2 ? rows[from + 1]! : 255;
    }
  }
  return { width, height, rgba };
}

/** `bytes` as `w` x `h` pixels, scaled to cover the box and cut at its centre. */
export async function decodeCover(bytes: Uint8Array, w: number, h: number): Promise<Uint8Array> {
  const source = await new Bun.Image(bytes).metadata();
  const scale = Math.max(w / source.width, h / source.height);
  const width = Math.max(w, Math.round(source.width * scale)), height = Math.max(h, Math.round(source.height * scale));
  const scaled = decodePng(await new Bun.Image(bytes).resize(width, height, { fit: "fill" }).png().bytes());
  const left = (width - w) >> 1, top = (height - h) >> 1;
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) out.set(scaled.rgba.subarray(((top + y) * width + left) * 4, ((top + y) * width + left + w) * 4), y * w * 4);
  return out;
}

/** The alpha of a circle filling the square, with a one-pixel soft edge. */
export function cutCircle(rgba: Uint8Array, side: number): void {
  const r = side / 2;
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const edge = Math.max(0, Math.min(1, r - Math.hypot(x + 0.5 - r, y + 0.5 - r) + 0.5));
      rgba[(y * side + x) * 4 + 3] = Math.round(rgba[(y * side + x) * 4 + 3]! * edge);
    }
  }
}

/** The IMG entry: width, height, format (spec.ts TEX_FORMAT: RGBA8 0, BGR565
 *  1), IMG_FLAG_LINEAR, then the pixels. */
export function encodeEntry(rgba: Uint8Array, w: number, h: number, alpha: boolean): Uint8Array {
  const out = new Uint8Array(8 + w * h * (alpha ? 4 : 2));
  const view = new DataView(out.buffer);
  view.setUint16(0, w, true);
  view.setUint16(2, h, true);
  out[4] = alpha ? 0 : 1;
  out[5] = 2;
  if (alpha) out.set(rgba, 8);
  else for (let i = 0; i < w * h; i++) view.setUint16(8 + i * 2, ((rgba[i * 4 + 2]! >> 3) << 11) | ((rgba[i * 4 + 1]! >> 2) << 5) | (rgba[i * 4]! >> 3), true);
  return out;
}
