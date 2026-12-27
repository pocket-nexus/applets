# Discord

The Discord applet (`discord/`) lists servers and channels, shows messages as
they arrive and sends messages. It reaches Discord with a **bot** the owner
creates: the applet asks the discord service (`services/discord`), which calls
Discord's API with the bot's token. The device never holds the token. The service
runs in Pocket Hub on the paired computer, and on Omarchy Pocket in
omarchy-pocketd on the device itself.

## What the bot can see

- Servers the bot was invited to, and the text and announcement channels its
  roles let it view.
- Not your direct messages, friends or servers it is not in.
- Messages you send from the device appear under **the bot's name**, not yours.
  They mention no one: the service sends them with mentions turned off.

## Setting it up

1. Install the service on the computer, and the pictures service it draws
   avatars with:

   ```sh
   pocket-hub service install github:pocket-nexus/applets/services/discord
   pocket-hub service install github:pocket-nexus/applets/services/images
   ```

2. Open the Discord developer portal,
   <https://discord.com/developers/applications>, and choose **New
   Application**. Give it a name (the bot's name in your servers).
3. Open **Bot** in the left column and choose **Reset Token**. Copy the token;
   the portal shows it once.
4. On the same page, under **Privileged Gateway Intents**, turn on **Message
   Content Intent** and save. Without it, messages arrive with empty text.
5. Invite the bot: open **OAuth2 > URL Generator**, choose the scope **bot** and
   the permissions View Channels, Send Messages and Read Message History, open
   the address it makes and choose a server you manage.
6. Save the token, and nothing else, as the file `token` in the service's folder.
   The applet names the folder; on a Mac:

   ```sh
   (umask 077; pbpaste > ~/Library/Application\ Support/nexus.pocket.hub/service-data/dev.pocket-nexus.discord/token)
   ```

   On Omarchy Pocket it is
   `~/.local/share/omarchy-pocket/companion/services/discord/token`.
7. Tap **Try Again** in the applet.

**The service reads the file at each request**: a new token applies at once, and
deleting the file signs the bot out. No answer to a device and no log line
contains the token. To revoke it, reset it in the developer portal.

## Using it on the 3DS

| Input | Action |
| --- | --- |
| Tap a server, then a channel | Open it at its newest message |
| Drag, the d-pad, or L / R (a page) | Scroll; scrolling to the top loads earlier messages |
| X, or **Write** | Write a message: the system keyboard opens; START or **Send** sends, B closes and keeps the draft |
| Y | Reload |
| B, or the back button | Back |

On the Tab5, which has no buttons, a **Reload** button in the bar of the
server and channel lists stands in for Y.

New messages appear while a channel is open; leaving it stops the updates.
Names and text in any script are drawn from the device's own font; the system
keyboard types Latin letters.
