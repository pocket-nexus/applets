// SPDX-License-Identifier: GPL-3.0-or-later
// kit/lines.tsx — thousands of lines of code or diff in monospace, a
// fixed pool of three-node slots. A long line wraps to a following row.
import { createMemo, For, onMount, Show, untrack, type Accessor } from "solid-js";
import { jump } from "@pocketjs/framework/animation";
import { Text, View } from "@pocketjs/framework/components";
import type { NodeMirror } from "@pocketjs/framework/renderer";
import type { LayerContext, PageContent } from "../ui/nav.tsx";
import { createSlotPool, paintText, type SlotPool } from "../ui/slots.ts";
import { drawable } from "../ui/text.ts";
import { T } from "./theme.ts";

export type LineTone = "plain" | "add" | "del" | "hunk" | "file";
export interface SourceLine {
  /** The number in the gutter; "" for none. */
  gutter: string;
  text: string;
  tone: LineTone;
}
interface LineRow {
  y: number;
  h: number;
  gutter: string;
  text: string;
  tone: LineTone;
}

const LINE_H = 17;
const CHAR_W = 7.2;
/** An ideograph, kana or hangul: one em of the 12 px face. */
const WIDE_W = 12;
const GUTTER_W = 38;
const OVERSCAN = 170;
const BG: Record<LineTone, string> = { plain: T.bg, add: T.addBg, del: T.delBg, hunk: T.hunkBg, file: T.surface };
const INK: Record<LineTone, string> = { plain: T.text, add: "#aff5b4", del: "#ffc0ba", hunk: T.accent, file: T.text };

function LineSlot(props: { pool: SlotPool<LineRow>; slot: number; width: number }) {
  let box!: NodeMirror;
  let gutter!: NodeMirror;
  let text!: NodeMirror;
  let y = -1;
  onMount(() => {
    props.pool.attach(props.slot, (next) => {
      if (!next) {
        if (y >= 0) jump(box, "opacity", 0);
        y = -1;
        return;
      }
      if (y < 0) jump(box, "opacity", 1);
      if (next.y !== y) jump(box, "translateY", (y = next.y));
      jump(box, "bgColor", BG[next.tone]);
      paintText(gutter, next.gutter);
      jump(text, "textColor", INK[next.tone]);
      paintText(text, next.text);
    });
  });
  return (
    <View ref={box} class="absolute left-0 top-0 opacity-0" style={{ width: props.width, height: LINE_H, bgColor: T.bg }}>
      <Text ref={gutter} class="absolute top-[1] text-xs font-mono text-right" style={{ insetL: 0, width: GUTTER_W - 8, textColor: T.faint }}>{" "}</Text>
      <Text ref={text} class="absolute top-[1] text-xs font-mono" style={{ insetL: GUTTER_W, textColor: T.text }}>{" "}</Text>
    </View>
  );
}

export interface LinesOptions {
  lines: Accessor<SourceLine[]>;
  layer: LayerContext;
  width: number;
  view: number;
}

/** The end of the row that starts at `at`: as many characters as fit `width`. */
function rowEnd(text: string, at: number, width: number): number {
  let end = at;
  let used = 0;
  while (end < text.length) {
    const cp = text.codePointAt(end)!;
    used += cp >= 0x2e80 ? WIDE_W : CHAR_W;
    if (used > width && end > at) break;
    end += cp > 0xffff ? 2 : 1;
  }
  return end;
}

export function linesContent(options: LinesOptions): PageContent {
  const room = options.width - GUTTER_W - 6;
  const rows = createMemo(() => {
    const out: LineRow[] = [];
    let y = 0;
    for (const line of options.lines()) {
      const text = drawable(line.text.replace(/\t/g, "  "), true);
      let at = 0;
      do {
        const end = rowEnd(text, at, room);
        out.push({ y, h: LINE_H, gutter: at === 0 ? line.gutter : "", text: text.slice(at, end), tone: line.tone });
        y += LINE_H;
        at = end;
      } while (at < text.length);
    }
    return out;
  });
  const slots = () => {
    const pool = createSlotPool<LineRow>(rows, options.layer.offset, { view: options.view, overscan: OVERSCAN, minRowH: LINE_H });
    return <For each={pool.slots}>{(slot) => <LineSlot pool={pool} slot={slot} width={options.width} />}</For>;
  };
  return {
    view: () => <Show when={options.layer.near()}>{untrack(slots)}</Show>,
    height: () => rows().length * LINE_H + 16,
    focusOrder: () => [],
    targets: () => [],
    span: () => null,
    activate: () => undefined,
  };
}
