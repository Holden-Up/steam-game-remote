// Controls the Steam client: stop/start it, and add or remove a game's install
// record while it is stopped. Steam reads install records (appmanifest_*.acf) at
// startup, and downloads anything marked "update required" by itself.
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { steamPath, libraryFolders } from './steam-local.js';
import { parseVdf } from './vdf.js';

const run = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const steamExe = () => path.join(steamPath(), 'steam.exe');

/** App ID of the game running right now through Steam, or 0. */
export async function runningAppId() {
  try {
    const { stdout } = await run('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'RunningAppID'], { windowsHide: true });
    const m = stdout.match(/RunningAppID\s+REG_DWORD\s+0x([0-9a-f]+)/i);
    return m ? parseInt(m[1], 16) : 0;
  } catch {
    return 0;
  }
}

export async function isSteamRunning() {
  const { stdout } = await run('tasklist', ['/FI', 'IMAGENAME eq steam.exe', '/NH'], { windowsHide: true });
  return /steam\.exe/i.test(stdout);
}

/** Ask Steam to quit and wait until it has. */
export async function stopSteam(timeoutMs = 90_000) {
  if (!(await isSteamRunning())) return;
  spawn(steamExe(), ['-shutdown'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(1000);
    if (!(await isSteamRunning())) {
      await sleep(2000); // let it release file handles
      return;
    }
  }
  throw new Error('Steam didn’t close on the PC, so nothing was changed.');
}

export function startSteam() {
  spawn(steamExe(), ['-silent'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

const vdfString = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** A folder name Windows accepts, from the game's name. */
function folderName(name, appid) {
  const clean = String(name || '').replace(/[<>:"/\\|?*\x00-\x1f™®©]/g, '').replace(/[. ]+$/, '').trim();
  return clean || `app_${appid}`;
}

/** Install record that tells Steam "this game needs downloading". Steam must be stopped. */
export function writeInstallRecord({ appid, name, steamId }) {
  const lib = libraryFolders()[0]; // Steam's default library
  const file = path.join(lib.steamapps, `appmanifest_${appid}.acf`);
  if (fs.existsSync(file)) throw new Error('Steam already has an install record for this game.');
  const fields = {
    appid,
    universe: 1,
    name,
    StateFlags: 1026, // update required + update started
    installdir: folderName(name, appid),
    LastUpdated: 0,
    SizeOnDisk: 0,
    buildid: 0,
    LastOwner: steamId || 0,
    BytesToDownload: 0,
    BytesDownloaded: 0,
    AutoUpdateBehavior: 0,
    AllowOtherDownloadsWhileRunning: 0,
    ScheduledAutoUpdate: 0,
  };
  const body = Object.entries(fields).map(([k, v]) => `\t${vdfString(k)}\t\t${vdfString(v)}`).join('\n');
  fs.writeFileSync(file, `"AppState"\n{\n${body}\n}\n`);
}

/** Delete a game's files and install record, like Steam's uninstall. Steam must be stopped. */
export function removeGame(appid) {
  for (const lib of libraryFolders()) {
    const manifest = path.join(lib.steamapps, `appmanifest_${appid}.acf`);
    if (!fs.existsSync(manifest)) continue;
    const installdir = parseVdf(fs.readFileSync(manifest, 'utf8')).AppState?.installdir;

    // Only ever delete a direct child of steamapps/common, or steamapps/<kind>/<appid>.
    const common = path.resolve(lib.steamapps, 'common');
    if (installdir) {
      const dir = path.resolve(common, installdir);
      if (path.dirname(dir) === common) fs.rmSync(dir, { recursive: true, force: true });
    }
    for (const kind of ['downloading', 'shadercache']) {
      fs.rmSync(path.join(lib.steamapps, kind, String(appid)), { recursive: true, force: true });
    }
    fs.rmSync(manifest, { force: true });
    return true;
  }
  return false;
}
