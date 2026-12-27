// SPDX-License-Identifier: GPL-3.0-or-later
// test/fullstack-spec.test.ts — unit tests for Pocket App Contract v3
// (`lib/fullstack-spec.ts`): third-party workerd/WASI store admission,
// official-only OCI gating, outboundHosts allowlist subset enforcement,
// PDL-2 surface capability checks, and location-transparent placement.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  decideServicePlacement,
  isOfficialAppId,
  RESERVED_HOST_SERVICES,
  validatePocketAppManifest,
  type PocketAppManifestV3,
} from "../lib/fullstack-spec.ts";
import { APPS, appContract } from "../tools/apps.ts";

const VALID_SHA256 = `sha256:${"a".repeat(64)}`;

function makeWorkerManifest(): PocketAppManifestV3 {
  return {
    $schema: "https://pocketjs.dev/schema/pocket-3.json",
    pocket: 3,
    id: "com.community.reader",
    title: "Pocket Reader",
    version: "0.2.0",
    applet: {
      version: 2,
      summary: "Third-party article and RSS reader isolated in Cloudflare workerd.",
      services: ["reader", "digest", "glyphs"],
      hosts: ["hnrss.org", "feeds.arstechnica.com"],
    },
    engine: {
      capabilities: {
        requires: ["text.glyphs.baked", "input.buttons", "net.http"],
      },
    },
    app: {
      entry: "reader/main.tsx",
      output: "reader-main",
      framework: "solid",
    },
    service: {
      version: 2,
      name: "reader",
      runtime: "worker",
      entry: "reader/service.ts",
      compatibilityDate: "2026-12-01",
      bindings: {
        sqlite: ["feeds_db"],
        kv: ["reader_prefs"],
        blobs: ["snapshots"],
        outboundHosts: "applet",
      },
      resources: {
        minMemoryMb: 24,
        maxMemoryMb: 128,
      },
      placement: "auto",
      setup: {
        title: "Pocket Reader Preferences",
        fields: [{ id: "sync_tag", label: "Default Tag" }],
      },
    },
  };
}

function makeWasiManifest(): PocketAppManifestV3 {
  return {
    $schema: "https://pocketjs.dev/schema/pocket-3.json",
    pocket: 3,
    id: "com.community.digest",
    title: "Pocket Digest WASI",
    version: "0.1.0",
    applet: {
      version: 2,
      summary: "Sandboxed Rust WebAssembly text indexer and reading-time analyzer.",
      services: ["digest"],
      hosts: [],
    },
    engine: {
      capabilities: {
        requires: ["text.glyphs.baked", "net.http"],
      },
    },
    app: {
      entry: "digest/main.tsx",
      output: "digest-main",
      framework: "solid",
    },
    service: {
      version: 2,
      name: "digest",
      runtime: "wasi",
      entry: "digest/service.wasm",
      bindings: {
        kv: ["digest_stats"],
        outboundHosts: "none",
      },
      resources: {
        minMemoryMb: 4,
        maxMemoryMb: 16,
      },
      placement: "local",
    },
  };
}

function makeOciWebManifest(): PocketAppManifestV3 {
  return {
    $schema: "https://pocketjs.dev/schema/pocket-3.json",
    pocket: 3,
    id: "dev.pocket-nexus.web",
    title: "Pocket Web",
    version: "0.3.0",
    applet: {
      version: 2,
      summary: "Wayland-free web browser powered by Ladybird PDL-2 DisplayList streaming.",
      services: ["web", "glyphs"],
    },
    engine: {
      capabilities: {
        requires: [
          "surface.display_list.v2",
          "text.glyphs.baked",
          "input.buttons",
          "input.pointer",
          "net.http",
        ],
      },
    },
    app: {
      entry: "web/main.tsx",
      output: "pocket-web-main",
      framework: "solid",
    },
    service: {
      version: 2,
      name: "web",
      runtime: "oci",
      autostart: false,
      image: {
        "linux-arm64": {
          entrypoint: ["/usr/bin/pocket-web-oci"],
          env: { DISPLAY_SERVER: "none" },
        },
        "darwin-arm64": {
          entrypoint: ["/usr/bin/pocket-web-oci"],
        },
      },
      streams: [
        {
          name: "viewport",
          protocol: "pdl2",
          transport: "pbst1",
        },
      ],
      volumes: ["profile"],
      net: "unrestricted",
      resources: {
        minMemoryMb: 512,
        maxMemoryMb: 1536,
      },
      placement: "auto",
    },
  };
}

describe("Pocket App Contract v3 (`lib/fullstack-spec.ts`)", () => {
  test("existing pocket v2 applet manifests in this repository remain valid", () => {
    for (const app of APPS) {
      const manifest = JSON.parse(readFileSync(appContract(app), "utf8"));
      const result = validatePocketAppManifest(manifest, { publisherIsOfficial: true });
      expect([app, result]).toEqual([app, { ok: true, issues: [] }]);
    }
  });

  test("admits third-party sandboxed worker and wasi manifests and enforces packed hashes", () => {
    const worker = makeWorkerManifest();
    expect(validatePocketAppManifest(worker, { publisherIsOfficial: false })).toEqual({
      ok: true,
      issues: [],
    });

    // Packed worker manifests require service.sha256
    const unpackedWorker = validatePocketAppManifest(worker, {
      publisherIsOfficial: false,
      requirePackedHashes: true,
    });
    expect(unpackedWorker.ok).toBe(false);
    expect(unpackedWorker.issues.map((i) => i.path)).toContain("service.sha256");

    worker.service!.sha256 = VALID_SHA256;
    expect(
      validatePocketAppManifest(worker, {
        publisherIsOfficial: false,
        requirePackedHashes: true,
      }),
    ).toEqual({ ok: true, issues: [] });

    const wasi = makeWasiManifest();
    expect(validatePocketAppManifest(wasi, { publisherIsOfficial: false })).toEqual({
      ok: true,
      issues: [],
    });

    const unpackedWasi = validatePocketAppManifest(wasi, {
      publisherIsOfficial: false,
      requirePackedHashes: true,
    });
    expect(unpackedWasi.ok).toBe(false);
    expect(unpackedWasi.issues.map((i) => i.path)).toContain("service.sha256");

    wasi.service!.sha256 = VALID_SHA256;
    expect(
      validatePocketAppManifest(wasi, {
        publisherIsOfficial: false,
        requirePackedHashes: true,
      }),
    ).toEqual({ ok: true, issues: [] });
  });

  test("gates oci runtime and official namespaces to the official publisher key", () => {
    expect(isOfficialAppId("dev.pocket-nexus.web")).toBe(true);
    expect(isOfficialAppId("org.omarchy.browser")).toBe(true);
    expect(isOfficialAppId("com.community.reader")).toBe(false);

    const officialOci = makeOciWebManifest();
    expect(validatePocketAppManifest(officialOci, { publisherIsOfficial: true })).toEqual({
      ok: true,
      issues: [],
    });

    // Packed OCI requires per-platform image.<arch>.sha256
    const missingImgHashes = validatePocketAppManifest(officialOci, {
      publisherIsOfficial: true,
      requirePackedHashes: true,
    });
    expect(missingImgHashes.ok).toBe(false);
    expect(missingImgHashes.issues.map((i) => i.path)).toEqual([
      "service.image.linux-arm64.sha256",
      "service.image.darwin-arm64.sha256",
    ]);

    officialOci.service!.image!["linux-arm64"]!.sha256 = VALID_SHA256;
    officialOci.service!.image!["darwin-arm64"]!.sha256 = VALID_SHA256;
    expect(
      validatePocketAppManifest(officialOci, {
        publisherIsOfficial: true,
        requirePackedHashes: true,
      }),
    ).toEqual({ ok: true, issues: [] });

    // Third-party key cannot claim an official namespace
    const spoofedWorker = makeWorkerManifest();
    spoofedWorker.id = "dev.pocket-nexus.spoofed";
    const spoofedRes = validatePocketAppManifest(spoofedWorker, { publisherIsOfficial: false });
    expect(spoofedRes.ok).toBe(false);
    expect(spoofedRes.issues).toContainEqual(
      expect.objectContaining({ path: "id" }),
    );

    // Third-party key cannot publish an OCI container to the store
    const thirdPartyOci = makeOciWebManifest();
    thirdPartyOci.id = "com.indie.custom-browser";
    const rejectedOci = validatePocketAppManifest(thirdPartyOci, { publisherIsOfficial: false });
    expect(rejectedOci.ok).toBe(false);
    expect(rejectedOci.issues).toContainEqual(
      expect.objectContaining({ path: "service.runtime" }),
    );

    // Owner-consented local sideload (`allowThirdPartyOci: true`) permits third-party OCI
    expect(
      validatePocketAppManifest(thirdPartyOci, {
        publisherIsOfficial: false,
        allowThirdPartyOci: true,
      }),
    ).toEqual({ ok: true, issues: [] });
  });

  test("enforces outboundHosts as a subset of applet.hosts and validates binding names", () => {
    const allowedSubset = makeWorkerManifest();
    allowedSubset.service!.bindings!.outboundHosts = ["HNRSS.ORG"];
    expect(validatePocketAppManifest(allowedSubset, { publisherIsOfficial: false })).toEqual({
      ok: true,
      issues: [],
    });

    const unallowedHost = makeWorkerManifest();
    unallowedHost.service!.bindings!.outboundHosts = ["hnrss.org", "exfiltrate.example.com"];
    const unallowedRes = validatePocketAppManifest(unallowedHost, { publisherIsOfficial: false });
    expect(unallowedRes.ok).toBe(false);
    expect(unallowedRes.issues).toEqual([
      {
        path: "service.bindings.outboundHosts",
        message: "outbound host 'exfiltrate.example.com' must also be declared in applet.hosts",
      },
    ]);

    const badIdent = makeWorkerManifest();
    badIdent.service!.bindings!.sqlite = ["9invalid-db"];
    const badIdentRes = validatePocketAppManifest(badIdent, { publisherIsOfficial: false });
    expect(badIdentRes.ok).toBe(false);
    expect(badIdentRes.issues.map((i) => i.path)).toContain("service.bindings.sqlite");
  });

  test("requires surface.display_list.v2 capability when streaming pdl2", () => {
    const missingCap = makeOciWebManifest();
    missingCap.engine = {
      capabilities: {
        requires: ["text.glyphs.baked", "input.buttons", "net.http"],
      },
    };
    const failed = validatePocketAppManifest(missingCap, { publisherIsOfficial: true });
    expect(failed.ok).toBe(false);
    expect(failed.issues).toEqual([
      {
        path: "engine.capabilities",
        message: "service streaming 'pdl2' requires 'surface.display_list.v2' in engine.capabilities",
      },
    ]);

    // Declaring `surface.display_list.v2` in `enhances` also satisfies the check
    const enhancedCap = makeOciWebManifest();
    enhancedCap.engine = {
      capabilities: {
        requires: ["text.glyphs.baked", "net.http"],
        enhances: ["surface.display_list.v2"],
      },
    };
    expect(validatePocketAppManifest(enhancedCap, { publisherIsOfficial: true })).toEqual({
      ok: true,
      issues: [],
    });

    // Duplicate stream names are rejected
    const dupStreams = makeOciWebManifest();
    dupStreams.service!.streams = [
      { name: "viewport", protocol: "pdl2", transport: "pbst1" },
      { name: "viewport", protocol: "pdl2", transport: "unix-frame" },
    ];
    const dupRes = validatePocketAppManifest(dupStreams, { publisherIsOfficial: true });
    expect(dupRes.ok).toBe(false);
    expect(dupRes.issues.map((i) => i.path)).toContain("service.streams[1].name");
  });

  test("enforces contract version 3, reserved host services, applet.services linkage, and placement", () => {
    // Declaring v2 service on a pocket: 2 manifest fails
    const wrongContract = makeWorkerManifest();
    wrongContract.pocket = 2;
    const wrongContractRes = validatePocketAppManifest(wrongContract);
    expect(wrongContractRes.ok).toBe(false);
    expect(wrongContractRes.issues.map((i) => i.path)).toContain("pocket");

    // Reserved built-in host service names cannot be claimed by app services
    for (const reserved of RESERVED_HOST_SERVICES) {
      const clash = makeWorkerManifest();
      clash.service!.name = reserved;
      clash.applet.services = [reserved];
      const clashRes = validatePocketAppManifest(clash);
      expect(clashRes.ok).toBe(false);
      expect(clashRes.issues).toContainEqual(
        expect.objectContaining({ path: "service.name" }),
      );
    }

    // service.name must appear in applet.services
    const unlisted = makeWorkerManifest();
    unlisted.applet.services = ["glyphs"];
    const unlistedRes = validatePocketAppManifest(unlisted);
    expect(unlistedRes.ok).toBe(false);
    expect(unlistedRes.issues).toContainEqual(
      expect.objectContaining({ path: "service.name" }),
    );

    // Location-transparent placement across constrained handhelds vs hubs
    const web = makeOciWebManifest();
    expect(
      decideServicePlacement(web, { role: "handheld", availableMemoryMb: 384 }, true),
    ).toBe("hub");
    expect(
      decideServicePlacement(web, { role: "handheld", availableMemoryMb: 2048 }, true),
    ).toBe("local");
    expect(
      decideServicePlacement(makeWorkerManifest(), { role: "handheld", availableMemoryMb: 384 }, true),
    ).toBe("local");

    const hubOnly = makeOciWebManifest();
    hubOnly.service!.placement = "hub";
    expect(() =>
      decideServicePlacement(hubOnly, { role: "handheld", availableMemoryMb: 2048 }, false),
    ).toThrow(/no Pocket Hub is paired/);
  });
});
