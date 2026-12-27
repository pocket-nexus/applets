// SPDX-License-Identifier: GPL-3.0-or-later
// spotify/text.ts — titles and names, which are often Japanese or Chinese,
// fitted to their place.
import { drawable, ellipsize, wrap } from "../ui/text.ts";

export interface Fitted {
  lines: string[];
  /** The font slot it was measured in. */
  slot: number;
}

/** `value` wrapped to `width` in `slot`, at most `maxLines` lines. */
export function fit(value: string, slot: number, width: number, maxLines = 1): Fitted {
  const text = drawable(value);
  return { lines: maxLines === 1 ? [ellipsize(text.replace(/\n/g, " "), slot, width)] : wrap(text, slot, width, maxLines), slot };
}
