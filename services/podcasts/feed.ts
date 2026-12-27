// SPDX-License-Identifier: GPL-3.0-or-later
// services/podcasts/feed.ts — an RSS feed as the shows and episodes the applet
// lists.

export interface Episode {
  guid: string;
  title: string;
  /** Milliseconds since the epoch; 0 when the feed gives no date. */
  published: number;
  /** Seconds; 0 when the feed gives no duration. */
  durationS: number;
  audioUrl: string;
  /** Plain text, at most DESCRIPTION_CHARS. */
  description: string;
}

export interface Feed {
  title: string;
  author: string;
  artwork: string;
  episodes: Episode[];
}

export const EPISODES = 60;
const DESCRIPTION_CHARS = 1000;

export const isHttp = (url: string): boolean => /^https?:\/\/[^\s/]+/.test(url) && url.length <= 2048;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", hellip: "…", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };

/** Character and entity references as their characters. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ref: string) => {
    if (ref[0] === "#") {
      const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[ref.toLowerCase()] ?? whole;
  });
}

/** An element's character data: CDATA sections unwrapped, references decoded. */
function text(raw: string): string {
  const unwrapped = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, inner: string) => inner);
  return decodeEntities(unwrapped).trim();
}

const escapeRe = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The first `<name>` element's content in `xml`, or "" (no nesting of the
 *  same name is read: a feed's elements are flat). */
function element(xml: string, name: string): string {
  const match = new RegExp(`<${escapeRe(name)}(?:\\s[^>]*)?>([\\s\\S]*?)</${escapeRe(name)}\\s*>`, "i").exec(xml);
  return match ? text(match[1]!) : "";
}

/** The first `<name>` element's `attribute`, or "". */
function attribute(xml: string, name: string, attributeName: string): string {
  const open = new RegExp(`<${escapeRe(name)}(\\s[^>]*)?/?>`, "i").exec(xml);
  if (!open?.[1]) return "";
  const value = new RegExp(`(?:^|\\s)${escapeRe(attributeName)}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(open[1]);
  return value ? decodeEntities(value[1] ?? value[2] ?? "").trim() : "";
}

/** Every `<item>` block of the feed, in document order. */
function items(xml: string): string[] {
  const out: string[] = [];
  const re = /<item(?:\s[^>]*)?>([\s\S]*?)<\/item\s*>/gi;
  for (let match = re.exec(xml); match; match = re.exec(xml)) out.push(match[1]!);
  return out;
}

/** HTML show notes as plain text of at most `limit` characters: a block
 *  element starts a line, an inline one leaves no mark. */
export function plainText(html: string, limit = DESCRIPTION_CHARS): string {
  const stripped = html
    .replace(/<\s*\/?\s*(br|p|div|li|ul|ol|h[1-6]|tr|blockquote)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  const flat = decodeEntities(stripped).replace(/[ \t\r\f\v]+/g, " ").replace(/\s*\n\s*/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return flat.length > limit ? flat.slice(0, limit - 1).trimEnd() + "…" : flat;
}

/** A title or a name: one line of plain text of at most `limit` characters. */
const line = (value: string, limit: number) => plainText(value, limit).replace(/\s+/g, " ").trim();

/** "1:02:03", "62:03" or "3723" as seconds; 0 when unreadable. */
export function durationSeconds(value: string): number {
  const trimmed = value.trim();
  if (!trimmed) return 0;
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.round(Number(trimmed));
  const parts = trimmed.split(":").map((part) => Number(part));
  if (parts.some((part) => !Number.isFinite(part)) || parts.length > 3) return 0;
  return Math.round(parts.reduce((total, part) => total * 60 + part, 0));
}

const AUDIO_URL = /\.(mp3|m4a|aac|ogg|opus|wav|flac)(\?|$)/i;

export function parseFeed(xml: string): Feed {
  // The channel's own elements come before its items.
  const firstItem = xml.search(/<item(?:\s|>)/i);
  const channel = firstItem >= 0 ? xml.slice(0, firstItem) : xml;
  const artwork = attribute(channel, "itunes:image", "href") || element(element(channel, "image"), "url");
  const episodes: Episode[] = [];
  for (const item of items(xml)) {
    const audioUrl = attribute(item, "enclosure", "url");
    const type = attribute(item, "enclosure", "type");
    if (!isHttp(audioUrl)) continue;
    if (type && !/^audio\//i.test(type) && !AUDIO_URL.test(audioUrl)) continue;
    const title = line(element(item, "title"), 200);
    if (!title) continue;
    const published = Date.parse(element(item, "pubDate")) || 0;
    const notes = element(item, "content:encoded") || element(item, "description") || element(item, "itunes:summary");
    episodes.push({
      guid: (element(item, "guid") || audioUrl).slice(0, 500),
      title,
      published,
      durationS: durationSeconds(element(item, "itunes:duration")),
      audioUrl,
      description: plainText(notes),
    });
  }
  // Newest first; a feed without dates keeps its order.
  episodes.sort((a, b) => b.published - a.published);
  return {
    title: line(element(channel, "title"), 200),
    author: line(element(channel, "itunes:author") || element(channel, "managingEditor"), 80),
    artwork: isHttp(artwork) ? artwork : "",
    episodes: episodes.slice(0, EPISODES),
  };
}
