# Steam Remote

Browse your Steam library and wishlist from your phone, and install or uninstall games on your PC while you're away. It's reachable only over your Tailscale network.

## Requirements

- **A Windows PC with Steam installed and signed in.** Turn on "Remember my password" so Steam can sign back in after a restart.
- **Node.js 20 or newer** on that PC.
- **A VPN between your phone and the PC. Tailscale is the one this app is built for.** The app is deliberately not reachable from the internet or from your home Wi-Fi, so without a VPN your phone can't reach it while you're away.
  - Install [Tailscale](https://tailscale.com/download) on **both** the PC and your phone, and sign in to the **same account (tailnet)** on both.
  - Tailscale must be **connected on both** whenever you use the app. On the PC, let it start with Windows (Tailscale's default) so the app stays reachable after a reboot.
  - Check: on the phone, the Tailscale app should list your PC as connected, and `tailscale ip -4` on the PC prints its `100.x.y.z` address.
  - **Using another VPN** (WireGuard, ZeroTier, a router VPN…)? Set `"bindAllInterfaces": true` in `config.json` and open the PC's VPN IP address, for example `http://10.0.0.2:8787`. This also makes the app reachable from your home network. Only do it if you trust every device there, and open it by IP address, because host names are rejected.
- **The PC must be on and awake.** Downloads can't start while it's asleep. Set Windows sleep to *Never* while plugged in, or use Wake-on-LAN.

## Setup (once)

1. **Get a Steam Web API key.** Go to <https://steamcommunity.com/dev/apikey>, sign in, and enter any domain name, for example `localhost`. Steam doesn't check it, and it doesn't affect this app.
2. **Create `config.json`.** Copy `config.example.json` to `config.json` and paste in your key:
   ```json
   { "steamApiKey": "ABC123…", "steamId64": "", "port": 8787 }
   ```
   You can leave `steamId64` blank. The server then uses the account that last signed in to Steam on this PC. To use a different account, enter its 17-digit SteamID64, which you can find in your profile URL or on steamid.io.
3. **Check your Steam privacy settings.** Go to Profile → Edit Profile → Privacy Settings.
   - Set **Game details** to *Public* or *Friends only*. Without this, Steam returns an empty library.
   - Your **wishlist** has to be visible for the Wishlist tab to work.
4. **Install Node.js 20 or newer** on Windows (`node -v` to check). The app has no npm dependencies, so there's no `npm install` step.
5. **Set up Tailscale** on the PC and your phone, as described under Requirements.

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

Steam's own `steam://install` links always show a confirmation dialog, so that websites can't install things silently. Instead, this app does what Steam does internally, and you never see a prompt:

- **Install:** the app closes Steam, adds an install record (`appmanifest_<id>.acf`) that marks the game as "needs downloading", and starts Steam again, minimized. Steam then begins the download by itself, the same way it resumes an interrupted one. The box art fills with color as the game downloads.
- **Uninstall:** after you confirm in the app, it closes Steam, deletes the game's folder, its install record and its shader cache, and starts Steam again.

If you tap several games within a few seconds, they share a single Steam restart.

### Things to know

- **Steam restarts for about 30 seconds** for each install or uninstall.
- **If a game is running, the app refuses** with "A game is running on the PC" rather than closing it.
- **Installs work even while the PC is locked.** Steam has to be able to sign in on its own, so keep "Remember my password" on.
- **Games install to your default Steam library** (the first one in Steam → Settings → Storage).
- **The game folder's name comes from the game's name.** It can differ slightly from the folder Steam would have picked. The game plays the same.
- Wishlist games can't be installed because you don't own them. Tap one to open its store page.
- Steam data (owned games, wishlist, prices) is cached for 6 hours in `data/cache.json`. Tap the ⟳ button in the Library view to reload it now.

## Security

- **Only devices on your Tailscale network can reach the app.** The server listens on `127.0.0.1` and your Tailscale IP only, never on your home Wi-Fi address. Tailscale encrypts the traffic end to end.
- **Anyone on your tailnet can use it.** There's no separate password. If you share your tailnet with other people or devices, use a [Tailscale ACL](https://tailscale.com/kb/1018/acls) to limit port 8787 to your own devices.
- **Other websites can't use it.** The API rejects requests from other web pages and from unexpected host names. That blocks cross-site requests and DNS rebinding attacks.
- **Requests can only name a game you own.** Game IDs are checked as whole numbers against your library before anything happens. Nothing from a request is passed to a shell.
- **Deletion is limited to one game's folders.** Uninstall only deletes that game's own folder inside `steamapps\common`, plus its download and shader-cache folders. Folder names that try to escape that folder are ignored.
- **Your Steam API key stays on the PC.** It's in `config.json`, which git ignores, and it is never sent to the browser.
- **The server runs as your Windows user**, with no administrator rights.

## Troubleshooting

| What you see | What to do |
|---|---|
| "Showing only games installed on the PC" | `config.json` is missing or has no `steamApiKey`. |
| "Steam returned no games" | Set **Game details** to Public or Friends only in Steam's privacy settings, then tap ⟳. |
| "A game is running on the PC" | Close the game. The app won't restart Steam while you're playing. |
| "Steam didn't close on the PC" | Steam is stuck, for example on an update. Check the PC. |
| "Steam removed the install" | Steam rejected the game for this account (for example a region lock or a license problem). |
| Phone can't connect | Check that Tailscale is connected on both devices and signed in to the same account, and that the server window says `listening on http://100.…`. |
| Server says "Tailscale address … isn't up yet" | Tailscale on the PC is stopped or signed out. Connect it; the server picks it up within 30 seconds. |

The server window logs each Steam restart and each job's result.

## Files

| Path | What it does |
|---|---|
| `server/index.js` | Web server and API |
| `server/steam-local.js` | Reads installed games, download progress and free disk space from Steam's files |
| `server/steam-api.js` | Owned games, wishlist and store info from the Steam Web API |
| `server/actions.js` | Runs install/uninstall jobs and tracks them |
| `server/steam-control.js` | Stops and starts Steam, and adds or removes a game's install record and files |
| `public/` | The web app |
