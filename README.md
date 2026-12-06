# Steam Remote

Browse your Steam library and wishlist from your phone, and install or uninstall games on your PC while you're away. It's reachable only over your Tailscale network.

## Setup (once)

1. **Get a Steam Web API key.** Go to <https://steamcommunity.com/dev/apikey>, sign in, and enter any domain name (for example `localhost`).
2. **Create `config.json`.** Copy `config.example.json` to `config.json` and paste in your key:
   ```json
   { "steamApiKey": "ABC123…", "steamId64": "", "port": 8787 }
   ```
   You can leave `steamId64` blank. The server then uses the account that last signed in to Steam on this PC. To use a different account, enter its 17-digit SteamID64, which you can find in your profile URL or on steamid.io.
3. **Check your Steam privacy settings.** Go to Profile → Edit Profile → Privacy Settings.
   - Set **Game details** to *Public* or *Friends only*. Without this, Steam returns an empty library.
   - Your **wishlist** has to be visible for the Wishlist tab to work.
4. **Install Node.js 20 or newer** on Windows. Node 24 is already at `C:\nvm4w\nodejs`.

## Start it

Double-click **`start.cmd`**, or run `node server\index.js` in this folder. Keep the window open.

```
Steam Remote
  account: 7656119…
  listening on http://127.0.0.1:8787
  listening on http://100.x.y.z:8787
  open this on your phone: http://100.x.y.z:8787
```

On your phone, with Tailscale connected, open that `100.x.y.z` address. To make it feel like an app, use **Add to Home Screen** (iOS Safari: Share → Add to Home Screen; Android Chrome: ⋮ → Add to Home screen).

The server listens only on `127.0.0.1` and your Tailscale IP, so other devices on your home Wi-Fi can't reach it. If Tailscale isn't connected when the server starts, the server tries again every 30 seconds.

## How install and uninstall work

When you tap **Install**, the server opens `steam://install/<appid>` on the PC, just like clicking Install in Steam. The `scripts/confirm-dialog.ps1` script then clicks Steam's confirm button for you. After that, the app reads Steam's `appmanifest_*.acf` files to show download progress, and the box art fills with color from the bottom as the game downloads.

**Uninstall** works the same way with `steam://uninstall/<appid>`. The app asks you to confirm first.

### Things to know

- **Steam must be running and signed in on the PC.**
- **The PC must be unlocked for the auto-click to work.** While Windows shows the lock screen, it won't let any program click dialogs. The job then shows **"Needs PC"** and the dialog waits on the PC. As soon as someone confirms it there, the app picks up the download. To install while you're away, leave the PC signed in, for example with only the screen turned off, and don't set it to lock itself.
- Games install to your **default Steam library folder**, which is the default choice in Steam's install dialog.
- Steam's dialogs are built on its own embedded browser. If a Steam update changes them and the auto-click stops working, jobs will show "Needs PC". Tell Claude, or adjust the button names in `scripts/confirm-dialog.ps1` (`$ConfirmNames`).
- Wishlist games can't be installed because you don't own them. Tap one to open its store page.
- Steam data (owned games, wishlist, prices) is cached for 6 hours in `data/cache.json`. Tap the ⟳ button in the Library view to reload it now.

## Files

| Path | What it does |
|---|---|
| `server/index.js` | Web server and API |
| `server/steam-local.js` | Reads installed games, download progress and free disk space from Steam's files |
| `server/steam-api.js` | Owned games, wishlist and store info from the Steam Web API |
| `server/actions.js` | Runs install/uninstall jobs and tracks them |
| `scripts/confirm-dialog.ps1` | Opens the steam:// link and confirms Steam's dialog |
| `public/` | The web app |
