// SPDX-License-Identifier: GPL-3.0-or-later
// The owner's HTTP proxy: what the environment names, else what macOS is set
// to. Hub hands a service its environment's proxy variables and not the
// system's settings, and a request that should go through a proxy fails
// without it.
//
// Each service here is installed as its own folder, so the services that go to
// the network hold this file in copies; test/services.test.ts keeps them equal.
import { spawnSync } from "node:child_process";

const KEEP_MS = 30_000;
let read: { at: number; url: string | undefined } | undefined;

/** `http://host:port`, or undefined to connect directly. */
export function proxyUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const named = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy;
  if (named) return named;
  if (process.platform !== "darwin") return undefined;
  if (!read || Date.now() - read.at > KEEP_MS) read = { at: Date.now(), url: systemProxy(spawnSync("scutil", ["--proxy"], { encoding: "utf8" }).stdout ?? "") };
  return read.url;
}

/** The HTTPS proxy, else the HTTP one, in what `scutil --proxy` prints. */
export function systemProxy(printed: string): string | undefined {
  const field = (key: string) => new RegExp(`\\b${key} : (\\S+)`).exec(printed)?.[1];
  for (const kind of ["HTTPS", "HTTP"]) {
    if (field(`${kind}Enable`) === "1" && field(`${kind}Proxy`)) return `http://${field(`${kind}Proxy`)}:${field(`${kind}Port`) ?? 80}`;
  }
  return undefined;
}
