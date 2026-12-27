// SPDX-License-Identifier: GPL-3.0-or-later
// services/podcasts/podcasts.ts — podcast search, feeds and playback for a
// device, with ffmpeg on the computer.
//
//   GET /search?q=<text>       {items: Show[]}: the iTunes Search API
//   GET /episodes?feed=<url>   the RSS feed as {title, author, artwork,
//                              episodes}, newest first, at most EPISODES
//   GET /play?url=<audio url>&at=<s>&duration=<s>[&codec=pal8]
//                              {source, position, durationS}
//   GET /stop                  {stopped}
//
// `source` is where the device's media player reads the episode (media.ts):
// 22,050 Hz stereo IMA ADPCM and no pictures. The header names the rgb565 codec
// at 24 frames a second, which a GPU host accepts, and no picture follows, so
// the applet draws the artwork. `codec=pal8` is for a player that takes H.264 or
// PAL8 (the 3DS, the Tab5): the 3DS's sound starts after the first picture and
// a stream without one fails 500 ms in, so one small black picture goes ahead.
import { isHttp, parseFeed, type Feed } from "./feed.ts";
import { createPal8Encoder, createStreams, findProgram, lastWords, MEDIA, mediaHeader, soundPackets, type MediaPacket } from "./media.ts";
import { proxyUrl } from "./proxy.ts";

export interface Show {
  id: string;
  title: string;
  author: string;
  feedUrl: string;
  artwork: string;
}

const RESULTS = 20;
const CACHE_MS = 10 * 60_000;
/** Searches and feeds kept. */
const KEPT = 100;
/** A feed is read up to this many bytes; an item cut at the end is dropped. */
const FEED_MAX_BYTES = 8 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 50_000;
const BLANK_SIDE = 16;
const SEARCH_URL = `https://itunes.apple.com/search?media=podcast&limit=${RESULTS}&term=`;
const USER_AGENT = "pocket-applets/1.0 (+https://github.com/pocket-nexus/applets)";

const refuse = (status: number, error: string) => Response.json({ error }, { status });

/** `url`'s text, read up to `maxBytes`. */
async function fetchText(url: string, signal: AbortSignal, maxBytes: number): Promise<string> {
  const proxy = proxyUrl();
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]),
    headers: { "user-agent": USER_AGENT, accept: "application/rss+xml, application/xml, text/xml, application/json, */*" },
    ...(proxy ? { proxy } : {}),
  });
  if (!response.ok) throw new Error(`the server answered ${response.status}`);
  const parts: Uint8Array[] = [];
  let total = 0;
  for await (const part of (response.body ?? []) as AsyncIterable<Uint8Array>) {
    parts.push(part);
    total += part.length;
    if (total >= maxBytes) break;
  }
  return new TextDecoder().decode(Buffer.concat(parts));
}

function toShow(entry: unknown): Show | null {
  const found = (entry ?? {}) as Record<string, unknown>;
  const { feedUrl, collectionName: title, artistName: author } = found;
  if (typeof feedUrl !== "string" || !isHttp(feedUrl) || typeof title !== "string" || !title) return null;
  const artwork = [found.artworkUrl600, found.artworkUrl100, found.artworkUrl60].find((url): url is string => typeof url === "string" && isHttp(url)) ?? "";
  return { id: String(found.collectionId ?? found.trackId ?? feedUrl), title: title.slice(0, 200), author: typeof author === "string" ? author.slice(0, 80) : "", feedUrl, artwork };
}

/** A lookup whose answers are kept for CACHE_MS. */
function kept<T>(look: (key: string, signal: AbortSignal) => Promise<T>) {
  const answers = new Map<string, { at: number; value: T }>();
  return async (key: string, signal: AbortSignal): Promise<T> => {
    const known = answers.get(key);
    if (known && Date.now() - known.at < CACHE_MS) return known.value;
    const value = await look(key, signal);
    if (answers.size >= KEPT) answers.clear();
    answers.set(key, { at: Date.now(), value });
    return value;
  };
}

/** Where an episode's address leads. A feed's address passes through the
 *  counters of several companies, and ffmpeg would follow them all again at
 *  every seek. */
async function audioFile(url: string, signal: AbortSignal): Promise<string> {
  const proxy = proxyUrl();
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]), headers: { "user-agent": USER_AGENT, range: "bytes=0-0" }, ...(proxy ? { proxy } : {}) });
  await response.body?.cancel();
  if (!response.ok) throw new Error(`the episode's server answered ${response.status}`);
  return response.url;
}

/** The options every ffmpeg and ffprobe that reads the network takes. */
function network(): string[] {
  const proxy = proxyUrl();
  return [...(proxy ? ["-http_proxy", proxy] : []), "-user_agent", USER_AGENT];
}

/** The episode's packets from `seconds` on: one ffmpeg decodes it to PCM on
 *  its fd 3. */
async function* episodePackets(ffmpeg: string, url: string, seconds: number, picture: boolean, signal: AbortSignal): AsyncGenerator<MediaPacket> {
  const originMs = seconds * 1000;
  if (picture) yield { kind: 1, ptsMs: originMs, data: createPal8Encoder(BLANK_SIDE, BLANK_SIDE)(new Uint8Array(BLANK_SIDE * BLANK_SIDE)) };
  if (signal.aborted) return;
  const child = Bun.spawn(
    [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", ...network(),
      "-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5",
      ...(seconds > 0 ? ["-ss", String(seconds)] : []), "-i", url,
      "-vn", "-ac", String(MEDIA.channels), "-ar", String(MEDIA.sampleRate), "-f", "s16le", "pipe:3"],
    { stdio: ["ignore", "ignore", "pipe", "pipe"] },
  );
  const stop = () => child.kill();
  signal.addEventListener("abort", stop, { once: true });
  const failure = lastWords(child.stderr as ReadableStream<Uint8Array>);
  let any = false;
  try {
    for await (const packet of soundPackets(child.stdio[3] as number, originMs)) {
      any = true;
      yield packet;
    }
    if (((await child.exited) || !any) && !signal.aborted) throw new Error(`ffmpeg could not play the episode: ${await failure}`);
  } finally {
    stop();
    signal.removeEventListener("abort", stop);
    await child.exited;
  }
}

/** The episode's length by its file, when the feed gave none; 0 when ffprobe
 *  is missing or the file does not say. */
async function probe(url: string, signal: AbortSignal): Promise<number> {
  const ffprobe = findProgram("ffprobe");
  if (!ffprobe) return 0;
  const child = Bun.spawn([ffprobe, "-v", "error", ...network(), "-show_entries", "format=duration", "-of", "csv=p=0", url], { stdout: "pipe", stderr: "ignore", timeout: 20_000 });
  signal.addEventListener("abort", () => child.kill(), { once: true });
  return Math.max(0, Math.floor(Number(await new Response(child.stdout).text()) || 0));
}

/** `mediaHost`: the address the device's player reaches this computer at, when
 *  it is not the one on the owner's network. */
export function createPodcasts(context: { log(line: string): void; mediaHost?: string }) {
  const streams = createStreams({ log: context.log, host: context.mediaHost });
  const feed = kept<Feed>(async (url, signal) => parseFeed(await fetchText(url, signal, FEED_MAX_BYTES)));
  const search = kept<Show[]>(async (q, signal) => {
    const { results } = JSON.parse(await fetchText(SEARCH_URL + encodeURIComponent(q), signal, FEED_MAX_BYTES)) as { results?: unknown[] };
    return (results ?? []).map(toShow).filter((show) => show !== null);
  });
  const files = kept(audioFile);
  const lengths = kept(probe);

  const answer = async (request: Request): Promise<Response> => {
    const { pathname, searchParams: query } = new URL(request.url);
    const seconds = (name: string) => Math.max(0, Math.floor(Number(query.get(name)) || 0));
    switch (pathname) {
      case "/search": {
        const q = (query.get("q") ?? "").trim().toLowerCase();
        if (!q || q.length > 200) return refuse(400, "search needs words");
        return Response.json({ items: await search(q, request.signal) });
      }
      case "/episodes": {
        const url = query.get("feed") ?? "";
        if (!isHttp(url)) return refuse(400, "episodes needs a feed url");
        return Response.json(await feed(url, request.signal));
      }
      case "/play": {
        const url = query.get("url") ?? "";
        if (!isHttp(url)) return refuse(400, "play needs an audio url");
        const ffmpeg = findProgram("ffmpeg");
        if (!ffmpeg) return refuse(503, "Podcasts play through ffmpeg, which this computer does not have.");
        const picture = query.get("codec") === "pal8";
        const file = await files(url, request.signal);
        const durationS = seconds("duration") || (await lengths(file, request.signal));
        const at = durationS ? Math.min(seconds("at"), durationS - 1) : seconds("at");
        const header = mediaHeader(at * 1000, durationS * 1000, picture ? 12 : 24, picture ? "pal8" : "rgb565");
        const source = await streams.publish(header, (signal) => episodePackets(ffmpeg, file, at, picture, signal));
        return Response.json({ source, position: at, durationS });
      }
      case "/stop":
        return Response.json({ stopped: streams.stop() });
      default:
        return refuse(404, `no podcasts endpoint ${pathname}`);
    }
  };
  return {
    fetch: (request: Request) => answer(request).catch((error: Error) => refuse(502, error.message)),
    stop: () => streams.close(),
  };
}
