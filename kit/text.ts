// SPDX-License-Identifier: GPL-3.0-or-later
// kit/text.ts — text from the network, fitted to its place. Whoever builds
// rows measures through here, so a page hands over strings as they came.
import { drawable, ellipsize, measure, wrap } from "../ui/text.ts";

/** `value` wrapped to `width` in `slot`, at most `maxLines` lines. */
export function fit(value: string, slot: number, width: number, maxLines = Infinity): string[] {
  const text = drawable(value);
  return maxLines === 1 ? [ellipsize(text.replace(/\n/g, " "), slot, width)] : wrap(text, slot, width, maxLines);
}

export const textWidth = (value: string, slot: number): number => measure(drawable(value), slot);
