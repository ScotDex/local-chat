# chat-connector

The engine behind **[chatlayers.stream](https://chatlayers.stream)** and the EVE Online
**[Local chat overlay](https://socketkill.com/local/)**.

It reads live chat from **Twitch, Kick and YouTube** and delivers it to stream overlays in one shared
format, so a single overlay can show all three platforms together, styled to look like a game's own
chat window.

Streamers don't log in to anything or install software. They add an overlay URL to OBS as a browser
source; the overlay connects to this service and asks for the channels it wants.

## How it works

```
Twitch ──┐
Kick ────┼─► chat-connector ─► overlay in OBS (styled by a game skin)
YouTube ─┘
```

1. **The overlay asks for channels.** A streamer's overlay URL names their Twitch channel, Kick
   channel and/or YouTube channel.
2. **The connector joins those chats** the first time any overlay asks, and leaves a minute after
   the last one closes.
   - **Twitch:** read anonymously, the same way a logged-out viewer sees chat.
   - **Kick:** Kick sends each message to the connector; every delivery's signature is checked
     before it is used.
   - **YouTube:** the connector waits for the channel to go live, then follows its live chat.
3. **Every message is converted to one common shape**: name, colour, roles (broadcaster, moderator,
   VIP, subscriber), text and emotes, whichever platform it came from.
4. **The overlay draws it** using a **skin**: the look of a particular game's chat. Skins only ever
   see the common shape, so a new skin works with all three platforms automatically.

Deleted messages, bans and timeouts are removed from the overlay as they happen on the platform.
Third-party emotes (BetterTTV, FrankerFaceZ, 7TV) are shown on Twitch chat.

## Your chat and your data

- Chat messages are **passed straight through** to overlays. They are held in memory only and are
  **not stored** in any database.
- No streamer or viewer accounts, logins or tokens are needed or collected.
- The service is monitored and restarts itself automatically if it stops.

## Skins

| Skin               | Game       | Status |
| ------------------ | ---------- | ------ |
| EVE Local          | EVE Online | Live   |
| MORE GAMES COMING! |
