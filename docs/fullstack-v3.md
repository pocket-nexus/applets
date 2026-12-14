# Pocket App Contract v3: capability-sandboxed full-stack services

`docs/services.md` (Service v1) ties an applet and its companion daemon together in one `pocket.app.json`, signs both with one Ed25519 package hash, and routes `https://companion.pocket/<name>/…` to one process run by the host's Bun. Because a v1 service runs unsandboxed as the owner's user, `docs/services.md` ("Not in version 1") leaves third-party services, sandboxes, declared permissions, WebAssembly, and native headless engines out of scope.

**Pocket App Contract v3** (`"pocket": 3`, `service.version: 2`, specified and validated by `lib/fullstack-spec.ts`) keeps that single-manifest, split-artifact, Ed25519-signed model and replaces the single unsandboxed Bun process with three capability-scoped runtimes, binary surface streams, and location-transparent placement across handhelds and Pocket Hub.

## How v3 extends `docs/services.md`

| Area | `docs/services.md` (Service v1) | Pocket App Contract v3 (`service.version: 2`) |
|---|---|---|
| Contract version | `"pocket": 2`, `service.version: 1` | `"pocket": 3`, `service.version: 2` (`"pocket": 2` applets without `service` remain valid) |
| Runtimes | Host's Bun (`<name>.service.js`) | `"worker"` (multi-tenant `workerd`), `"wasi"` (`.wasm`), or `"oci"` (daemonless rootfs) |
| Store admission | Official publisher key only | Third-party keys admitted for `"worker"` and `"wasi"`; `"oci"` gated to the official key |
| Permissions & state | Ambient host filesystem (`context.dir`) and network | Explicit `bindings` (`sqlite`, `kv`, `blobs`) and `outboundHosts` subset of `applet.hosts` |
| High-rate rendering | JSON/byte routes over HTTP | `streams` (`protocol: "pdl2"`, `transport: "pbst1"` or `"unix-frame"`) gated on `surface.display_list.v2` |
| Placement | Wherever the host installs the file | `"auto" \| "local" \| "hub"` driven by `resources.minMemoryMb` and paired Pocket Hub availability |

Reserved built-in host services (`store`, `glyphs`, `images`, `maps`, `appstore`, `pointer`) remain owned by the host and cannot be claimed by an app service, and `service.name` must always appear in the app's own `applet.services`.

## Three service runtime tiers

### 1. `runtime: "worker"` — multi-tenant `workerd` isolates

Third-party full-stack applets run inside a shared Cloudflare `workerd` V8 isolate process managed by the service host (`omarchy-pocketd` or `pocket-hub`):

- **Storage bindings**: `bindings.sqlite` (D1-compatible embedded SQLite), `bindings.kv`, and `bindings.blobs`, each persisted inside the service's `0700` data directory with no raw filesystem access.
- **Outbound firewall**: `bindings.outboundHosts` restricts outbound `fetch` at the isolate boundary to `"none"` (offline), `"applet"` (exact `applet.hosts`), or an explicit hostname array that `validatePocketAppManifest` enforces as a subset of `applet.hosts`.
- **Packing**: built into a single bundle referenced by `service.sha256` (`sha256:<64-hex>`) and pinned to a `compatibilityDate` (`YYYY-MM-DD`).

### 2. `runtime: "wasi"` — WebAssembly components

Compute-focused microservices (indexers, codecs, parsers) ship a portable `.wasm` module (`service.entry`, packed under `service.sha256`) running in a capability-scoped WASI host with a multi-megabyte memory ceiling (`resources.maxMemoryMb`) and no ambient network or filesystem authority beyond declared `bindings`. Like `"worker"`, `"wasi"` services are admitted from third-party publisher keys.

### 3. `runtime: "oci"` — Wayland-free daemonless OCI engines

Heavy native engines ship content-addressed OCI rootfs bundles per target architecture (`linux-arm64`, `linux-x64`, `darwin-arm64`, `darwin-x64`), each carrying an explicit `entrypoint` argv array and `image.<arch>.sha256`. Hosts execute them directly through rootless OS sandboxes (`bwrap`, `proot`, `sandbox-exec`) with `POCKET_SERVICE_SOCKET` and `POCKET_HOST_SOCKET` injected—requiring **no Docker daemon, no Wayland compositor, and no X11 server**.

Because an OCI bundle carries native machine code, the store refuses `runtime: "oci"` from non-official keys (`publisherIsOfficial: false`), and reserves `dev.pocket-nexus.*` and `org.omarchy.*` to the official key. Local developer sideloading requires explicit owner consent (`allowThirdPartyOci: true`).

## Surface streams and `pocket-nexus/pocket-surf`

Traditional remote browsers either run a local Wayland/WebView stack or stream high-bandwidth H.264 video frames. Pocket App Contract v3 adds `service.streams` so a headless service can push structured display lists directly to a PocketJS surface:

```json
{
  "$schema": "https://pocketjs.dev/schema/pocket-3.json",
  "pocket": 3,
  "id": "dev.pocket-nexus.web",
  "title": "Pocket Web",
  "version": "0.3.0",
  "applet": {
    "version": 2,
    "summary": "Wayland-free web browser powered by Ladybird PDL-2 DisplayList streaming.",
    "services": ["web", "glyphs"]
  },
  "engine": {
    "capabilities": {
      "requires": ["surface.display_list.v2", "text.glyphs.baked", "input.buttons", "input.pointer", "net.http"]
    }
  },
  "app": {
    "entry": "app/main.tsx",
    "output": "pocket-web-main",
    "framework": "solid"
  },
  "service": {
    "version": 2,
    "name": "web",
    "runtime": "oci",
    "image": {
      "linux-arm64": { "entrypoint": ["/usr/bin/pocket-web-oci"], "sha256": "sha256:…" },
      "darwin-arm64": { "entrypoint": ["/usr/bin/pocket-web-oci"], "sha256": "sha256:…" }
    },
    "streams": [{ "name": "viewport", "protocol": "pdl2", "transport": "pbst1" }],
    "volumes": ["profile"],
    "net": "unrestricted",
    "resources": { "minMemoryMb": 512, "maxMemoryMb": 1536 },
    "placement": "auto"
  }
}
```

`pocket-nexus/pocket-surf` is the reference OCI engine built to this contract:

- Headless Ladybird exports post-layout `RecordedDisplayList` chunks and a `VisualContextTree` (scroll frames, clips, sticky pins, transforms, decoded image textures) over the `pdl2` protocol.
- Frames travel over `pbst1` (loss-resilient 1200-byte MTU datagrams with selective NACK and delta recovery across Wi-Fi) or `unix-frame` when placed locally.
- Any manifest declaring `protocol: "pdl2"` must list `"surface.display_list.v2"` in `engine.capabilities.requires` or `engine.capabilities.enhances`, ensuring the device has the pure-Rust display-list rasterizer and 0-RTT scroll compositor before the store or Pocket Hub admits the target.

## Location-transparent placement (`auto` | `local` | `hub`)

`decideServicePlacement` in `lib/fullstack-spec.ts` resolves where a v3 service runs without changing a line of applet code:

- **`"local"`** (or any service installed directly on a `"hub"` host): runs on the device itself.
- **`"hub"`**: always runs on the paired Pocket Hub computer; installation or startup fails cleanly if no Hub is paired.
- **`"auto"`** (the default): compares the handheld's `availableMemoryMb` against `service.resources.minMemoryMb` (defaulting to `32` MiB for `worker`/`wasi` and `512` MiB for `oci`). Lightweight `workerd` and `WASI` services stay local on every handheld, whereas a 512 MiB OCI browser runs locally on a high-memory handheld and transparently offloads over `pbst1` to a paired Mac or Linux Pocket Hub on a 953 MiB handheld such as the RG DS Plus.
