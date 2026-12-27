# X on the 3DS and the Tab5

**The x service is not published, so Pocket Hub cannot run the X applet for a
3DS or a Tab5 today.** What follows describes the companion the service was
written for, and holds for Omarchy Pocket, whose own builds carry it.

The X applet (`x/`) reads the Following and For You timelines and
post threads, and likes, reposts and replies. It reaches X through
**Pocket Hub** on the Mac: the applet fetches `https://companion.pocket/x/…`, and
the companion's x service calls x.com with a session signed in on that Mac.
The console never holds the session. On Omarchy Pocket the x service runs in
omarchy-pocketd on the device itself (`ui/companion.ts`); the sign-in below
is the Mac's.

## What it needs

- Pocket Hub running on a Mac paired with the console (Settings > Mac on the
  console shows it linked). Pocket Hub is not released yet. Its X page signs
  in and out. The commands below do the same from a PocketJS checkout
  before `1d4fabbc` (`bun tools/companion.ts …`); they talk to the running
  companion. **They are not in the PocketJS this repository builds with**:
  they are Pocket Companion's, which was PocketJS's `tools/companion.ts` and
  `tools/companion/` until PocketJS `1d4fabbc` (#672) moved the companion out
  to Pocket Hub, and `vendor/pocket-shell/vendor/pocketjs` is after that
  commit.
- An X account signed in once on that Mac.

## Signing in

Choose **Sign In to X…** on Pocket Hub's X page, or run:

```sh
bun tools/companion.ts service x login
```

A window titled **Sign in to X for Pocket** opens on the Mac at x.com's login
page, with its own WebKit store (it shares no cookies with Safari). Sign in as
on the web, two-factor steps included. When X sets the session cookies
(`auth_token` and `ct0`), the window closes and the companion keeps them. The
command returns at once; the window stays open for up to **15 minutes**.

After a sign-in the companion reads x.com's client scripts to learn the
operations it calls (timeline, thread, like, repost, reply). This takes up to
about **80 s** the first time and is cached for **24 hours**.

When the window cannot open (no Swift compiler on the Mac), copy the two
cookies from a browser signed in to x.com (developer tools > Storage >
Cookies) and hand them over:

```sh
bun tools/companion.ts service x cookies <auth_token> <ct0>
```

## Commands

| Command | What it does |
| --- | --- |
| `service x login` | Opens the sign-in window. |
| `service x cookies <auth_token> <ct0>` | Saves a session from two cookie values. |
| `service x status` | Says whether a session is kept, since when, how many operations are known and the last error. |
| `service x probe` | Reads the operations again, names the timeline and thread operations in use, and reads one Following page. |
| `service x logout` | Deletes the session. |

## What is stored, and where

Under the companion's store, `~/Library/Application Support/Pocket Hub/`
(or `$POCKET_HUB_HOME`):

| File | Contents | Permissions |
| --- | --- | --- |
| `services/x/session.json` | `auth_token`, `ct0`, the time of the sign-in | file **0600**, folder **0700** |
| `services/x/operations.json` | The operation ids read from x.com's scripts | inside the **0700** folder |
| `services/x/avatars/` | 32×32 avatar textures sent to the console | inside the **0700** folder |

No response to the console, log line or command output contains a cookie
value. `logout` deletes `session.json`; X keeps the session valid on its side
until it expires or you end it under x.com > Settings > Security > Sessions.

## When X changes

The service uses x.com's web API, which X changes without notice:

- **Operation ids move.** The service reads them from x.com's scripts and reads
  them again when X answers that an operation is unknown, at most once every
  **10 minutes**. `service x probe` shows what it found; "timeline: not found"
  means the client changed shape.
- **The session ends.** The applet shows **Not signed in to X**; run
  `service x login` again.
- **A request header becomes required.** If X starts requiring a header the
  service does not send (such as `x-client-transaction-id`), reads fail with an
  API error on the applet and in `service x status`.

## Using it on the 3DS

| Input | Action |
| --- | --- |
| Tap **Following** / **For You**, or L / R | Switch timelines |
| Drag, or the d-pad | Scroll; the next page loads at the end |
| Tap a post | Open its thread: the posts it answers, the post, its replies |
| Tap the speech bubble | Reply: the system keyboard opens; START or **Reply** sends, B closes and keeps the draft |
| Tap the two arrows | Repost or undo the repost |
| Tap the heart | Like or unlike |
| X | Reload |
| B, or the back button | Back |

On the Tab5, which has no buttons, the taps are the same and a **Reload**
button in the bar stands in for X.

A like or repost shows at once and is undone with a notice when X refuses it.
Text in any script is drawn from the device's own font; the system keyboard
types Latin letters.
