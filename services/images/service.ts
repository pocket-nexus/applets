// SPDX-License-Identifier: GPL-3.0-or-later
// services/images/service.ts — a picture from the network for a device, whose
// applets have no image decoder.
//
//   pocket-hub service install github:pocket-nexus/applets/services/images
//
//   GET /fetch?url=<https url>&w=<pow2>&h=<pow2>[&alpha=1][&round=1]
//
// answers an IMG entry (PocketJS framework/compiler/pak.ts), the picture scaled
// to cover the box and cut at its centre: BGR565, or RGBA8 with `alpha`.
// `round` cuts a circle with a soft edge, for an avatar, and has alpha. Bun
// decodes the picture (JPEG, PNG, WebP, GIF), so the computer needs no other
// program. An entry is made once and kept in the service's folder, up to KEPT.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { serve, type ServiceFactory } from "@pocketjs/service";
import { cutCircle, decodeCover, encodeEntry } from "./picture.ts";
import { proxyUrl } from "./proxy.ts";

const SIDES = new Set([8, 16, 32, 64, 128, 256, 512]);
const FETCH_TIMEOUT_MS = 30_000;
const SOURCE_MAX = 8 * 1024 * 1024;
/** Entries on disk; a start with more deletes the oldest half. */
const KEPT = 4000;
/** Names this program, as OpenStreetMap's tile policy asks. */
const USER_AGENT = "pocket-applets/1.0 (+https://github.com/pocket-nexus/applets)";

const refuse = (status: number, error: string) => Response.json({ error }, { status });

const service: ServiceFactory = ({ data, log }) => {
  const dir = join(data, "pictures");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const kept = readdirSync(dir);
  if (kept.length > KEPT) {
    const byAge = kept.map((name) => ({ name, at: statSync(join(dir, name)).mtimeMs })).sort((a, b) => a.at - b.at);
    for (const { name } of byAge.slice(0, kept.length >> 1)) rmSync(join(dir, name), { force: true });
  }
  /** Pictures on their way: a second request for one waits on the first. */
  const coming = new Map<string, Promise<Uint8Array | Response>>();

  const make = async (url: string, w: number, h: number, round: boolean, alpha: boolean, file: string): Promise<Uint8Array | Response> => {
    const proxy = proxyUrl();
    const answer = await fetch(url, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), ...(proxy ? { proxy } : {}) });
    if (!answer.ok) return refuse(502, `the picture's server answered ${answer.status}`);
    if (Number(answer.headers.get("content-length") ?? 0) > SOURCE_MAX) return refuse(413, "that picture is too large");
    const bytes = await answer.bytes();
    if (bytes.length > SOURCE_MAX) return refuse(413, "that picture is too large");
    let rgba: Uint8Array;
    try {
      rgba = await decodeCover(bytes, w, h);
    } catch (error) {
      log(`cannot read the picture at ${new URL(url).host}: ${(error as Error).message}`);
      return refuse(415, "that picture cannot be read");
    }
    if (round) cutCircle(rgba, w);
    const entry = encodeEntry(rgba, w, h, round || alpha);
    // written whole: a reader never sees half a picture
    writeFileSync(`${file}.tmp`, entry);
    renameSync(`${file}.tmp`, file);
    return entry;
  };

  return {
    async fetch(request) {
      const { pathname, searchParams: query } = new URL(request.url);
      if (pathname !== "/fetch") return refuse(404, `no images endpoint ${pathname}`);
      const url = query.get("url") ?? "";
      const w = Number(query.get("w")), h = Number(query.get("h"));
      if (!URL.canParse(url) || !url.startsWith("https://")) return refuse(400, "fetch needs an https url");
      if (!SIDES.has(w) || !SIDES.has(h)) return refuse(400, "w and h are powers of two from 8 to 512");
      const round = query.get("round") === "1" && w === h;
      const alpha = query.get("alpha") === "1";
      const key = createHash("sha256").update(JSON.stringify([url, w, h, round, alpha])).digest("hex");
      const file = join(dir, `${key}.img`);
      let entry: Uint8Array | Response;
      if (existsSync(file)) entry = readFileSync(file);
      else {
        let pending = coming.get(key);
        if (!pending) {
          pending = make(url, w, h, round, alpha, file).catch((error: Error) => refuse(502, error.message)).finally(() => coming.delete(key));
          coming.set(key, pending);
        }
        entry = await pending;
      }
      if (entry instanceof Response) return entry.clone();
      return new Response(entry as Uint8Array<ArrayBuffer>, { headers: { "content-type": "application/x-pocket-img" } });
    },
  };
};

export default service;
if (import.meta.main) await serve(service);
