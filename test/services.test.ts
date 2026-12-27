// SPDX-License-Identifier: GPL-3.0-or-later
// test/services.test.ts — the services (services/) as Pocket Hub calls them:
// requests in, answers out, and their streams as a device's player reads them.
// What goes to the network is a stand-in on this computer. The media format is
// checked against Pocket Shell's reference of it (link/media-stream.ts), which
// the devices' decoders are tested with.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createDiscord } from "../services/discord/discord.ts";
import { decodeCover, encodeEntry } from "../services/images/picture.ts";
import { systemProxy } from "../services/images/proxy.ts";
import { parseFeed } from "../services/podcasts/feed.ts";
import * as media from "../services/podcasts/media.ts";
import { createPodcasts } from "../services/podcasts/podcasts.ts";
import { accessUnits, lookahead, mergeByTime, PAL8, pal8Packets, planeFit, quantize, served } from "../services/youtube/youtube.ts";
import * as reference from "../vendor/pocket-shell/link/media-stream.ts";
import { encodeMediaAudio } from "../vendor/pocket-shell/runtime/spec/media-adpcm.ts";
import { MEDIA } from "../vendor/pocket-shell/runtime/spec/media.ts";
import { encodeImageEntry } from "../vendor/pocket-shell/vendor/pocketjs/framework/compiler/pak.ts";
import { IMG_FLAG_LINEAR, TEX_FORMAT } from "../vendor/pocket-shell/vendor/pocketjs/contracts/spec/spec.ts";

const SERVICES = resolve(import.meta.dir, "../services");
const TMP = mkdtempSync(join(tmpdir(), "pocket-services-"));
const closing: (() => void)[] = [];
afterAll(() => {
  for (const close of closing) close();
  rmSync(TMP, { recursive: true, force: true });
});
const names = readdirSync(SERVICES, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);

/** Bytes that differ from place to place and are the same in every run. */
function noise(length: number, seed = 7): Uint8Array {
  let state = seed;
  return Uint8Array.from({ length }, () => (state = (state * 1103515245 + 12345) & 0x7fffffff) >> 16);
}
async function all<T>(source: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of source) out.push(item);
  return out;
}
async function* each<T>(items: T[]): AsyncGenerator<T> {
  yield* items;
}

describe("the packages", () => {
  test("each folder is a service Hub installs, under the name applets call it by", () => {
    expect(names.sort()).toEqual(["discord", "images", "podcasts", "youtube"]);
    for (const name of names) {
      const manifest = JSON.parse(readFileSync(join(SERVICES, name, "pocket.service.json"), "utf8"));
      expect(manifest).toMatchObject({ service: 1, id: `dev.pocket-nexus.${name}`, http: name, entry: "service.ts" });
      expect(existsSync(join(SERVICES, name, manifest.entry))).toBe(true);
    }
  });

  test("a folder is installed alone: it imports nothing outside itself, and shared files are equal", () => {
    const shared = new Map<string, string>();
    for (const name of names) {
      for (const file of readdirSync(join(SERVICES, name)).filter((file) => file.endsWith(".ts"))) {
        const text = readFileSync(join(SERVICES, name, file), "utf8");
        for (const [, from] of text.matchAll(/from "([^"]+)"/g)) expect([name, file, /^(node:|\.\/|@pocketjs\/service$)/.test(from!)]).toEqual([name, file, true]);
        if (file === "service.ts") continue;
        expect([name, file, text === (shared.get(file) ?? text)]).toEqual([name, file, true]);
        shared.set(file, text);
      }
    }
  });
});

describe("images", () => {
  test("a picture covers the box, cut at its centre", async () => {
    // 4 x 2: red, green, green, blue; the middle square is green
    const png = await pngOf(4, 2, (x) => (x === 0 ? [255, 0, 0] : x === 3 ? [0, 0, 255] : [0, 255, 0]));
    const rgba = await decodeCover(png, 8, 8);
    const at = (x: number, y: number) => [...rgba.subarray((y * 8 + x) * 4, (y * 8 + x) * 4 + 4)];
    expect(at(4, 4)).toEqual([0, 255, 0, 255]);
    expect(rgba.length).toBe(8 * 8 * 4);
  });

  test("an entry is the one PocketJS makes", () => {
    const rgba = noise(16 * 8 * 4);
    for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
    expect(encodeEntry(rgba, 16, 8, false)).toEqual(encodeImageEntry({ width: 16, height: 8, rgba }, TEX_FORMAT.BGR565, IMG_FLAG_LINEAR));
    const plain = encodeEntry(rgba, 16, 8, true);
    expect([plain[4], plain[5], plain.length]).toEqual([TEX_FORMAT.RGBA8, IMG_FLAG_LINEAR, 8 + rgba.length]);
  });

  test("the proxy macOS is set to", () => {
    expect(systemProxy("  HTTPSEnable : 1\n  HTTPSPort : 7897\n  HTTPSProxy : 127.0.0.1\n")).toBe("http://127.0.0.1:7897");
    expect(systemProxy("  HTTPEnable : 1\n  HTTPPort : 80\n  HTTPProxy : proxy.lan\n  HTTPSEnable : 0\n")).toBe("http://proxy.lan:80");
    expect(systemProxy("  FTPPassive : 1\n")).toBeUndefined();
  });
});

describe("the media format", () => {
  test("the header, the sound and the PAL8 pictures are the reference's", () => {
    expect(media.mediaHeader(5000, 60_000, 12, "pal8")).toEqual(reference.mediaHeader(5000, 60_000, 12, "pal8"));
    expect(media.mediaHeader(0, 0, 30, "h264")).toEqual(reference.mediaHeader(0, 0, 30, "h264"));
    const ours = media.createPal8Encoder(64, 32), theirs = reference.createPal8Encoder(64, 32);
    const picture = quantize(noise(64 * 32 * 3), 64, 32);
    expect(picture).toEqual(reference.quantizeCube(noise(64 * 32 * 3), 64, 32));
    expect(ours(picture)).toEqual(theirs.encode(picture));
    for (const k of [3, 4, 5, 9, 700, 2047]) picture[k]! ^= 1;
    expect(ours(picture)).toEqual(theirs.encode(picture));
    expect(ours(picture)).toEqual(theirs.encode(picture));
  });

  test("a pipe of PCM is the reference's packets", async () => {
    const pcm = noise(MEDIA.audioFrames * 4 * 2 + 400);
    writeFileSync(join(TMP, "pcm"), pcm);
    const child = Bun.spawn(["/bin/sh", "-c", 'cat "$0" >&3', join(TMP, "pcm")], { stdio: ["ignore", "ignore", "ignore", "pipe"] });
    const packets = await all(media.soundPackets(child.stdio[3] as unknown as number, 1000));
    const indices: [number, number] = [0, 0];
    expect(packets.map((packet) => packet.ptsMs)).toEqual([1000, 1046, 1093]);
    packets.forEach((packet, i) => expect(packet.data).toEqual(encodeMediaAudio(pcm.subarray(i * 4096, (i + 1) * 4096), indices)));
  });

  test("a ticket is good once, credits pace the packets, and a stop ends the producer", async () => {
    const streams = media.createStreams({ log: () => {}, host: "127.0.0.1" });
    closing.push(() => streams.close());
    let made = 0, ended = false;
    const source = await streams.publish(media.mediaHeader(0, 0, 24, "rgb565"), async function* () {
      try {
        for (;;) yield { kind: 2, ptsMs: made++, data: new Uint8Array(10) };
      } finally {
        ended = true;
      }
    });
    const player = await open(source);
    const packet = MEDIA.packetHeaderBytes + 10;
    await until(() => player.bytes() >= MEDIA.headerBytes + MEDIA.packetCredits * packet);
    await Bun.sleep(30);
    expect(player.bytes()).toBe(MEDIA.headerBytes + MEDIA.packetCredits * packet);
    player.socket.write(Buffer.from([1, 1]));
    await until(() => player.bytes() === MEDIA.headerBytes + (MEDIA.packetCredits + 2) * packet);
    const late = await open(source);
    await until(() => late.closed());
    expect(late.bytes()).toBe(0);
    expect(streams.stop()).toBe(true);
    await until(() => player.closed() && ended);
    expect(streams.stop()).toBe(false);
  });

  test("the address a device reaches this computer at", () => {
    const address = (value: string, more: object = {}) => ({ family: "IPv4", internal: false, address: value, netmask: "255.255.255.0", ...more }) as never;
    expect(media.lanAddress({ lo0: [address("127.0.0.1", { internal: true })], bridge100: [address("192.168.139.3")], utun8: [address("100.98.0.2", { netmask: "255.255.255.255" })], en0: [address("192.168.8.160")] })).toBe("192.168.8.160");
    expect(media.lanAddress({ docker0: [address("172.17.0.1")], wlan0: [address("10.0.0.7")] })).toBe("10.0.0.7");
    expect(() => media.lanAddress({})).toThrow("no network");
  });
});

describe("podcasts", () => {
  const FEED = `<?xml version="1.0"?><rss><channel><title>Lantern &amp; Hours</title><itunes:author>Ines</itunes:author><itunes:image href="https://art.example.org/a.jpg"/>
    <item><title>One</title><guid>g1</guid><pubDate>Mon, 02 Nov 2026 10:00:00 GMT</pubDate><itunes:duration>1:02:03</itunes:duration><enclosure url="https://cdn.example.org/1.mp3" type="audio/mpeg"/><description><![CDATA[<p>A &hellip;</p><p>B</p>]]></description></item>
    <item><title>Two</title><pubDate>Tue, 03 Nov 2026 10:00:00 GMT</pubDate><enclosure url="https://cdn.example.org/2.mp3" type="audio/mpeg"/></item>
    <item><title>A film</title><enclosure url="https://cdn.example.org/3.mp4" type="video/mp4"/></item></channel></rss>`;

  test("a feed's episodes, newest first", () => {
    const feed = parseFeed(FEED);
    expect([feed.title, feed.author, feed.artwork]).toEqual(["Lantern & Hours", "Ines", "https://art.example.org/a.jpg"]);
    expect(feed.episodes.map((episode) => [episode.title, episode.guid, episode.durationS])).toEqual([["Two", "https://cdn.example.org/2.mp3", 0], ["One", "g1", 3723]]);
    expect(feed.episodes[1]!.description).toBe("A …\nB");
  });

  test("requests out of shape are refused", async () => {
    const podcasts = createPodcasts({ log: () => {}, mediaHost: "127.0.0.1" });
    closing.push(podcasts.stop);
    const status = async (path: string) => (await podcasts.fetch(new Request(`http://companion.pocket${path}`))).status;
    expect(await Promise.all(["/search?q=", "/episodes?feed=file:///etc/passwd", "/play?url=x", "/elsewhere"].map(status))).toEqual([400, 400, 400, 404]);
    expect(await (await podcasts.fetch(new Request("http://companion.pocket/stop"))).json()).toEqual({ stopped: false });
  });
});

describe("youtube", () => {
  test("an address the video servers refuse is resolved again, a few times", async () => {
    let looked = 0;
    const look = async () => ({ videoUrl: `v${++looked}`, audioUrl: `a${looked}` });
    expect(await served(look, async (url) => url !== "v1" && url !== "a2")).toEqual({ videoUrl: "v3", audioUrl: "a3" });
    looked = 0;
    await expect(served(look, async () => false)).rejects.toThrow("refused this video");
    expect(looked).toBe(4);
  });

  test("a source's place in the plane", () => {
    expect(planeFit(1920, 1080)).toEqual({ w: 512, h: 256 });
    expect(planeFit(1080, 1920)).toEqual({ w: 162, h: 256 });
  });

  test("H.264 is split at its access unit delimiters, whatever the chunks", async () => {
    const unit = (n: number) => [0, 0, 0, 1, 9, 16, 0, 0, 1, 0x65, ...Array(n).fill(n)];
    const stream = Uint8Array.from([...unit(5), ...unit(9), ...unit(2)]);
    const chunks = Array.from({ length: Math.ceil(stream.length / 7) }, (_, i) => stream.subarray(i * 7, i * 7 + 7));
    expect((await all(accessUnits(each(chunks)))).map((bytes) => [...bytes])).toEqual([unit(5), unit(9), unit(2)]);
  });

  test("a stream behind the clock skips pictures, three in a row at most", async () => {
    const pictures = Array.from({ length: 12 }, () => new Uint8Array(PAL8.width * PAL8.height * 3));
    let ticks = 0;
    // each picture takes 300 ms where the stream has 83
    const packets = await all(pal8Packets(each(pictures), 0, () => ticks++ * 300));
    const kept = packets.map((packet) => Math.round((packet.ptsMs * 12) / 1000));
    expect(kept).toEqual([0, 1, 2, 6, 10, 11]);
  });

  test("pictures and sound leave in time order, and a full side does not wait for an empty one", async () => {
    const packet = (kind: number, ptsMs: number) => ({ kind, ptsMs, data: new Uint8Array() });
    const v = lookahead(each([0, 80, 160].map((at) => packet(1, at))), 2);
    const a = lookahead(each([0, 50, 100, 150, 200].map((at) => packet(2, at))), 2);
    const merged = await all(mergeByTime(v, a, new AbortController().signal));
    expect(merged.filter((p) => p.kind === 1).map((p) => p.ptsMs)).toEqual([0, 80, 160]);
    expect(merged.filter((p) => p.kind === 2).map((p) => p.ptsMs)).toEqual([0, 50, 100, 150, 200]);
    async function* silent() {
      await new Promise(() => {});
      yield packet(1, 0);
    }
    const only = mergeByTime(lookahead(silent(), 2), lookahead(each([packet(2, 0), packet(2, 50), packet(2, 100)]), 2), new AbortController().signal);
    expect((await only.next()).value).toEqual(packet(2, 0));
  });
});

describe("discord", () => {
  const user = { id: "9", username: "pocket", global_name: "Pocket", bot: true };
  const raw = (id: string, content: string) => ({ id, channel_id: "21", type: 0, author: { id: "31", username: "ada" }, content, timestamp: "2026-11-01T10:00:00Z" });

  function standIn() {
    const asked: string[] = [];
    const sockets: { send(data: string): unknown }[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request, server) {
        const { pathname, search } = new URL(request.url);
        if (pathname === "/gateway" && server.upgrade(request)) return undefined;
        asked.push(`${request.method} ${pathname}${search}`);
        if (request.headers.get("authorization") !== "Bot good") return Response.json({ message: "401: Unauthorized" }, { status: 401 });
        const answers: Record<string, unknown> = {
          "/users/@me": user,
          "/users/@me/guilds": [{ id: "11", name: "Lab", icon: "i1" }],
          "/guilds/11": { owner_id: "1", roles: [{ id: "11", name: "@everyone", permissions: String((1 << 10) | (1 << 16)) }] },
          "/guilds/11/members/9": { roles: [] },
          "/guilds/11/channels": [
            { id: "22", type: 0, name: "hidden", position: 0, permission_overwrites: [{ id: "11", type: 0, allow: "0", deny: String(1 << 10) }] },
            { id: "21", type: 0, name: "general", position: 1, parent_id: "20" },
            { id: "20", type: 4, name: "Chat", position: 0 },
          ],
          "/channels/21/messages": [raw("102", "hi <@31>"), raw("101", "first")],
          "/gateway/bot": { url: `ws://127.0.0.1:${server.port}/gateway` },
        };
        return pathname in answers ? Response.json(answers[pathname]) : Response.json({ message: "Unknown" }, { status: 404 });
      },
      websocket: {
        open(ws) {
          sockets.push(ws);
          ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 60_000 }, s: null, t: null }));
        },
        message(ws, data) {
          if (JSON.parse(String(data)).op === 2) ws.send(JSON.stringify({ op: 0, t: "READY", s: 1, d: { user, session_id: "s", resume_gateway_url: `ws://127.0.0.1:${server.port}/gateway` } }));
        },
      },
    });
    closing.push(() => void server.stop(true));
    return { api: `http://127.0.0.1:${server.port}`, asked, sockets };
  }

  test("the token is a file: none, a wrong one and a good one apply at the next request", async () => {
    const data = join(TMP, "discord");
    mkdirSync(data);
    const { api, asked, sockets } = standIn();
    const discord = createDiscord({ data, log: () => {}, api });
    closing.push(discord.stop);
    const ask = async (path: string, init?: RequestInit) => {
      const response = await discord.fetch(new Request(`http://companion.pocket${path}`, init));
      return { status: response.status, body: (await response.json()) as Record<string, any> };
    };
    const none = await ask("/guilds");
    expect([none.status, none.body.setup.endsWith("/discord/token")]).toEqual([409, true]);
    expect(asked).toEqual([]);
    writeFileSync(join(data, "token"), "bad\n");
    expect((await ask("/guilds")).status).toBe(409);
    writeFileSync(join(data, "token"), "Bot good\n");
    expect((await ask("/guilds")).body).toEqual({ guilds: [{ id: "11", name: "Lab", icon: "i1" }] });
    expect((await ask("/guilds/11/channels")).body.channels).toEqual([{ id: "21", name: "general", category: "Chat", topic: "" }]);
    const page = (await ask("/channels/21/messages")).body;
    expect(page.messages.map((message: { id: string; content: string }) => [message.id, message.content])).toEqual([["101", "first"], ["102", "hi @unknown"]]);

    // a held request answers when the gateway brings a message
    await until(() => sockets.length > 0);
    await until(async () => (await ask("/status")).body.gateway === true);
    const id = String(((BigInt(Date.now() + 60_000) - 1420070400000n) << 22n) + 1n);
    const held = ask(`/channels/21/messages?after=${BigInt(id) - 1n}&wait=5`);
    await Bun.sleep(50);
    sockets.at(-1)!.send(JSON.stringify({ op: 0, t: "MESSAGE_CREATE", s: 2, d: raw(id, "live") }));
    expect((await held).body.messages.map((message: { content: string }) => message.content)).toEqual(["live"]);

    // an id is digits: a path cannot leave its endpoint
    expect((await ask("/guilds/@me/channels")).status).toBe(400);
    expect((await ask("/channels/21/messages", { method: "POST", body: "{}" })).status).toBe(400);
    rmSync(join(data, "token"));
    expect((await ask("/status")).body.ready).toBe(false);
  });
});

async function pngOf(width: number, height: number, colour: (x: number, y: number) => [number, number, number]): Promise<Uint8Array> {
  const { encodePNG } = await import("../vendor/pocket-shell/vendor/pocketjs/tools/png.ts");
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) rgba.set([...colour(i % width, Math.floor(i / width)), 255], i * 4);
  return encodePNG(rgba, width, height);
}

async function until(done: () => boolean | Promise<boolean>): Promise<void> {
  for (const end = Date.now() + 5000; !(await done()); await Bun.sleep(5)) if (Date.now() > end) throw new Error("it did not happen within 5 s");
}

/** A device's player: the token out, bytes in. */
async function open(source: { host: string; port: number; token: string }) {
  let bytes = 0, closed = false;
  const socket = connect(source.port, source.host);
  socket.on("data", (chunk) => (bytes += chunk.length)).on("close", () => (closed = true)).on("error", () => {});
  socket.write(source.token);
  closing.push(() => socket.destroy());
  return { socket, bytes: () => bytes, closed: () => closed };
}
