// SPDX-License-Identifier: GPL-3.0-or-later
// Sound and pictures for a device's media player (Pocket Shell
// runtime/spec/media.ts, docs/MEDIA.md): ffmpeg's output as timed packets, and
// the TCP server the player reads them from.
//
// `publish` gives a stream a one-use ticket (host, port, token), which the
// applet hands to `media.open`. The player connects to this computer itself,
// so the stream does not pass through Hub: the device and the computer need to
// be on one network. The player's credits pace the producer.
//
// Each service here is installed as its own folder, so podcasts and youtube
// hold this file in copies; test/services.test.ts keeps them equal.
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, read } from "node:fs";
import { createServer, type Socket } from "node:net";
import { homedir, networkInterfaces } from "node:os";
import { join } from "node:path";

export const MEDIA = {
  magic: 0x564d4b50, version: 1, headerBytes: 32, packetHeaderBytes: 16,
  /** the largest H.264 packet, and the picture's plane */
  packetBytes: 128 * 1024, width: 512, height: 256,
  sampleRate: 22050, channels: 2, audioFrames: 1024,
  tokenChars: 64, packetCredits: 8,
} as const;
const CODEC = { h264: 1, pal8: 2, rgb565: 3 } as const;
export type MediaCodec = keyof typeof CODEC;
const KIND = { video: 1, audio: 2, end: 3, error: 4 } as const;

export interface MediaPacket {
  /** 1 a picture, 2 sound */
  kind: number;
  ptsMs: number;
  data: Uint8Array;
}

export interface MediaSource {
  host: string;
  port: number;
  token: string;
}

type Produce = (signal: AbortSignal) => AsyncIterable<MediaPacket>;

export function mediaHeader(originMs: number, durationMs: number, fps: number, codec: MediaCodec): Buffer {
  const out = Buffer.alloc(MEDIA.headerBytes);
  out.writeUInt32LE(MEDIA.magic, 0);
  out.writeUInt16LE(MEDIA.version, 4);
  out.writeUInt16LE(MEDIA.headerBytes, 6);
  out.writeUInt16LE(MEDIA.width, 8);
  out.writeUInt16LE(MEDIA.height, 10);
  out.writeUInt16LE(fps, 12);
  out.writeUInt16LE(CODEC[codec], 14);
  out.writeUInt32LE(MEDIA.sampleRate, 16);
  out.writeUInt16LE(MEDIA.channels, 20);
  out.writeUInt16LE(2, 22);
  out.writeUInt32LE(originMs, 24);
  out.writeUInt32LE(durationMs, 28);
  return out;
}

function encodePacket(packet: MediaPacket): Buffer {
  const out = Buffer.alloc(MEDIA.packetHeaderBytes + packet.data.length);
  out[0] = packet.kind;
  out.writeUInt32LE(packet.data.length, 4);
  out.writeUInt32LE(packet.ptsMs, 8);
  out.set(packet.data, MEDIA.packetHeaderBytes);
  return out;
}

// ---- the server ------------------------------------------------------------------

/** This computer's address on the owner's network: an interface's private IPv4
 *  address, Ethernet and Wi-Fi before the rest, and none of the networks a
 *  virtual machine or a VPN brings. */
export function lanAddress(interfaces = networkInterfaces()): string {
  const found: { rank: number; address: string }[] = [];
  for (const [name, addresses] of Object.entries(interfaces)) {
    if (/^(bridge|br-|docker|veth|virbr|vmnet|vbox|utun|tun|tap|tailscale|wg|zt|awdl|llw)/.test(name)) continue;
    for (const { family, internal, address, netmask } of addresses ?? []) {
      if (family !== "IPv4" || internal || netmask === "255.255.255.255") continue;
      const own = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address);
      found.push({ rank: (own ? 0 : 2) + (/^(en|eth|wl)/.test(name) ? 0 : 1), address });
    }
  }
  found.sort((a, b) => a.rank - b.rank);
  if (!found[0]) throw new Error("This computer has no network a device could reach it on.");
  return found[0].address;
}

async function write(socket: Socket, bytes: Uint8Array): Promise<void> {
  if (socket.destroyed) throw new Error("the player disconnected");
  if (socket.write(bytes)) return;
  await new Promise<void>((resolve, reject) => {
    const settle = (error?: Error) => {
      socket.off("drain", drain).off("close", gone).off("error", gone);
      if (error) reject(error);
      else resolve();
    };
    const drain = () => settle();
    const gone = () => settle(new Error("the player disconnected"));
    socket.once("drain", drain).once("close", gone).once("error", gone);
  });
}

/** One stream at a time: publishing another, or `stop`, ends the one that
 *  plays. `host` is the address the player reaches this computer at. */
export function createStreams(options: { log(line: string): void; host?: string }) {
  const TICKET_MS = 60_000;
  let ticket: { token: string; header: Buffer; produce: Produce; expires: number } | null = null;
  let playing: Socket | null = null;

  const serve = async (socket: Socket, header: Buffer, produce: Produce) => {
    const abort = new AbortController();
    // The player gives a credit back for each packet it has used, which also
    // bounds what waits in the socket.
    let credits: number = MEDIA.packetCredits;
    let wake: (() => void) | undefined;
    socket.on("data", (chunk: Buffer) => {
      credits += chunk.length;
      if (credits > MEDIA.packetCredits) socket.destroy();
      wake?.();
    });
    socket.once("close", () => {
      if (playing === socket) playing = null;
      abort.abort();
      wake?.();
    });
    try {
      await write(socket, header);
      for await (const packet of produce(abort.signal)) {
        while (credits <= 0 && !abort.signal.aborted) await new Promise<void>((resolve) => (wake = resolve));
        if (abort.signal.aborted) return;
        credits--;
        await write(socket, encodePacket(packet));
      }
      if (!abort.signal.aborted) socket.end(encodePacket({ kind: KIND.end, ptsMs: 0, data: new Uint8Array() }));
    } catch (error) {
      if (abort.signal.aborted || socket.destroyed) return;
      options.log(`the stream failed: ${(error as Error).message}`);
      socket.end(encodePacket({ kind: KIND.error, ptsMs: 0, data: new TextEncoder().encode("Media source failed") }));
    }
  };

  const server = createServer((socket) => {
    socket.setNoDelay(true).setTimeout(10_000, () => socket.destroy());
    socket.on("error", () => {});
    let offered = "";
    const greet = (chunk: Buffer) => {
      offered += chunk.toString("latin1");
      if (offered.length < MEDIA.tokenChars) return;
      socket.off("data", greet);
      const taken = ticket;
      if (!taken || offered !== taken.token || taken.expires < Date.now()) return void socket.destroy();
      ticket = null;
      playing = socket;
      socket.setTimeout(0);
      void serve(socket, taken.header, taken.produce);
    };
    socket.on("data", greet);
  });
  const listening = new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "0.0.0.0", () => resolve((server.address() as { port: number }).port));
  });
  listening.catch(() => {});

  const stop = (): boolean => {
    const any = ticket !== null || playing !== null;
    ticket = null;
    playing?.destroy();
    playing = null;
    return any;
  };
  return {
    async publish(header: Buffer, produce: Produce): Promise<MediaSource> {
      const port = await listening;
      const host = options.host ?? lanAddress();
      stop();
      const token = randomBytes(MEDIA.tokenChars / 2).toString("hex");
      ticket = { token, header, produce, expires: Date.now() + TICKET_MS };
      return { host, port, token };
    },
    stop,
    close() {
      stop();
      server.close();
    },
  };
}

// ---- ffmpeg ----------------------------------------------------------------------

/** A program on the PATH, or where Homebrew and the usual installers put it: a
 *  Hub started at login has a short PATH. */
export function findProgram(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const dirs = [...(env.PATH ?? "").split(":").filter(Boolean), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", join(homedir(), ".local", "bin")];
  return dirs.map((dir) => join(dir, name)).find((path) => existsSync(path)) ?? null;
}

/** A diagnostic without the (signed) URLs ffmpeg and yt-dlp print. */
export const scrub = (text: string): string => text.replace(/https?:\/\/\S+/g, "[url]").trim().slice(-300);

const readInto = (fd: number, buffer: Uint8Array) =>
  new Promise<number>((resolve, reject) => read(fd, buffer, 0, buffer.length, null, (error, n) => (error ? reject(error) : resolve(n))));

/** A subprocess's extra pipe as pieces of `size` bytes (the last one shorter),
 *  or as they come without `whole`, read only when the consumer asks: Bun buffers a piped stdout without bound,
 *  and reading the descriptor leaves ffmpeg blocked on a full pipe instead.
 *  Bun hands the parent's end over non-blocking, so an empty pipe is EAGAIN and
 *  a short wait. The descriptor is closed at the end. */
export async function* pieces(fd: number, size: number, whole = true): AsyncGenerator<Uint8Array> {
  let buffer = new Uint8Array(size);
  let filled = 0;
  try {
    for (;;) {
      let n: number;
      try {
        n = await readInto(fd, buffer.subarray(filled));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error;
        await Bun.sleep(5);
        continue;
      }
      if (n === 0) break;
      filled += n;
      if (whole && filled < size) continue;
      yield buffer.subarray(0, filled);
      buffer = new Uint8Array(size);
      filled = 0;
    }
    if (filled) yield buffer.subarray(0, filled);
  } finally {
    try {
      closeSync(fd);
    } catch {}
  }
}

/** The last of what a process says on its standard error, scrubbed. */
export async function lastWords(stream: ReadableStream<Uint8Array>): Promise<string> {
  let text = "";
  for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) text = (text + new TextDecoder().decode(chunk)).slice(-1000);
  return scrub(text);
}

// ---- sound -----------------------------------------------------------------------

const STEPS = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230,
  253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327,
  3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];
const STEP_CHANGE = [-1, -1, -1, -1, 2, 4, 6, 8];

/** Stereo s16 frames as one IMA ADPCM block: for each channel its first sample
 *  and step index, then a byte a frame, left in the low half. */
function encodeAdpcm(pcm: Uint8Array, indices: [number, number]): Uint8Array {
  const frames = pcm.length / 4;
  const samples = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const out = new Uint8Array(frames + 7);
  const header = new DataView(out.buffer);
  const last = [samples.getInt16(0, true), samples.getInt16(2, true)];
  for (const channel of [0, 1] as const) {
    header.setInt16(channel * 4, last[channel]!, true);
    out[channel * 4 + 2] = indices[channel];
  }
  for (let frame = 1; frame < frames; frame++) {
    for (const channel of [0, 1] as const) {
      const step = STEPS[indices[channel]]!;
      let left = samples.getInt16(frame * 4 + channel * 2, true) - last[channel]!;
      let code = left < 0 ? 8 : 0;
      let moved = step >> 3;
      left = Math.abs(left);
      for (let bit = 4, threshold = step; bit; bit >>= 1, threshold >>= 1) {
        if (left < threshold) continue;
        code |= bit;
        left -= threshold;
        moved += threshold;
      }
      last[channel] = Math.max(-32768, Math.min(32767, last[channel]! + (code & 8 ? -moved : moved)));
      indices[channel] = Math.max(0, Math.min(88, indices[channel] + STEP_CHANGE[code & 7]!));
      out[frame + 7]! |= code << (channel * 4);
    }
  }
  return out;
}

/** Sound packets of a pipe of s16le stereo at MEDIA.sampleRate. */
export async function* soundPackets(fd: number, originMs: number): AsyncGenerator<MediaPacket> {
  const indices: [number, number] = [0, 0];
  let frames = 0;
  for await (const block of pieces(fd, MEDIA.audioFrames * 4)) {
    const pcm = block.subarray(0, block.length - (block.length % 4));
    if (!pcm.length) return;
    yield { kind: KIND.audio, ptsMs: originMs + Math.round((frames * 1000) / MEDIA.sampleRate), data: encodeAdpcm(pcm, indices) };
    frames += pcm.length / 4;
  }
}

// ---- pictures --------------------------------------------------------------------

/** The palette of a PAL8 picture: a 6x7x6 RGB cube (252 colours), so a pixel
 *  that does not change keeps its index from picture to picture. */
const CUBE = Array.from({ length: 252 }, (_, i) => {
  const r = Math.floor(i / 42), g = Math.floor(i / 6) % 7, b = i % 6;
  return ((Math.round((r * 255) / 5) >> 3) << 11) | ((Math.round((g * 255) / 6) >> 2) << 5) | (Math.round((b * 255) / 5) >> 3);
});

/** PAL8 packets for one stream. The encoder keeps the picture the player has,
 *  and a packet carries the pixels that differ from it as runs (unchanged
 *  count, changed count, the changed indices), so a picture the producer skips
 *  leaves nothing out of step. */
export function createPal8Encoder(width: number, height: number) {
  const pixels = width * height;
  const sent = new Uint8Array(pixels);
  let first = true;
  const count = (out: number[], value: number) => {
    do {
      out.push((value & 127) | (value > 127 ? 128 : 0));
      value >>>= 7;
    } while (value);
  };
  return (indices: Uint8Array): Uint8Array => {
    const runs: number[] = [];
    for (let at = 0; at < pixels; ) {
      let start = at;
      while (start < pixels && indices[start] === sent[start]) start++;
      count(runs, start - at);
      if (start === pixels) {
        count(runs, 0);
        break;
      }
      // Up to three equal pixels stay in a changed run: a new pair of counts
      // costs more.
      let end = start + 1;
      for (let k = start + 1, equal = 0; k < pixels && equal <= 3; k++) {
        if (indices[k] === sent[k]) equal++;
        else {
          equal = 0;
          end = k + 1;
        }
      }
      count(runs, end - start);
      for (let k = start; k < end; k++) runs.push(indices[k]!);
      at = end;
    }
    sent.set(indices);
    const colours = first ? CUBE : [];
    first = false;
    const out = new Uint8Array(8 + colours.length * 2 + runs.length);
    const view = new DataView(out.buffer);
    view.setUint16(0, width, true);
    view.setUint16(2, height, true);
    view.setUint16(4, colours.length, true);
    colours.forEach((colour, k) => view.setUint16(8 + k * 2, colour, true));
    out.set(runs, 8 + colours.length * 2);
    return out;
  };
}
