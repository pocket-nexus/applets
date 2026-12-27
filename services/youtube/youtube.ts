// SPDX-License-Identifier: GPL-3.0-or-later
// services/youtube/youtube.ts — YouTube for a device, with yt-dlp and ffmpeg on
// the computer.
//
//   GET /feed?topic=tech|music|gaming|news   {items: Video[]}
//   GET /search?q=<text>                     {items: Video[]}
//   GET /play?id=<id>&codec=h264|pal8|rgb565&at=<s>
//         {source, codec, fps, frameW, frameH, durationS, position, title}
//   GET /stop                                {stopped}
//
// `source` is where the device's media player reads the video (media.ts), with
// 22,050 Hz stereo IMA ADPCM. H.264 is the 512x256 baseline stream a New 3DS
// decodes in hardware, rgb565 whole pictures for a host that uploads a texture a
// frame. PAL8 is 240x136 at 12 pictures a second on a fixed 252-colour cube with
// an ordered dither, each packet carrying the pixels that changed: about 75 KB/s,
// which any device expands in software.
//
// A PAL8 stream more than half a second behind real time skips pictures, at most
// three in a row, so its sound keeps up on a slow link; the encoder keeps what
// the player has, so a skip leaves nothing wrong. Two seconds behind is a player
// that stopped to buffer, and the clock is set to the stream again.
//
// YouTube has no trending page that works without signing in, so a topic is a
// search. A list and a video's addresses are kept for ten minutes.
import { createPal8Encoder, createStreams, findProgram, lastWords, MEDIA, mediaHeader, pieces, soundPackets, type MediaCodec, type MediaPacket } from "./media.ts";
import { proxyUrl } from "./proxy.ts";

export interface Video {
  id: string;
  title: string;
  channel: string;
  /** Seconds; 0 for a live stream or when unknown. */
  duration: number;
  views: number;
}

interface Playable extends Video {
  videoUrl: string;
  /** The same URL for a file with both. */
  audioUrl: string;
  width: number;
  height: number;
}

const RESULTS = 20;
const CACHE_MS = 10 * 60_000;
/** Lists and videos kept. */
const KEPT = 200;
const RESOLVE_ATTEMPTS = 4;
const CHECK_TIMEOUT_MS = 10_000;
const LIST_TIMEOUT_MS = 55_000;
/** Under the 90 s the applet gives /play. */
const RESOLVE_TIMEOUT_MS = 80_000;
const VIDEO_ID = /^[\w-]{11}$/;
const TOPICS: Record<string, string> = {
  tech: `ytsearch${RESULTS}:technology`,
  music: `ytsearch${RESULTS}:music video`,
  gaming: `ytsearch${RESULTS}:gaming`,
  // the results page, newest first
  news: "https://www.youtube.com/results?search_query=news&sp=CAI%253D",
};
const FPS: Record<MediaCodec, number> = { h264: 30, pal8: 12, rgb565: 24 };
export const PAL8 = { width: 240, height: 136, maxSkips: 3, skipBehindMs: 500, resetBehindMs: 2000 } as const;
/** Pictures and sound read ahead of the player: a few pictures, 1.5 s of sound. */
const VIDEO_AHEAD = 4;
const AUDIO_AHEAD = 32;

const refuse = (status: number, error: string) => Response.json({ error }, { status });

// ---- yt-dlp ----------------------------------------------------------------------

/** What yt-dlp prints for `args`; it runs YouTube's player code on this Bun. */
async function ytDlp(args: string[], signal: AbortSignal, timeout: number): Promise<string> {
  const program = findProgram("yt-dlp");
  if (!program) throw new Error("YouTube needs yt-dlp and ffmpeg, and this computer has no yt-dlp.");
  const proxy = proxyUrl();
  const child = Bun.spawn([program, "--ignore-config", "--no-warnings", "--js-runtimes", `bun:${process.execPath}`, ...(proxy ? ["--proxy", proxy] : []), ...args], { stdout: "pipe", stderr: "pipe", timeout });
  const stop = () => child.kill();
  signal.addEventListener("abort", stop, { once: true });
  try {
    const [printed, failure, code] = await Promise.all([new Response(child.stdout).text(), lastWords(child.stderr), child.exited]);
    if (code !== 0) throw new Error(`yt-dlp failed: ${failure || `exit ${code}`}`);
    return printed;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

function toVideo(info: Record<string, unknown>): Video | null {
  const { id, title, duration, view_count: views } = info;
  if (typeof id !== "string" || !VIDEO_ID.test(id) || typeof title !== "string" || !title) return null;
  const channel = [info.channel, info.uploader].find((name): name is string => typeof name === "string" && name !== "") ?? "";
  return { id, title: title.slice(0, 200), channel: channel.slice(0, 80), duration: typeof duration === "number" ? Math.round(duration) : 0, views: typeof views === "number" ? views : 0 };
}

/** `source`: a ytsearchN: query or a results page's URL. */
async function list(source: string, signal: AbortSignal): Promise<Video[]> {
  const printed = await ytDlp(["--dump-json", "--flat-playlist", "--playlist-end", String(RESULTS), source], signal, LIST_TIMEOUT_MS);
  return printed
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => toVideo(JSON.parse(line) as Record<string, unknown>))
    .filter((video) => video !== null);
}

async function resolve(id: string, signal: AbortSignal): Promise<Playable> {
  const printed = await ytDlp(
    ["--no-playlist", "--skip-download",
      // H.264 at 360p first: every codec's plane is at most 512x256, and AVC
      // costs the least to decode.
      "-f", "bv[height<=360][vcodec^=avc1]+ba/bv[height<=480]+ba/b[height<=480]/bv+ba/b",
      // the fields read here: the whole info JSON is 11 MB
      "--print", "%(.{id,title,channel,uploader,duration,view_count,url,vcodec,acodec,width,height})j",
      "--print", "%(requested_formats.:.{url,vcodec,acodec,width,height})j",
      `https://www.youtube.com/watch?v=${id}`],
    signal, RESOLVE_TIMEOUT_MS);
  const [first, second] = printed.split("\n").filter((line) => /^[{[]/.test(line));
  const info = JSON.parse(first ?? "{}") as Record<string, unknown>;
  // one file with both prints NA for requested_formats
  const formats = second ? (JSON.parse(second) as Record<string, unknown>[]) : [info];
  const video = formats.find((format) => typeof format.url === "string" && format.vcodec !== "none");
  const audio = formats.find((format) => typeof format.url === "string" && format.acodec !== "none");
  const base = toVideo(info);
  if (!video || !audio || !base) throw new Error("yt-dlp gave no video with sound");
  return { ...base, videoUrl: video.url as string, audioUrl: audio.url as string, width: Number(video.width) || 16, height: Number(video.height) || 9 };
}

/** Whether the video servers give out `url`. A refused address still gives out
 *  its first few bytes, so this asks for a range like the ones ffmpeg reads. */
async function answers(url: string, signal: AbortSignal): Promise<boolean> {
  const proxy = proxyUrl();
  const answer = await fetch(url, { headers: { range: "bytes=0-1048575" }, signal: AbortSignal.any([signal, AbortSignal.timeout(CHECK_TIMEOUT_MS)]), ...(proxy ? { proxy } : {}) });
  await answer.body?.cancel();
  return answer.ok;
}

/** What `look` finds, once the video servers give it out. Now and then YouTube
 *  hands out an address they refuse for as long as it is valid; the next one
 *  it hands out works. */
export async function served<T extends { videoUrl: string; audioUrl: string }>(look: () => Promise<T>, check: (url: string) => Promise<boolean>): Promise<T> {
  for (let attempt = 0; attempt < RESOLVE_ATTEMPTS; attempt++) {
    const found = await look();
    if ((await Promise.all([check(found.videoUrl), check(found.audioUrl)])).every(Boolean)) return found;
  }
  throw new Error("YouTube's video servers refused this video");
}

// ---- pictures --------------------------------------------------------------------

/** A source's size in the 512x256 plane, which the applet stretches to 16:9. */
export function planeFit(width: number, height: number): { w: number; h: number } {
  const ratio = width / height / (16 / 9);
  return { w: Math.max(2, Math.floor((MEDIA.width * Math.min(1, ratio)) / 2) * 2), h: Math.max(2, Math.floor((MEDIA.height * Math.min(1, 1 / ratio)) / 2) * 2) };
}

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16 - 0.5);

/** RGB24 rows as indices into the PAL8 cube with a 4x4 ordered dither: a still
 *  pixel dithers the same way in every picture. */
export function quantize(rgb: Uint8Array, width: number, height: number): Uint8Array {
  const level = (value: number, steps: number, dither: number) => Math.max(0, Math.min(steps, Math.round((value * steps) / 255 + dither)));
  const out = new Uint8Array(width * height);
  for (let i = 0; i < out.length; i++) {
    const dither = BAYER[(Math.floor(i / width) & 3) * 4 + ((i % width) & 3)]!;
    out[i] = level(rgb[i * 3]!, 5, dither) * 42 + level(rgb[i * 3 + 1]!, 6, dither) * 6 + level(rgb[i * 3 + 2]!, 5, dither);
  }
  return out;
}

/** PAL8 packets of RGB24 pictures, skipping some while the stream is behind
 *  the clock (the top comment). */
export async function* pal8Packets(pictures: AsyncIterable<Uint8Array>, originMs: number, now: () => number = Date.now): AsyncGenerator<MediaPacket> {
  const encode = createPal8Encoder(PAL8.width, PAL8.height);
  let count = 0, started = -1, skips = 0;
  for await (const rgb of pictures) {
    const ptsMs = originMs + Math.round((count++ * 1000) / FPS.pal8);
    const at = now();
    if (started < 0) started = at;
    const behind = at - started - (ptsMs - originMs);
    if (behind > PAL8.resetBehindMs) started = at - (ptsMs - originMs);
    else if (behind > PAL8.skipBehindMs && skips < PAL8.maxSkips) {
      skips++;
      continue;
    }
    skips = 0;
    yield { kind: 1, ptsMs, data: encode(quantize(rgb, PAL8.width, PAL8.height)) };
  }
}

/** H.264 in Annex B as one access unit a piece, split at the delimiters. */
export async function* accessUnits(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  let buffer = Buffer.alloc(0), scan = 0, open = false;
  for await (const chunk of chunks) {
    buffer = Buffer.concat([buffer, chunk]);
    for (; scan + 4 < buffer.length; scan++) {
      if (buffer[scan] || buffer[scan + 1]) continue;
      const prefix = buffer[scan + 2] === 1 ? 3 : buffer[scan + 2] === 0 && buffer[scan + 3] === 1 ? 4 : 0;
      // NAL type 9: an access unit delimiter
      if (!prefix || (buffer[scan + prefix]! & 31) !== 9) continue;
      if (open) {
        if (scan > MEDIA.packetBytes) throw new Error("a picture is larger than the decoder's packet");
        yield buffer.subarray(0, scan);
        buffer = buffer.subarray(scan);
        scan = 0;
      }
      open = true;
      scan += prefix;
    }
    if (buffer.length > MEDIA.packetBytes * 2) throw new Error("no access unit delimiter within bounds");
  }
  if (buffer.length) yield buffer;
}

/** Whole rgb565 planes, each behind its size. */
async function* planes(pictures: AsyncIterable<Uint8Array>, originMs: number): AsyncGenerator<MediaPacket> {
  let count = 0;
  for await (const pixels of pictures) {
    const data = new Uint8Array(8 + pixels.length);
    const view = new DataView(data.buffer);
    view.setUint16(0, MEDIA.width, true);
    view.setUint16(2, MEDIA.height, true);
    data.set(pixels, 8);
    yield { kind: 1, ptsMs: originMs + Math.round((count++ * 1000) / FPS.rgb565), data };
  }
}

async function* units(pieces: AsyncIterable<Uint8Array>, originMs: number): AsyncGenerator<MediaPacket> {
  let count = 0;
  for await (const data of accessUnits(pieces)) yield { kind: 1, ptsMs: originMs + Math.round((count++ * 1000) / FPS.h264), data };
}

// ---- one stream ------------------------------------------------------------------

/** A packet stream read ahead by up to `ahead` packets: one ffmpeg writes both
 *  pipes, and a pipe nobody reads blocks it. */
export function lookahead<T>(source: AsyncGenerator<T>, ahead: number) {
  const items: T[] = [];
  let done = false, stopped = false;
  let error: unknown;
  let arrived: (() => void) | undefined;
  let room: (() => void) | undefined;
  const pump = (async () => {
    try {
      for await (const item of source) {
        items.push(item);
        arrived?.();
        while (items.length >= ahead && !stopped) await new Promise<void>((resolve) => (room = resolve));
        if (stopped) break;
      }
    } catch (cause) {
      error = cause;
    }
    done = true;
    arrived?.();
  })();
  return {
    pump,
    head: (): T | undefined => items[0],
    take(): T {
      const item = items.shift()!;
      room?.();
      return item;
    },
    full: () => items.length >= ahead,
    done: () => done && items.length === 0,
    /** The source's failure, once its packets are taken. */
    failure: () => (done && items.length === 0 ? error : undefined),
    /** Resolves when a packet arrives or the source ends. */
    changed: () => new Promise<void>((resolve) => (arrived = resolve)),
    stop() {
      stopped = true;
      room?.();
    },
  };
}

type Ahead = ReturnType<typeof lookahead<MediaPacket>>;

/** Pictures and sound in timestamp order. A side with nothing read yet holds the
 *  other back until the other's lookahead is full: then the full side goes
 *  first, because ffmpeg may be blocked on that pipe. */
export async function* mergeByTime(video: Ahead, audio: Ahead, signal: AbortSignal): AsyncGenerator<MediaPacket> {
  while (!signal.aborted) {
    const failure = video.failure() ?? audio.failure();
    if (failure) throw failure;
    const v = video.head(), a = audio.head();
    if (v && a) yield v.ptsMs <= a.ptsMs ? video.take() : audio.take();
    else if (v && (audio.done() || video.full())) yield video.take();
    else if (a && (video.done() || audio.full())) yield audio.take();
    else if (video.done() && audio.done()) return;
    else await Promise.race([video.changed(), audio.changed()]);
  }
}

/** ffmpeg 8's ranged HTTP requests; ffmpeg 7 refuses the options. */
const ranged = new Map<string, Promise<boolean>>();
function hasRanges(ffmpeg: string): Promise<boolean> {
  let known = ranged.get(ffmpeg);
  if (!known) {
    known = new Response(Bun.spawn([ffmpeg, "-hide_banner", "-h", "protocol=http"], { stdout: "pipe", stderr: "ignore" }).stdout).text().then((help) => help.includes("-request_size"));
    ranged.set(ffmpeg, known);
  }
  return known;
}

/** One ffmpeg for the picture (fd 3) and the sound (fd 4), as packets in
 *  timestamp order. */
async function* videoPackets(ffmpeg: string, video: Playable, codec: MediaCodec, seconds: number, signal: AbortSignal): AsyncGenerator<MediaPacket> {
  const ranges = await hasRanges(ffmpeg);
  if (signal.aborted) return;
  const originMs = seconds * 1000;
  const proxy = proxyUrl();
  const input = (url: string) => [
    ...(proxy ? ["-http_proxy", proxy] : []), "-rw_timeout", "10000000",
    // googlevideo holds one open-ended GET to a fraction of real time; 1 MB
    // ranges come at full speed
    ...(ranges ? ["-request_size", "1048576", "-initial_request_size", "1048576"] : []),
    "-short_seek_size", "1048576", "-multiple_requests", "1",
    // a DASH format's parameters are in its first bytes
    "-probesize", "262144", "-analyzeduration", "500000",
    ...(seconds > 0 ? ["-ss", String(seconds)] : []), "-i", url,
  ];
  const fit = planeFit(video.width, video.height);
  const plane = (flags: string) => `fps=${FPS[codec]},scale=${fit.w}:${fit.h}:flags=${flags},pad=${MEDIA.width}:${MEDIA.height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`;
  const picture = {
    pal8: ["-vf", `fps=${FPS.pal8},scale=${PAL8.width}:${PAL8.height}:flags=area:force_original_aspect_ratio=decrease,pad=${PAL8.width}:${PAL8.height}:(ow-iw)/2:(oh-ih)/2:black`,
      "-f", "rawvideo", "-pix_fmt", "rgb24"],
    // bgr565le has red in the low five bits, as the player's texture
    rgb565: ["-vf", plane("area"), "-f", "rawvideo", "-pix_fmt", "bgr565le"],
    // the 3DS's decoder takes one slice a picture, and zerolatency alone cuts
    // it into several
    h264: ["-vf", plane("lanczos"), "-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency", "-threads:v", "1", "-profile:v", "baseline", "-level:v", "3.0",
      "-pix_fmt", "yuv420p", "-b:v", "650000", "-maxrate", "750000", "-bufsize", "750000", "-g", "30", "-keyint_min", "30", "-bf", "0",
      "-x264-params", "aud=1:repeat-headers=1:scenecut=0:slices=1:sliced-threads=0", "-f", "h264"],
  }[codec];
  const both = video.audioUrl === video.videoUrl;
  const child = Bun.spawn(
    [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-xerror", ...input(video.videoUrl), ...(both ? [] : input(video.audioUrl)),
      "-map", "0:v:0", ...picture, "pipe:3",
      "-map", `${both ? 0 : 1}:a:0`, "-ac", String(MEDIA.channels), "-ar", String(MEDIA.sampleRate), "-f", "s16le", "pipe:4"],
    { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] },
  );
  const stop = () => child.kill();
  signal.addEventListener("abort", stop, { once: true });
  const failure = lastWords(child.stderr as ReadableStream<Uint8Array>);
  /** `source`, or ffmpeg's failure when it gave nothing or ended with one. */
  async function* checked(source: AsyncGenerator<MediaPacket>): AsyncGenerator<MediaPacket> {
    let any = false;
    for await (const packet of source) {
      any = true;
      yield packet;
    }
    if (((await child.exited) || !any) && !signal.aborted) throw new Error(`ffmpeg could not play the video: ${await failure}`);
  }
  const fd = child.stdio[3] as number;
  const pictures = {
    pal8: () => pal8Packets(pieces(fd, PAL8.width * PAL8.height * 3), originMs),
    rgb565: () => planes(pieces(fd, MEDIA.width * MEDIA.height * 2), originMs),
    h264: () => units(pieces(fd, 64 * 1024, false), originMs),
  }[codec]();
  const v = lookahead(checked(pictures), VIDEO_AHEAD);
  const a = lookahead(checked(soundPackets(child.stdio[4] as number, originMs)), AUDIO_AHEAD);
  try {
    yield* mergeByTime(v, a, signal);
  } finally {
    stop();
    signal.removeEventListener("abort", stop);
    v.stop();
    a.stop();
    await Promise.allSettled([child.exited, v.pump, a.pump]);
  }
}

// ---- the service -----------------------------------------------------------------

/** A lookup whose answers are kept for CACHE_MS, or until `forget`. */
function kept<T>(look: (key: string, signal: AbortSignal) => Promise<T>) {
  const found = new Map<string, { at: number; value: T }>();
  const get = async (key: string, signal: AbortSignal): Promise<T> => {
    const known = found.get(key);
    if (known && Date.now() - known.at < CACHE_MS) return known.value;
    const value = await look(key, signal);
    if (found.size >= KEPT) found.clear();
    found.set(key, { at: Date.now(), value });
    return value;
  };
  return Object.assign(get, { forget: (key: string) => void found.delete(key) });
}

/** `mediaHost`: the address the device's player reaches this computer at, when
 *  it is not the one on the owner's network. */
export function createYoutube(context: { log(line: string): void; mediaHost?: string }) {
  const streams = createStreams({ log: context.log, host: context.mediaHost });
  const lists = kept(list);
  const videos = kept((id, signal) => served(() => resolve(id, signal), (url) => answers(url, signal)));
  /** The video's packets. One that fails is resolved again at the next play. */
  async function* packets(ffmpeg: string, id: string, video: Playable, codec: MediaCodec, at: number, signal: AbortSignal) {
    try {
      yield* videoPackets(ffmpeg, video, codec, at, signal);
    } catch (error) {
      videos.forget(id);
      throw error;
    }
  }

  const answer = async (request: Request): Promise<Response> => {
    const { pathname, searchParams: query } = new URL(request.url);
    switch (pathname) {
      case "/feed": {
        const source = TOPICS[query.get("topic") ?? "tech"];
        if (!source) return refuse(400, "unknown topic");
        return Response.json({ items: await lists(source, request.signal) });
      }
      case "/search": {
        const q = (query.get("q") ?? "").trim().toLowerCase();
        if (!q || q.length > 200) return refuse(400, "search needs words");
        return Response.json({ items: await lists(`ytsearch${RESULTS}:${q}`, request.signal) });
      }
      case "/play": {
        const id = query.get("id") ?? "";
        const asked = query.get("codec");
        const codec: MediaCodec = asked === "pal8" || asked === "rgb565" ? asked : "h264";
        if (!VIDEO_ID.test(id)) return refuse(400, "play needs a video id");
        const ffmpeg = findProgram("ffmpeg");
        if (!ffmpeg) return refuse(503, "YouTube needs yt-dlp and ffmpeg, and this computer has no ffmpeg.");
        const video = await videos(id, request.signal);
        const at = Math.max(0, Math.min(Math.floor(Number(query.get("at")) || 0), Math.max(0, video.duration - 1)));
        const source = await streams.publish(mediaHeader(at * 1000, video.duration * 1000, FPS[codec], codec), (signal) => packets(ffmpeg, id, video, codec, at, signal));
        const frame = codec === "pal8" ? PAL8 : MEDIA;
        return Response.json({ source, codec, fps: FPS[codec], frameW: frame.width, frameH: frame.height, durationS: video.duration, position: at, title: video.title });
      }
      case "/stop":
        return Response.json({ stopped: streams.stop() });
      default:
        return refuse(404, `no youtube endpoint ${pathname}`);
    }
  };
  return {
    fetch: (request: Request) => answer(request).catch((error: Error) => refuse(502, error.message)),
    stop: () => streams.close(),
  };
}
