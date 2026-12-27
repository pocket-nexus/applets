// SPDX-License-Identifier: GPL-3.0-or-later
// The network worker over a stand-in http node that frees a request's place a
// while after the request ended, as the Tab5 firmware does.
import { afterAll, expect, mock, test } from "bun:test";
import { Answer, decodeAnswer, decodeEnd, encodeRequest, Status, utf8 } from "./net-wire.ts";

const SLOTS = 2;
const FREED_AFTER_MS = 40;
const FactKind = { headers: 1, data: 2, error: 3, end: 4 } as const;

let held = 0;
let refused = 0;
let refuse: number | null = null;
const queue: Uint8Array[] = [];
let arrived: (() => void) | null = null;
const answers: Uint8Array[] = [];

mock.module("@pocketjs/framework/worker", () => ({
  settle: async () => ({ status: Status.ok }),
  sleep: (micros: number) => new Promise((resolve) => setTimeout(resolve, micros / 1000)),
}));
mock.module("@pocketjs/framework/io", () => ({
  FactKind,
  ResourceStatus: Status,
  io: {
    channel: (name: string) =>
      name === "response"
        ? { recordBytes: 1024, publish: (record: Uint8Array) => answers.push(record) > 0 }
        : {
            async *observe() {
              for (;;) {
                while (queue.length > 0) yield queue.shift()!;
                await new Promise<void>((resolve) => (arrived = resolve));
              }
            },
          },
    http: (name: string) => ({
      open() {
        const status = refuse ?? (held >= SLOTS ? Status.busy : 0);
        if (status < 0) {
          refused++;
          throw new Error(`Cannot open http node ${name}: ${status}`);
        }
        held++;
        let open = true;
        return {
          submit: () => 1,
          async *observe() {
            await new Promise((resolve) => setTimeout(resolve, 5));
            yield { kind: FactKind.headers, data: utf8('{"status":200}') };
            yield { kind: FactKind.end, status: Status.ok, data: new Uint8Array(0) };
          },
          close() {
            if (open) setTimeout(() => held--, FREED_AFTER_MS);
            open = false;
          },
        };
      },
    }),
  },
}));
afterAll(() => mock.restore());

const send = (id: number, timeoutMs: number) => {
  queue.push(encodeRequest(id, utf8(JSON.stringify({ url: "https://a.test/", timeoutMs }))));
  arrived?.();
};
const ends = () => new Map(answers.map(decodeAnswer).filter((answer) => answer.kind === Answer.end).map((answer) => [answer.id, decodeEnd(answer.payload)]));

test("a request that finds the node full waits for the ended one's place", async () => {
  // A copy of its own: another test's process may hold the module already, bound to its host.
  const worker = "./net-worker.ts?standin";
  await import(worker);
  for (let id = 1; id <= 5; id++) send(id, 5000);
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(refused).toBeGreaterThan(0);
  expect([...ends().entries()].sort(([a], [b]) => a - b)).toEqual([1, 2, 3, 4, 5].map((id) => [id, { status: Status.ok, failure: "" }]));
});

test("it gives up after its own timeout, and a request the node does not take fails at once", async () => {
  refuse = Status.busy;
  send(6, 60);
  await new Promise((resolve) => setTimeout(resolve, 160));
  expect(ends().get(6)).toEqual({ status: Status.busy, failure: "busy: the device had no room for the request" });
  refuse = Status.invalid;
  const before = refused;
  send(7, 5000);
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(refused).toBe(before + 1);
  expect(ends().get(7)!.failure).toBe("invalid_request: Cannot open http node http: -5");
});
