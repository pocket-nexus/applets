// SPDX-License-Identifier: GPL-3.0-or-later
// test/tab5.ts — the surfaces larger than the 3DS's that the sims
// also run each program on: a 592x360 landscape surface and a 360x592
// portrait one (the Tab5 firmware presents 640x360). POCKET_TAB5_SHOTS=<dir>
// writes their PNGs, one logical pixel per pixel.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Console3ds } from "../vendor/pocket-shell/runtime/sim/console-3ds.ts";
import { encodePNG } from "../vendor/pocket-shell/vendor/pocketjs/tools/png.ts";

export const TAB5: [number, number] = [592, 360];
export const PORTRAIT: [number, number] = [360, 592];

/** A font pack as a device with a system font holds one (PocketJS
 *  docs/SYSTEM-FONT.md): PocketJS's test pack, whose glyphs are shapes, or
 *  the file POCKET_SYSTEM_FONT names, for screenshots with real ones. */
export const systemFont = (): Uint8Array =>
  new Uint8Array(readFileSync(process.env.POCKET_SYSTEM_FONT ?? join(import.meta.dir, "../vendor/pocket-shell/vendor/pocketjs/engine/core/tests/data/system-font.pack")));

const SHOTS = process.env.POCKET_TAB5_SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

export function tab5Shot(console3ds: Console3ds, name: string): void {
  if (!SHOTS) return;
  const { width, height, rgba } = console3ds.world.pixels("auxiliary");
  writeFileSync(join(SHOTS, `${name}.png`), encodePNG(rgba, width, height));
}
