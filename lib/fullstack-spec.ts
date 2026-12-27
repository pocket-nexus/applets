// SPDX-License-Identifier: GPL-3.0-or-later
// lib/fullstack-spec.ts — Pocket App Contract v3 (`"pocket": 3`), the
// full-stack containerized applet specification.
//
// Extends PocketJS `"pocket": 2` (`pocket.app.json`) and `docs/services.md`
// (Service v1) into a capability-sandboxed full-stack contract supporting:
//   1. Tier 1 (`runtime: "worker"`): shared multi-tenant Cloudflare `workerd`
//      V8 isolates with D1-compatible SQLite, KV, Blob, and host-allowlisted
//      outbound HTTP bindings (admitted for third-party store publishing).
//   2. Tier 2 (`runtime: "wasi"`): sandboxed WebAssembly / WASI components
//      with minimal memory footprint (admitted for third-party store publishing).
//   3. Tier 3 (`runtime: "oci"`): daemonless OCI rootfs containers (`bwrap`,
//      `proot`, `sandbox-exec`) for heavy native headless engines such as
//      `dev.pocket-nexus.web` (`pocket-nexus/pocket-surf` Ladybird PDL-2)
//      with zero Wayland or X11 display server, gated to the official key.
//   4. Multiplexed `SurfaceStreamSpec` (`protocol: "pdl2"`, `transport: "pbst1"`)
//      and location-transparent `placement` (`"auto" | "local" | "hub"`) across
//      handhelds (e.g. Omarchy Pocket) and paired Pocket Hub computers.

export const RESERVED_HOST_SERVICES = new Set([
  "store",
  "glyphs",
  "images",
  "maps",
  "appstore",
  "pointer",
]);

export const OFFICIAL_ID_PREFIXES = ["dev.pocket-nexus.", "org.omarchy."] as const;

export type ServiceRuntimeKind = "worker" | "wasi" | "oci";
export type ServicePlacementPolicy = "auto" | "local" | "hub";
export type SurfaceStreamProtocol = "pdl2" | "pkmv" | "raw";
export type SurfaceStreamTransport = "pbst1" | "unix-frame";
export type TargetPlatformArch = "linux-arm64" | "linux-x64" | "darwin-arm64" | "darwin-x64";

export interface WorkerBindingsSpec {
  /** Named D1-compatible embedded SQLite databases stored in the service's 0700 dir */
  sqlite?: string[];
  /** Named persistent KV namespaces stored in the service's 0700 dir */
  kv?: string[];
  /** Named binary blob buckets stored in the service's 0700 dir */
  blobs?: string[];
  /**
   * Outbound network policy:
   *  - `"applet"`: allow only hosts listed in `applet.hosts`
   *  - `"none"`: completely offline isolate
   *  - `string[]`: explicit domain allowlist (must be a subset of `applet.hosts`)
   */
  outboundHosts?: "applet" | "none" | string[];
}

export interface OciPlatformImageSpec {
  /** Content-addressed SHA-256 (`sha256:<64-hex>`) of the OCI bundle archive / index */
  sha256?: string;
  /** Command argv inside the container rootfs (no shell interpolation) */
  entrypoint: string[];
  /** Optional static environment variables (host injects POCKET_SERVICE_SOCKET & POCKET_HOST_SOCKET) */
  env?: Record<string, string>;
  /** Optional local build source directory (stripped upon pack) */
  rootfsSourceDir?: string;
}

export interface SurfaceStreamSpec {
  /** Logical stream channel name (e.g. `"viewport"`, `"tab"`, `"audio"`) */
  name: string;
  /** Wire frame protocol (`"pdl2"` = RecordedDisplayList + VisualContextTree) */
  protocol: SurfaceStreamProtocol;
  /** Transport framing (`"pbst1"` = loss-resilient MTU datagrams; `"unix-frame"` = local zero-loss stream) */
  transport: SurfaceStreamTransport;
}

export interface ServiceResourcesSpec {
  /** Minimum available RAM in MiB to place locally; below this `placement: "auto"` offloads to `pocket-hub` */
  minMemoryMb?: number;
  /** Hard memory ceiling in MiB enforced on the isolate/container */
  maxMemoryMb?: number;
}

export interface ServiceSetupFieldSpec {
  id: string;
  label: string;
  secret?: boolean;
}

export interface ServiceSetupSpec {
  title: string;
  fields?: ServiceSetupFieldSpec[];
}

export interface PocketServiceSpecV2 {
  version: 2;
  /** Unique service route name (`https://companion.pocket/<name>/*`), matching `^[a-z][a-z0-9-]{0,31}$` */
  name: string;
  /** Execution & sandboxing tier */
  runtime: ServiceRuntimeKind;
  /** Start with the daemon instead of on first request */
  autostart?: boolean;
  /** Entry TypeScript/JS module for `worker`, or `.wasm` path for `wasi` */
  entry?: string;
  /** Cloudflare `workerd` compatibility date (YYYY-MM-DD, for `runtime === "worker"`) */
  compatibilityDate?: string;
  /** Capability-scoped bindings injected into `workerd` or `wasi` */
  bindings?: WorkerBindingsSpec;
  /** Per-platform OCI container images (required when `runtime === "oci"`) */
  image?: Partial<Record<TargetPlatformArch, OciPlatformImageSpec>>;
  /** Real-time binary surface streams (e.g. `pdl2` DisplayList stream replacing Wayland) */
  streams?: SurfaceStreamSpec[];
  /** Named persistent subdirectories under the service's 0700 data root */
  volumes?: string[];
  /** Network mode for `oci` containers (`"isolated"` | `"allowlist"` | `"unrestricted"`) */
  net?: "isolated" | "allowlist" | "unrestricted";
  /** Hardware resource hints driving `placement: "auto"` between handheld & paired Pocket Hub */
  resources?: ServiceResourcesSpec;
  /** Execution placement policy (`"auto"` = local if RAM suffices, else paired `pocket-hub`) */
  placement?: ServicePlacementPolicy;
  /** Owner setup fields managed by the host (`/<name>/_setup`) */
  setup?: ServiceSetupSpec;
  /** Populated at build/pack time (`sha256:<64-hex>`) for `worker` / `wasi` */
  sha256?: string;
}

export interface PocketAppletSection {
  version: 1 | 2;
  summary: string;
  services?: string[];
  hosts?: string[];
}

export interface PocketEngineCapabilities {
  requires?: string[];
  enhances?: string[];
}

export interface PocketAppManifestV3 {
  $schema?: string;
  pocket: 2 | 3;
  id: string;
  title: string;
  version: string;
  icon?: string;
  applet: PocketAppletSection;
  engine?: {
    capabilities?: PocketEngineCapabilities;
  };
  app: {
    entry: string;
    output: string;
    framework?: "solid" | "ts";
    surfaces?: Record<string, unknown>;
    viewport?: Record<string, unknown>;
    presentations?: Array<Record<string, unknown>>;
  };
  domains?: Record<string, unknown>;
  service?: PocketServiceSpecV2;
}

export interface ValidateManifestOptions {
  requirePackedHashes?: boolean;
  publisherIsOfficial?: boolean;
  allowThirdPartyOci?: boolean;
}

export interface ManifestValidationIssue {
  path: string;
  message: string;
}

export interface ManifestValidationResult {
  ok: boolean;
  issues: ManifestValidationIssue[];
}

export interface PlacementDeviceProfile {
  role: "handheld" | "hub";
  availableMemoryMb: number;
}

const APP_ID_RE = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SERVICE_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
const BINDING_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]{0,47}$/;
const HOSTNAME_RE = /^(?:\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const SHA256_RE = /^sha256:[0-9a-f]{64}$/;
const TARGET_ARCHES: readonly TargetPlatformArch[] = [
  "linux-arm64",
  "linux-x64",
  "darwin-arm64",
  "darwin-x64",
];

export function isOfficialAppId(appId: string): boolean {
  return OFFICIAL_ID_PREFIXES.some((prefix) => appId.startsWith(prefix));
}

export function decideServicePlacement(
  manifest: Pick<PocketAppManifestV3, "service">,
  device: PlacementDeviceProfile,
  hasPairedHub: boolean,
): "none" | "local" | "hub" {
  const svc = manifest.service;
  if (!svc) return "none";
  const policy = svc.placement ?? "auto";
  if (policy === "local" || device.role === "hub") return "local";
  if (policy === "hub") {
    if (!hasPairedHub) {
      throw new Error(`Service '${svc.name}' requires placement 'hub', but no Pocket Hub is paired`);
    }
    return "hub";
  }
  const minMem = svc.resources?.minMemoryMb ?? (svc.runtime === "oci" ? 512 : 32);
  if (device.availableMemoryMb < minMem && hasPairedHub) {
    return "hub";
  }
  return "local";
}

export function validatePocketAppManifest(
  raw: unknown,
  options: ValidateManifestOptions = {},
): ManifestValidationResult {
  const issues: ManifestValidationIssue[] = [];
  const fail = (path: string, message: string) => {
    issues.push({ path, message });
  };

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, issues: [{ path: "$", message: "manifest must be a JSON object" }] };
  }
  const m = raw as Partial<PocketAppManifestV3>;

  if (m.pocket !== 2 && m.pocket !== 3) {
    fail("pocket", `expected pocket contract version 2 or 3, got ${String(m.pocket)}`);
  }
  if (typeof m.id !== "string" || !APP_ID_RE.test(m.id)) {
    fail("id", "id must be a reverse-DNS identifier (e.g. 'dev.pocket-nexus.web')");
  }
  if (typeof m.title !== "string" || m.title.trim().length === 0) {
    fail("title", "title must be a non-empty string");
  }
  if (typeof m.version !== "string" || !SEMVER_RE.test(m.version)) {
    fail("version", "version must be valid SemVer (e.g. '0.1.0')");
  }

  if (typeof m.id === "string" && options.publisherIsOfficial === false && isOfficialAppId(m.id)) {
    fail("id", `namespace '${m.id}' is reserved for the official publisher key`);
  }

  if (!m.applet || typeof m.applet !== "object" || Array.isArray(m.applet)) {
    fail("applet", "applet section is required");
  } else {
    if (m.applet.version !== 1 && m.applet.version !== 2) {
      fail("applet.version", "applet.version must be 1 or 2");
    }
    if (typeof m.applet.summary !== "string" || m.applet.summary.trim().length === 0) {
      fail("applet.summary", "applet.summary must be a non-empty string");
    }
    if (m.applet.services !== undefined) {
      if (!Array.isArray(m.applet.services) || m.applet.services.some((s) => typeof s !== "string")) {
        fail("applet.services", "applet.services must be an array of service names");
      }
    }
    if (m.applet.hosts !== undefined) {
      if (
        !Array.isArray(m.applet.hosts) ||
        m.applet.hosts.some((h) => typeof h !== "string" || !HOSTNAME_RE.test(h))
      ) {
        fail("applet.hosts", "applet.hosts must contain valid DNS hostnames");
      }
    }
  }

  if (!m.app || typeof m.app !== "object" || Array.isArray(m.app)) {
    fail("app", "app section is required");
  } else {
    if (typeof m.app.entry !== "string" || !m.app.entry.trim()) {
      fail("app.entry", "app.entry is required");
    }
    if (typeof m.app.output !== "string" || !m.app.output.trim()) {
      fail("app.output", "app.output is required");
    }
  }

  if (m.service !== undefined) {
    const svc = m.service;
    if (m.pocket !== 3) {
      fail("pocket", "manifests declaring a v2 containerized 'service' section must set \"pocket\": 3");
    }
    if (!svc || typeof svc !== "object" || Array.isArray(svc)) {
      fail("service", "service must be an object");
    } else {
      if (svc.version !== 2) {
        fail("service.version", "service.version must be 2");
      }
      if (typeof svc.name !== "string" || !SERVICE_NAME_RE.test(svc.name)) {
        fail("service.name", "service.name must match ^[a-z][a-z0-9-]{0,31}$");
      } else {
        if (RESERVED_HOST_SERVICES.has(svc.name)) {
          fail("service.name", `'${svc.name}' is a reserved built-in host service`);
        }
        const appletServices = Array.isArray(m.applet?.services) ? m.applet.services : [];
        if (!appletServices.includes(svc.name)) {
          fail("service.name", `service.name '${svc.name}' must also be listed in applet.services`);
        }
      }

      if (svc.runtime !== "worker" && svc.runtime !== "wasi" && svc.runtime !== "oci") {
        fail("service.runtime", "service.runtime must be 'worker', 'wasi', or 'oci'");
      }

      if (
        svc.placement !== undefined &&
        svc.placement !== "auto" &&
        svc.placement !== "local" &&
        svc.placement !== "hub"
      ) {
        fail("service.placement", "service.placement must be 'auto', 'local', or 'hub'");
      }

      const appletHosts = Array.isArray(m.applet?.hosts)
        ? m.applet.hosts.filter((h): h is string => typeof h === "string")
        : [];

      if (svc.runtime === "worker") {
        if (!options.requirePackedHashes && (!svc.entry || typeof svc.entry !== "string")) {
          fail("service.entry", "worker service requires service.entry");
        }
        if (svc.compatibilityDate !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(svc.compatibilityDate)) {
          fail("service.compatibilityDate", "compatibilityDate must be YYYY-MM-DD");
        }
        if (options.requirePackedHashes && (!svc.sha256 || !SHA256_RE.test(svc.sha256))) {
          fail("service.sha256", "packed worker manifest must carry valid service.sha256");
        }
        validateBindings(svc.bindings, appletHosts, fail);
      } else if (svc.runtime === "wasi") {
        if (!options.requirePackedHashes && (!svc.entry || typeof svc.entry !== "string")) {
          fail("service.entry", "wasi service requires service.entry");
        }
        if (options.requirePackedHashes && (!svc.sha256 || !SHA256_RE.test(svc.sha256))) {
          fail("service.sha256", "packed wasi manifest must carry valid service.sha256");
        }
        validateBindings(svc.bindings, appletHosts, fail);
      } else if (svc.runtime === "oci") {
        if (options.publisherIsOfficial === false && !options.allowThirdPartyOci) {
          fail(
            "service.runtime",
            "runtime 'oci' requires official publisher signature or explicit owner consent (third-party apps should use 'worker' or 'wasi')",
          );
        }
        const imgEntries = svc.image && typeof svc.image === "object" ? Object.entries(svc.image) : [];
        if (imgEntries.length === 0) {
          fail("service.image", "oci service requires at least one platform entry in service.image");
        }
        for (const [arch, spec] of imgEntries) {
          if (!TARGET_ARCHES.includes(arch as TargetPlatformArch)) {
            fail(`service.image.${arch}`, `unsupported target arch '${arch}'`);
          }
          if (
            !spec ||
            !Array.isArray(spec.entrypoint) ||
            spec.entrypoint.length === 0 ||
            spec.entrypoint.some((arg) => typeof arg !== "string" || arg.length === 0)
          ) {
            fail(`service.image.${arch}.entrypoint`, "entrypoint must be a non-empty argv array");
          }
          if (options.requirePackedHashes && (!spec?.sha256 || !SHA256_RE.test(spec.sha256))) {
            fail(`service.image.${arch}.sha256`, "packed oci manifest must carry valid image.<arch>.sha256");
          }
        }
      }

      if (svc.streams !== undefined) {
        if (!Array.isArray(svc.streams)) {
          fail("service.streams", "service.streams must be an array");
        } else {
          const seen = new Set<string>();
          for (const [idx, st] of svc.streams.entries()) {
            if (!st || typeof st !== "object") {
              fail(`service.streams[${idx}]`, "stream entry must be an object");
              continue;
            }
            if (!st.name || typeof st.name !== "string" || seen.has(st.name)) {
              fail(`service.streams[${idx}].name`, "stream names must be non-empty and unique");
            } else {
              seen.add(st.name);
            }
            if (!["pdl2", "pkmv", "raw"].includes(st.protocol)) {
              fail(`service.streams[${idx}].protocol`, `unsupported stream protocol '${String(st.protocol)}'`);
            }
            if (!["pbst1", "unix-frame"].includes(st.transport)) {
              fail(`service.streams[${idx}].transport`, `unsupported stream transport '${String(st.transport)}'`);
            }
            if (st.protocol === "pdl2") {
              const reqs = Array.isArray(m.engine?.capabilities?.requires)
                ? m.engine.capabilities.requires
                : [];
              const enhs = Array.isArray(m.engine?.capabilities?.enhances)
                ? m.engine.capabilities.enhances
                : [];
              if (!reqs.includes("surface.display_list.v2") && !enhs.includes("surface.display_list.v2")) {
                fail(
                  "engine.capabilities",
                  "service streaming 'pdl2' requires 'surface.display_list.v2' in engine.capabilities",
                );
              }
            }
          }
        }
      }
    }
  }

  return { ok: issues.length === 0, issues };
}

function validateBindings(
  bindings: WorkerBindingsSpec | undefined,
  appletHosts: string[],
  fail: (path: string, message: string) => void,
): void {
  if (!bindings) return;
  for (const key of ["sqlite", "kv", "blobs"] as const) {
    const list = bindings[key];
    if (list !== undefined) {
      if (!Array.isArray(list) || list.some((n) => typeof n !== "string" || !BINDING_IDENT_RE.test(n))) {
        fail(`service.bindings.${key}`, `bindings.${key} must contain valid identifiers`);
      }
    }
  }
  if (Array.isArray(bindings.outboundHosts)) {
    const hostSet = new Set(appletHosts.map((h) => h.toLowerCase()));
    for (const h of bindings.outboundHosts) {
      if (typeof h !== "string" || !HOSTNAME_RE.test(h)) {
        fail("service.bindings.outboundHosts", `outbound host '${String(h)}' must be a valid DNS hostname`);
        continue;
      }
      if (!hostSet.has(h.toLowerCase())) {
        fail("service.bindings.outboundHosts", `outbound host '${h}' must also be declared in applet.hosts`);
      }
    }
  } else if (
    bindings.outboundHosts !== undefined &&
    bindings.outboundHosts !== "applet" &&
    bindings.outboundHosts !== "none"
  ) {
    fail("service.bindings.outboundHosts", "outboundHosts must be 'applet', 'none', or an array of hostnames");
  }
}
