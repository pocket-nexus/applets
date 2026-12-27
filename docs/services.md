# Services

An applet has no network beyond `fetch`, holds no credential and runs no program. What needs a computer (a signed-in account, yt-dlp and ffmpeg, a decoded picture) is done by a **service**, which answers the applet at `https://companion.pocket/<name>/…`. Pocket Hub runs services on a paired Mac or Linux computer for a 3DS or a Tab5. On Omarchy Pocket, omarchy-pocketd answers them on the device itself.

| Service | Used by | What it does | Needs on the computer | Where it is |
| --- | --- | --- | --- | --- |
| `images` | Discord, GitHub, Maps, Podcasts, Spotify, YouTube | a picture from the network, scaled and cut to the entry a device uploads as a texture | nothing | [`services/images`](../services/images) |
| `discord` | Discord | reads and writes through the owner's bot ([DISCORD.md](DISCORD.md)) | a bot token | [`services/discord`](../services/discord) |
| `podcasts` | Podcasts | search, feeds, and an episode's sound as a stream | ffmpeg | [`services/podcasts`](../services/podcasts) |
| `youtube` | YouTube | lists, search, and a video as a stream | yt-dlp, ffmpeg | [`services/youtube`](../services/youtube) |
| `store` | GitHub, Maps, Podcasts, Weather | JSON documents each applet keeps | nothing | built into Pocket Hub |
| `spotify`, `appstore` | Spotify, Store | the device's Spotify Connect speaker; installing applets | | omarchy-pocket (`daemon/`), for Omarchy Pocket alone |
| `x` | X | reads and posts with the owner's session | a signed-in session | not published |

## Installing them on Pocket Hub

Installing an applet does not install a service. Each folder of `services/` is a package:

```sh
pocket-hub service install github:pocket-nexus/applets/services/images
pocket-hub service install github:pocket-nexus/applets/services/podcasts
pocket-hub service install github:pocket-nexus/applets/services/youtube
pocket-hub service install github:pocket-nexus/applets/services/discord
```

On a Mac, `brew install ffmpeg yt-dlp` brings what podcasts and youtube need. A service looks for a program on Hub's `PATH`, then where Homebrew and the usual installers put it, and answers the applet with what is missing.

**A stream does not pass through Hub.** `/play` answers with the computer's address on the owner's network, a port and a one-use ticket, and the device's media player connects there itself (Pocket Shell `docs/MEDIA.md`). The device and the computer need to be on one network, and a firewall on the computer has to let the connection in.

## Writing one

The contract is Pocket Hub's [`docs/SERVICE-PROTOCOL.md`](https://github.com/pocket-nexus/pocket-hub/blob/main/docs/SERVICE-PROTOCOL.md), and its [`sdk/service`](https://github.com/pocket-nexus/pocket-hub/tree/main/sdk/service) is the library. Here:

- **`pocket.service.json` names the service, and `service.ts` hands it to Hub.** The work is in a module that does not import the SDK (`discord.ts`: `createDiscord({ data, log })` gives `{ fetch(request), stop() }`), so omarchy-pocketd and the tests run the same code.
- **A folder is installed alone**, so it imports nothing outside itself. `proxy.ts` and `media.ts` are held in copies by the services that use them, and `test/services.test.ts` fails when the copies differ.
- **A service that acts for its owner answers its own applet alone**: Hub gives every applet every address and says which one asks. `images` acts for nobody and answers any.
- **A picture comes through `images`**, not from a route of the service's own.
- An answer is JSON, or bytes with their type; a failure is 4xx or 5xx with `{"error": "…"}`, a sentence the applet can show.
- A service with no request stops after `idleSeconds`. A stream is not a request to Hub, so podcasts and youtube stay for six hours.
- A secret is a file in the service's own folder. It is in no answer and no log line.
